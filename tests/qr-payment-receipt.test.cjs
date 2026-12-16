const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

const source = ts.transpileModule(fs.readFileSync("app/api/qr-payments/[gymId]/route.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

async function send(method, receipt) {
  const form = new FormData();
  form.set("data", JSON.stringify({ id: "request", token: "token", kind: "balance", amount: 100, method }));
  if (receipt !== undefined) form.set("receipt", receipt);
  let submitted = false;
  const mocks = {
    "next/server": { NextResponse: { json: (data, init) => Response.json(data, init) } },
    "@/lib/supabase-server": { createClient: () => ({ rpc: async () => { submitted = true; return { data: "request", error: null }; } }) },
    "@/lib/qr-payment": { qrPaymentSchema: { safeParse: (data) => ({ success: true, data }) } },
    "@/lib/qr-enrollment": { MAX_RECEIPT_BYTES: 4 * 1024 * 1024 },
    "@/lib/qr-payment-server": {
      getPublicPaymentConfig: async () => ({ enabled: true, plans: [], transfer_instructions: "Cuenta" }),
      readPaymentForm: async () => form,
      readPaymentToken: () => ({ member: "member", fingerprint: "fingerprint" }),
    },
  };
  const context = { exports: {}, require: (name) => mocks[name] ?? require(name), File };
  vm.runInNewContext(source, context);
  const response = await context.exports.POST(new Request("https://example.test", { method: "POST" }), { params: Promise.resolve({ gymId: "gym" }) });
  return { response, submitted };
}

test("transfer without a file, with an empty file, or with a text field cannot create a request", async () => {
  for (const receipt of [undefined, new File([], "empty.pdf", { type: "application/pdf" }), "not-a-file"]) {
    const { response, submitted } = await send("Transferencia", receipt);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /comprobante/);
    assert.equal(submitted, false);
  }
});

test("cash and card payments still allow submission without a receipt", async () => {
  for (const method of ["Efectivo", "Tarjeta de Débito", "Tarjeta de Crédito"]) {
    const { response, submitted } = await send(method);
    assert.equal(response.status, 201);
    assert.equal(submitted, true);
  }
});
