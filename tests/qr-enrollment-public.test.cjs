const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

const source = ts.transpileModule(fs.readFileSync("app/api/qr-enrollment/[gymId]/route.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function routes({ enabled = false, subscription = "active", missing = false, noSettings = false } = {}) {
  const tables = [];
  const db = { from(table) {
    tables.push(table);
    const result = { data: table === "gyms" ? (missing ? null : { name: "Dinamo Fitness Club", logo_url: "/logo.png", subscription })
      : table === "qr_enrollment_settings" ? (noSettings ? null : { enabled, plan_ids: ["plan"], transfer_instructions: "Cuenta bancaria" })
      : [{ id: "plan", name: "Mensual", price: 2900 }], error: null };
    const query = { select: () => query, eq: () => query, in: () => query, maybeSingle: async () => result, order: async () => result };
    return query;
  } };
  const mocks = {
    "next/server": { NextResponse: { json: (data, init) => Response.json(data, init) } },
    "@/lib/supabase-server": { createClient: () => db },
    "@/lib/qr-enrollment": { MAX_RECEIPT_BYTES: 4 * 1024 * 1024 },
  };
  const context = { exports: {}, require: (name) => mocks[name] ?? require(name), Buffer, Response };
  vm.runInNewContext(source, context);
  return { ...context.exports, tables };
}
const params = { params: Promise.resolve({ gymId: "gym" }) };

test("disabled QR preserves gym branding without exposing plans or bank instructions", async () => {
  for (const options of [{ enabled: false }, { noSettings: true }, { enabled: true, subscription: "inactive" }]) {
    const route = routes(options);
    const response = await route.GET(new Request("https://example.test"), params);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      gym: { name: "Dinamo Fitness Club", logo_url: "/logo.png" }, enabled: false, plans: [], transfer_instructions: "",
    });
    assert.equal(route.tables.includes("plans"), false);
  }
});

test("disabled QR still rejects submissions before reading form data", async () => {
  const response = await routes().POST(new Request("https://example.test", { method: "POST" }), params);
  assert.equal(response.status, 404);
  assert.match((await response.json()).error, /no está habilitada/);
});

test("enabled QR returns its gym and offered plans", async () => {
  const response = await routes({ enabled: true }).GET(new Request("https://example.test"), params);
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.enabled, true);
  assert.equal(data.gym.name, "Dinamo Fitness Club");
  assert.equal(data.plans.length, 1);
});

test("unknown gyms return not found", async () => {
  const response = await routes({ missing: true }).GET(new Request("https://example.test"), params);
  assert.equal(response.status, 404);
});
