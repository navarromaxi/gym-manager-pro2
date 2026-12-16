const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const { PGlite } = require("@electric-sql/pglite");

class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [2026, 11, 16, 12])); } }
function load(path, mocks = {}) {
  const context = { exports: {}, require: (name) => mocks[name] ?? require(name), Date: FixedDate, Intl, URL };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, context);
  return context.exports;
}
const utils = load("features/members/member-utils.ts");
const helpers = load("lib/alert-messages.ts", { "@/features/members/member-utils": utils });
const member = (id, overrides = {}) => ({ id, gym_id: "club", name: "Ana Pérez", phone: "099123456", plan: "Mensual", next_payment: "2026-12-20", join_date: "2026-01-01", ...overrides });

test("alert lists use the same member criteria and isolate gym data", () => {
  const members = [member("soon"), member("contacted", { expiring_soon_contacted: true }), member("expired", { next_payment: "2026-12-10" }), member("inactive", { next_payment: "2026-10-01" }), member("debt", { balance_due: 500, next_installment_due: "2026-12-16" }), member("future-debt", { balance_due: 500, next_installment_due: "2026-12-17" }), member("follow", { join_date: "2026-12-10" }), member("foreign", { gym_id: "other" })];
  const { groups } = helpers.alertRecipients("club", members, [], [], []);
  const local = members.filter((m) => m.gym_id === "club");
  assert.deepEqual(Array.from(groups.expiring, (m) => m.id), Array.from(utils.getExpiringMembers(local, false), (m) => m.id));
  assert.deepEqual(Array.from(groups.contacted, (m) => m.id), ["contacted"]);
  assert.deepEqual(Array.from(groups.expired, (m) => m.id), ["expired"]);
  assert.deepEqual(Array.from(groups.inactive, (m) => m.id), ["inactive"]);
  assert.deepEqual(Array.from(groups.installment, (m) => m.id), ["debt"]);
  assert.deepEqual(Array.from(groups.installment_soon, (m) => m.id), ["debt", "future-debt"]);
  assert.deepEqual(Array.from(groups.follow_up, (m) => m.id), ["follow"]);
  for (const rows of Object.values(groups)) assert.ok(!rows.some((m) => m.id === "foreign"));
});

test("complements match current Socios alert and exclude foreign plans", () => {
  const custom = (id, end_date, overrides = {}) => ({ id, gym_id: "club", member_id: "one", name: "Pilates", is_active: true, end_date, ...overrides });
  const { groups, complementByMember } = helpers.alertRecipients("club", [member("one"), member("two")], [], [], [custom("old", "2026-11-20"), custom("new", "2026-12-20"), custom("foreign", "2027-01-01", { gym_id: "other" })]);
  assert.deepEqual(Array.from(groups.complement, (m) => m.id), ["one"]);
  assert.equal(complementByMember.get("one").id, "new");
});

test("contacted complements and long plans leave the alert until the period changes", () => {
  const plan = { id: "p", gym_id: "club", member_id: "one", name: "Pilates", is_active: true, end_date: "2026-12-20" };
  const complements = (contacted_end_date) => helpers.alertRecipients("club", [member("one")], [], [], [{ ...plan, contacted_end_date }]).groups.complement.length;
  assert.equal(complements(null), 1);
  assert.equal(complements("2026-12-20"), 0);
  assert.equal(complements("2026-11-20"), 1);
  const plans = [{ id: "six", gym_id: "club", name: "Semestral", duration: 6, duration_type: "months" }];
  const payments = [{ id: "pay", gym_id: "club", member_id: "one", type: "plan", plan_id: "six", start_date: "2026-08-01" }];
  const long = (long_plan_followed_up_for) => helpers.alertRecipients("club", [member("one", { long_plan_followed_up_for })], payments, plans, []).groups.long_plan.length;
  assert.equal(long(null), 1);
  assert.equal(long("2026-08-01"), 0);
  assert.equal(long("2025-08-01"), 1);
});

test("phone handling preserves international numbers and rejects ambiguous or invalid values", () => {
  for (const phone of ["099 123 456", "99123456", "+598 99 123 456", "00598 99123456", "59899123456"]) assert.equal(helpers.whatsappPhone(phone), "59899123456");
  assert.equal(helpers.whatsappPhone("+54 9 11 1234 5678"), "5491112345678");
  for (const phone of ["", "123", "call 099123456", "1112345678", "+00000000"]) assert.equal(helpers.whatsappPhone(phone), null);
});

test("renders repeated tokens and URL-safe messages without interpreting inserted member data", () => {
  const text = helpers.renderAlertMessage("Hola {nombre}: {nombre_completo}, {gimnasio}. {plan} / {saldo} / {vencimiento}. {nombre}", member("one", { name: "Ana {saldo}", balance_due: 1234 }), "Club & Más");
  assert.ok(text.startsWith("Hola Ana: Ana {saldo}, Club & Más."));
  assert.ok(text.endsWith("Ana"));
  const url = new URL(`https://wa.me/59899123456?text=${encodeURIComponent(text)}`);
  assert.equal(url.searchParams.get("text"), text);
  assert.equal(helpers.templateError("Hola {nombre}"), "");
  assert.ok(helpers.templateError("Hola {no_existe}"));
  assert.ok(helpers.templateError(" "));
  assert.ok(helpers.templateError("x".repeat(2001)));
});

