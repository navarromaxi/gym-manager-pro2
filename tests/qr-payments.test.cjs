const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const { randomUUID } = require("node:crypto");
const { PGlite } = require("@electric-sql/pglite");

function loadTS(path, mocks = {}, globals = {}) {
  const context = { exports: {}, require: (name) => mocks[name] ?? require(name), Date, Intl, Buffer,
    process: { env: { SUPABASE_SERVICE_ROLE_KEY: "local-test-only-key" } }, ...globals };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, context);
  return context.exports;
}
const form = loadTS("features/members/member-form.ts");
const enrollment = loadTS("lib/qr-enrollment.ts", { "@/features/members/member-form": form });
const helper = loadTS("lib/qr-payment.ts", { "@/features/members/member-form": form, "@/lib/qr-enrollment": enrollment });
let now = Date.now();
class Clock extends Date { static now() { return now; } }
const server = loadTS("lib/qr-payment-server.ts", { "@/lib/supabase-server": {}, "@/lib/qr-enrollment": enrollment }, { Date: Clock });
const db = new PGlite();
const gym = "00000000-0000-0000-0000-000000000001";
const owner = "00000000-0000-0000-0000-000000000002";
const foreignGym = "00000000-0000-0000-0000-000000000003";
let sequence = 10000000;

