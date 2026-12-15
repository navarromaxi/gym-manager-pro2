const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const { randomUUID } = require("node:crypto");
const { PGlite } = require("@electric-sql/pglite");

function loadTS(path, overrides = {}) {
  const context = { exports: {}, require: (name) => overrides[name] ?? require(name), Date, Intl, Uint8Array };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, context);
  return context.exports;
}
const helper = loadTS("lib/qr-enrollment.ts", {
  "@/features/members/member-form": loadTS("features/members/member-form.ts"),
});
const gym = "00000000-0000-0000-0000-000000000001";
const owner = "00000000-0000-0000-0000-000000000002";
const foreignGym = "00000000-0000-0000-0000-000000000003";
const db = new PGlite();

before(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id text primary key, bucket_id text);
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select on storage.objects to authenticated;
    create policy existing_general_access on storage.objects for select to authenticated using (true);
    create table gyms(id uuid primary key, user_id uuid, subscription text);
    create table plans(id text primary key, gym_id uuid, name text, price numeric, duration integer, duration_type text, is_active boolean);
    create table members(id text primary key, gym_id uuid, name text, email text, phone text, cedula text, referral_source text,
      join_date date, plan text, plan_price numeric, last_payment date, next_payment date, next_installment_due date, status text, balance_due numeric);
    create table payments(id text primary key, gym_id uuid, member_id text, member_name text, amount numeric, date date, start_date date,
      plan text, method text, card_brand text, card_installments integer, type text, description text, plan_id text);
    insert into gyms values ('${gym}', '${owner}', 'active');
    insert into plans values ('plan', '${gym}', 'Trimestral', 4500, 3, 'months', true);
  `);
  const migration = fs.readFileSync("docs/2026-12-15-qr-enrollment.sql", "utf8");
  await db.exec(migration);
  await db.exec(migration); // Repeat deployments must preserve data and remain valid.
  await db.query("insert into qr_enrollment_settings(gym_id, enabled, plan_ids) values ($1,true,array['plan'])", [gym]);
});
after(async () => { await db.close(); });

const registration = (cedula, overrides = {}) => ({ id: randomUUID(), gym_id: gym, name: "Socio de prueba", cedula,
  email: "socio@example.com", phone: "099123456", plan_id: "plan", method: "Efectivo", ...overrides });
const submit = (data) => db.query("select submit_qr_enrollment($1::jsonb) as id", [JSON.stringify(data)]);
const review = (id, action = "approve", gymId = gym, userId = owner) => db.query(
  "select review_qr_enrollment($1,$2,$3,$4,'2026-12-15','2026-12-15','Revisado') as result", [gymId, id, userId, action]);

test("validates identity, consent and card metadata; normalizes documents", () => {
  const valid = { ...registration("1.234.567-8"), consent: true, referral_source: "" };
  assert.equal(helper.enrollmentSchema.parse(valid).cedula, "12345678");
  assert.equal(helper.enrollmentSchema.safeParse({ ...valid, consent: false }).success, false);
  assert.equal(helper.enrollmentSchema.safeParse({ ...valid, method: "Tarjeta de Crédito" }).success, false);
  assert.equal(helper.enrollmentSchema.safeParse({ ...valid, method: "Tarjeta de Crédito", card_brand: "VISA", card_installments: 3 }).success, true);
  assert.equal(helper.enrollmentSchema.safeParse({ ...valid, website: "spam" }).success, false);
});

test("rejects disguised executable/HTML receipts and accepts supported signatures", () => {
  assert.equal(helper.validReceiptSignature(Buffer.from("<html>"), "image/jpeg"), false);
  assert.equal(helper.validReceiptSignature(Buffer.from("%PDF-1.7"), "application/pdf"), true);
  assert.equal(helper.validReceiptSignature(Uint8Array.from([255, 216, 255]), "image/jpeg"), true);
  assert.equal(helper.validReceiptSignature(Buffer.from("<svg/>"), "image/svg+xml"), false);
});

test("submission is pending, ignores client price, and is idempotent", async () => {
  const data = registration("10000001", { price: 1, plan_name: "Manipulado", duration: 1000, status: "approved" });
  await submit(data); await submit(data);
  const { rows } = await db.query("select status, price, plan_name, duration from qr_enrollments where id=$1", [data.id]);
  assert.deepEqual(rows[0], { status: "pending", price: "4500", plan_name: "Trimestral", duration: 3 });
  assert.equal((await db.query("select * from members where cedula='10000001'")).rows.length, 0);
  await assert.rejects(submit(registration("10000001")), /recepción/);
});

test("approval creates exactly one member and payment, with server amount and dates", async () => {
  const data = registration("10000002", { method: "Tarjeta de Crédito", card_brand: "VISA", card_installments: 3 });
  await submit(data);
  const first = await review(data.id);
  const second = await review(data.id);
  assert.deepEqual(first.rows, second.rows);
  const member = (await db.query("select * from members where cedula='10000002'")).rows;
  assert.equal(member.length, 1);
  assert.equal(member[0].next_payment.toISOString().slice(0, 10), "2027-03-15");
  const payments = (await db.query("select * from payments where member_id=$1", [member[0].id])).rows;
  assert.equal(payments.length, 1);
  assert.equal(payments[0].amount, "4500");
  assert.equal(payments[0].card_installments, 3);
  assert.equal(payments[0].method, "Tarjeta de Crédito");
  await assert.rejects(submit(registration("10000002")), /recepción/);
});

test("a failed payment insert rolls back the member and keeps the request pending", async () => {
  const data = registration("10000003");
  await submit(data);
  const paymentId = `${gym}_payment_qr_${data.id}`;
  await db.query("insert into payments(id) values ($1)", [paymentId]);
  await assert.rejects(review(data.id), /duplicate key/);
  assert.equal((await db.query("select * from members where cedula='10000003'")).rows.length, 0);
  assert.equal((await db.query("select status from qr_enrollments where id=$1", [data.id])).rows[0].status, "pending");
  await db.query("delete from payments where id=$1", [paymentId]);
  assert.equal((await review(data.id)).rows[0].result.status, "approved");
});

test("rejecting creates no member/payment and is final", async () => {
  const data = registration("10000004"); await submit(data);
  await review(data.id, "reject");
  assert.equal((await review(data.id)).rows[0].result.status, "rejected");
  assert.equal((await db.query("select * from members where cedula='10000004'")).rows.length, 0);
  assert.equal((await db.query("select * from payments where id=$1", [`${gym}_payment_qr_${data.id}`])).rows.length, 0);
});

test("cross-gym review and unauthenticated roles cannot access requests or approval functions", async () => {
  const data = registration("10000005"); await submit(data);
  await assert.rejects(review(data.id, "approve", foreignGym), /Sin permisos/);
  await assert.rejects(review(data.id, "approve", gym, foreignGym), /Sin permisos/);
  await db.exec("set role anon");
  try {
    await assert.rejects(db.query("select * from qr_enrollments"), /permission denied/);
    await assert.rejects(submit(data), /permission denied/);
    await assert.rejects(review(data.id), /permission denied/);
  } finally { await db.exec("reset role"); }
});

test("disabled enrollment and unoffered plans reject public submissions", async () => {
  await assert.rejects(submit(registration("10000006", { plan_id: "foreign-plan" })), /no está disponible/);
  await db.query("update qr_enrollment_settings set enabled=false where gym_id=$1", [gym]);
  try { await assert.rejects(submit(registration("10000006")), /no está disponible/); }
  finally { await db.query("update qr_enrollment_settings set enabled=true where gym_id=$1", [gym]); }
});

test("receipt bucket stays private even with existing broad storage policies", async () => {
  await db.exec("insert into storage.objects values ('private-receipt','member-enrollment-receipts'), ('other-file','other-bucket')");
  await db.exec("set role authenticated");
  try {
    assert.deepEqual((await db.query("select id from storage.objects")).rows, [{ id: "other-file" }]);
  } finally { await db.exec("reset role"); }
});