function route(authorized = true) {
  const calls = [];
  const query = { select: () => query, eq: (key, value) => { calls.push([key, value]); return Promise.resolve({ data: [], error: null }); }, upsert: async (row) => { calls.push(row); return { error: null }; } };
  const api = load("app/api/admin/alert-messages/route.ts", {
    "next/server": { NextResponse: { json: (data, init) => Response.json(data, init) } },
    "@/lib/alert-messages": helpers,
    "@/lib/api-auth": { authorizeGymRequest: async (_request, gymId) => { calls.push(["auth", gymId]); return authorized ? { gymId } : { error: Response.json({ error: "Forbidden" }, { status: 403 }) }; } },
    "@/lib/supabase-server": { createClient: () => ({ from: (table) => { calls.push(["table", table]); return query; } }) },
  });
  return { api, calls };
}
const put = (overrides = {}) => new Request("https://example.test/api", { method: "PUT", body: JSON.stringify({ gymId: "club", alertId: "expiring", message: "Hola {nombre}", ...overrides }) });
test("GET and PUT authorize the requested gym before accessing templates", async () => {
  for (const method of ["GET", "PUT"]) {
    const denied = route(false);
    const request = method === "GET" ? new Request("https://example.test/api?gymId=foreign") : put({ gymId: "foreign" });
    assert.equal((await denied.api[method](request)).status, 403);
    assert.equal(denied.calls.length, 1);
    assert.deepEqual(denied.calls[0], ["auth", "foreign"]);
  }
  const read = route();
  assert.equal((await read.api.GET(new Request("https://example.test/api?gymId=club"))).status, 200);
  assert.deepEqual(read.calls[2], ["gym_id", "club"]);
  const write = route();
  assert.equal((await write.api.PUT(put())).status, 200);
  assert.equal(write.calls[2].gym_id, "club");
  assert.equal(write.calls[2].alert_id, "expiring");
});
test("API rejects unsupported alerts, variables and blank templates", async () => {
  for (const input of [{ alertId: "unknown" }, { message: "{unknown}" }, { message: " " }, { message: "x".repeat(2001) }]) {
    const { api, calls } = route();
    assert.equal((await api.PUT(put(input))).status, 400);
    assert.equal(calls.length, 0);
  }
});

test("migration is repeatable, stores separate club templates and blocks direct client access", async () => {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create role service_role bypassrls;");
    const sql = fs.readFileSync("docs/2026-12-16-alert-messages.sql", "utf8");
    await db.exec(sql); await db.exec(sql);
    await db.exec("set role service_role; insert into gym_alert_templates(gym_id,alert_id,message) values ('one','expiring','Hola uno'),('two','expiring','Hola dos'); reset role;");
    const result = await db.query("select message from gym_alert_templates where gym_id = 'two'");
    assert.equal(result.rows[0].message, "Hola dos");
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query("select * from gym_alert_templates"), /permission denied/);
      await assert.rejects(db.query("insert into gym_alert_templates(gym_id,alert_id,message) values ('three','expiring','Hi')"), /permission denied/);
      await db.exec("reset role");
    }
  } finally { await db.close(); }
});

test("a plan stays active for the whole day it expires, regardless of the time", () => {
  for (const [hour, minute] of [[0, 0], [0, 1], [12, 0], [23, 59]]) {
    class At extends Date { constructor(...args) { super(...(args.length ? args : [2026, 11, 16, hour, minute])); } }
    const context = { exports: {}, require, Date: At };
    vm.runInNewContext(ts.transpileModule(fs.readFileSync("features/members/member-utils.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, context);
    const status = (next_payment) => context.exports.getRealMemberStatus({ next_payment });
    const at = `${hour}:${minute}`;
    assert.equal(status("2026-12-17"), "active", at);
    assert.equal(status("2026-12-16"), "active", at);
    assert.equal(status("2026-12-15"), "expired", at);
    assert.equal(status("2026-11-16"), "expired", at);
    assert.equal(status("2026-11-15"), "inactive", at);
    const today = member("today", { next_payment: "2026-12-16" });
    assert.equal(context.exports.getExpiringMembers([today], false).length, 1, at);
    assert.equal(context.exports.getExpiredMembers([today]).length, 0, at);
  }
});

test("expiring contact applies only to the expiration it was made for", () => {
  const groups = (overrides) => helpers.alertRecipients("club", [member("one", overrides)], [], [], []).groups;
  assert.equal(groups({ expiring_contacted_for: "2026-12-20" }).contacted.length, 1);
  // Renovó (por ejemplo por QR, que no toca el sí/no): vuelve a sin contactar.
  assert.equal(groups({ expiring_soon_contacted: true, expiring_contacted_for: "2026-11-20" }).expiring.length, 1);
  assert.equal(groups({ expiring_soon_contacted: true, expiring_contacted_for: null }).expiring.length, 1);
  // Sin la columna todavía, sigue valiendo el sí/no anterior.
  assert.equal(groups({ expiring_soon_contacted: true }).contacted.length, 1);
});

test("expiring migration keeps current contacts once and is repeatable", async () => {
  const db = new PGlite();
  try {
    await db.exec("create table members (id text primary key, next_payment date, expiring_soon_contacted boolean); insert into members values ('yes','2026-12-20',true), ('no','2026-12-20',false);");
    const sql = fs.readFileSync("docs/2026-12-16-expiring-contacted-for.sql", "utf8");
    await db.exec(sql);
    const read = async () => (await db.query("select id, expiring_contacted_for::text as d from members order by id")).rows;
    assert.deepEqual(await read(), [{ id: "no", d: null }, { id: "yes", d: "2026-12-20" }]);
    await db.exec("update members set expiring_contacted_for = null");
    await db.exec(sql);
    assert.deepEqual(await read(), [{ id: "no", d: null }, { id: "yes", d: null }]);
  } finally { await db.close(); }
});