before(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table gyms(id uuid primary key, user_id uuid, subscription text);
    create table plans(id text primary key, gym_id uuid, name text, price numeric, duration integer, duration_type text, is_active boolean);
    create table members(id text primary key, gym_id uuid, name text, cedula text, plan text, plan_price numeric,
      balance_due numeric, last_payment date, next_payment date, next_installment_due date, status text);
    create table payments(id text primary key, gym_id uuid, member_id text, member_name text, amount numeric,
      date date, start_date date, plan text, method text, card_brand text, card_installments integer, type text, description text, plan_id text);
    insert into gyms values('${gym}','${owner}','active');
    insert into plans values('monthly','${gym}','Mensual',3000,1,'months',true),('old','${gym}','Anterior',1000,1,'months',true);
  `);
  const migration = fs.readFileSync("docs/2026-12-15-qr-payments.sql", "utf8");
  await db.exec(migration); await db.exec(migration);
  await db.query("insert into qr_payment_settings values($1,true,'Banco y cuenta',array['monthly'])", [gym]);
});
after(async () => { await db.close(); });
async function member(balance = 0) {
  const id = `member-${++sequence}`;
  const cedula = String(sequence);
  await db.query("insert into members values($1,$2,'Nombre Apellido',$3,'Anterior',1000,$4,'2025-01-01','2025-02-01','2025-02-01','expired')", [id, gym, cedula, balance]);
  return { id, cedula };
}
async function fingerprint(id) { return (await db.query("select qr_payment_fingerprint($1,$2) as value", [gym, id])).rows[0].value; }
async function request(m, amount, overrides = {}) {
  return { id: randomUUID(), gym_id: gym, member_id: m.id, fingerprint: await fingerprint(m.id), kind: "new_plan",
    plan_id: "monthly", quoted_plan_price: 3000, amount, method: "Efectivo", ...overrides };
}
const submit = (data) => db.query("select submit_qr_payment($1::jsonb) as id", [JSON.stringify(data)]);
const review = (id, { action = "approve", due = null, gymId = gym, user = owner, start = "2025-02-01" } = {}) => db.query(
  "select review_qr_payment($1,$2,$3,$4,$5,'2025-01-30',$6,'Verificado') as result", [gymId,id,user,action,start,due]);
const getMember = async (id) => (await db.query("select * from members where id=$1", [id])).rows[0];
const getRequest = async (id) => (await db.query("select * from qr_payment_requests where id=$1", [id])).rows[0];

test("document lookup uses only the document and supports normalized formatting", () => {
  assert.equal(helper.qrPaymentLookupSchema.parse({ cedula: "1.234.567-8" }).cedula, "12345678");
  assert.equal(helper.qrPaymentLookupSchema.safeParse({ cedula: "12345678", website: "bot" }).success, false);
  assert.equal(helper.qrPaymentSchema.safeParse({ id: randomUUID(), token: "token", kind: "new_plan", plan_id: "monthly", amount: -1, method: "Efectivo" }).success, false);
  assert.equal(helper.qrPaymentSchema.safeParse({ id: randomUUID(), token: "token", kind: "new_plan", plan_id: "monthly", amount: 1.001, method: "Efectivo" }).success, false);
  assert.equal(helper.qrPaymentSchema.safeParse({ id: randomUUID(), token: "token", kind: "balance", amount: 100, method: "Tarjeta de Crédito", card_brand: "VISA", card_installments: 3 }).success, true);
});

test("lookup tokens cannot be modified, reused across gyms, or used after expiry", () => {
  const token = server.createPaymentToken(gym, "member", "fingerprint");
  assert.equal(server.readPaymentToken(token, gym).member, "member");
  assert.equal(server.readPaymentToken(token, foreignGym), null);
  assert.equal(server.readPaymentToken(`x${token}`, gym), null);
  now += 31 * 60 * 1000;
  assert.equal(server.readPaymentToken(token, gym), null);
});

test("lookup greets the right member and keeps invalid attempts in the rate limit", async () => {
  const m = await member(1000);
  const lookup = (document) => db.query("select lookup_qr_payment_member($1,$2,'client') as result", [gym, document]);
  const data = (await lookup(m.cedula)).rows[0].result;
  assert.equal(data.name, "Nombre Apellido"); assert.equal(data.balance, 1000); assert.equal(data.pending, false);
  for (let i = 0; i < 29; i++) await lookup("unknown");
  assert.equal((await lookup(m.cedula)).rows[0].result.limited, true);
});

test("new plan approval is idempotent, charges once, and uses the receptionist's start date", async () => {
  const m = await member(); const data = await request(m,3000,{ plan_price: 1, balance_before: 999 });
  await submit(data); await submit(data);
  assert.equal((await getRequest(data.id)).plan_price,"3000.00");
  assert.equal((await getMember(m.id)).plan,"Anterior");
  await assert.rejects(submit(await request(m,3000)), /pendiente/);
  await review(data.id); await review(data.id);
  const updated = await getMember(m.id);
  assert.equal(updated.plan,"Mensual"); assert.equal(updated.balance_due,"0.00");
  assert.equal(updated.next_payment.toISOString().slice(0,10),"2025-03-01");
  const payments = (await db.query("select amount from payments where member_id=$1",[m.id])).rows;
  assert.equal(payments.length,1); assert.equal(Number(payments[0].amount),3000);
});

test("partial renewal preserves debt and splits the payment without duplicating revenue", async () => {
  const m = await member(1000); const data = await request(m,1500);
  await submit(data);
  await assert.rejects(review(data.id), /vencimiento/);
  await review(data.id,{ due: "2025-02-15" });
  const updated = await getMember(m.id);
  assert.equal(Number(updated.balance_due),2500);
  assert.equal(updated.next_installment_due.toISOString().slice(0,10),"2025-02-15");
  const payments = (await db.query("select plan,amount from payments where member_id=$1 order by amount desc",[m.id])).rows;
  assert.deepEqual(payments.map((p)=>[p.plan,Number(p.amount)]),[["Anterior",1000],["Mensual",500]]);
});

test("paying only debt keeps the current plan and expiration unchanged", async () => {
  const m = await member(1000); const data = await request(m,300,{kind:"balance",plan_id:null});
  await submit(data); await review(data.id,{ due:"2025-02-15",start:null });
  const updated = await getMember(m.id);
  assert.equal(updated.plan,"Anterior"); assert.equal(Number(updated.balance_due),700);
  assert.equal(updated.next_payment.toISOString().slice(0,10),"2025-02-01");
  assert.equal(updated.status,"expired");
});

test("changed balances or payments invalidate pending approvals and stale submissions", async () => {
  const m = await member(1000); const data = await request(m,1000,{kind:"balance",plan_id:null});
  await db.query("update members set balance_due=500 where id=$1",[m.id]);
  await assert.rejects(submit(data), /cambió/);
  const fresh = await request(m,500,{kind:"balance",plan_id:null}); await submit(fresh);
  await db.query("insert into payments(id,gym_id,member_id,amount,date) values($1,$2,$3,10,'2025-01-01')",[randomUUID(),gym,m.id]);
  await assert.rejects(review(fresh.id), /cambiaron/);
  assert.equal((await getRequest(fresh.id)).status,"pending");
});

test("rejecting leaves the member and payments unchanged", async () => {
  const m = await member(1000); const data = await request(m,1000,{kind:"balance",plan_id:null});
  await submit(data); await review(data.id,{action:"reject"});
  assert.equal((await review(data.id)).rows[0].result.status,"rejected");
  assert.equal(Number((await getMember(m.id)).balance_due),1000);
  assert.equal((await db.query("select * from payments where member_id=$1",[m.id])).rows.length,0);
});

test("overpayments and plans outside the offered list cannot be submitted", async () => {
  const m = await member(1000);
  await assert.rejects(submit(await request(m,4001)), /importe/);
  await assert.rejects(submit(await request(m,1001,{kind:"balance",plan_id:null})), /importe/);
  await assert.rejects(submit(await request(m,1000,{plan_id:"old"})), /disponible/);
  await assert.rejects(submit(await request(m,3000,{quoted_plan_price:1000})), /precio/);
});

test("payment failure rolls back the whole approval", async () => {
  const m = await member(1000); const data = await request(m,4000);
  await submit(data);
  // ID collision on the second insert: first debt payment must also roll back.
  await db.query("insert into payments(id) values($1)",[`${gym}_payment_qr_${data.id}_plan`]);
  await assert.rejects(review(data.id), /duplicate key/);
  assert.equal((await getMember(m.id)).plan,"Anterior");
  assert.equal(Number((await getMember(m.id)).balance_due),1000);
  assert.equal((await db.query("select * from payments where member_id=$1",[m.id])).rows.length,0);
  assert.equal((await getRequest(data.id)).status,"pending");
});

test("cross-gym review and direct public database access are denied", async () => {
  const m = await member(); const data = await request(m,3000); await submit(data);
  await assert.rejects(review(data.id,{gymId:foreignGym}), /Sin permisos/);
  await assert.rejects(review(data.id,{user:foreignGym}), /Sin permisos/);
  await db.exec("set role anon");
  try {
    await assert.rejects(db.query("select * from qr_payment_requests"), /permission denied/);
    await assert.rejects(db.query("select lookup_qr_payment_member($1,$2,'client')",[gym,m.cedula]), /permission denied/);
    await assert.rejects(submit(data), /permission denied/);
    await assert.rejects(review(data.id), /permission denied/);
  } finally { await db.exec("reset role"); }
});
