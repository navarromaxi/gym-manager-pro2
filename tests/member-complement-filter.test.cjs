const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

const source = ts.transpileModule(fs.readFileSync("features/members/member-utils.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2018 },
}).outputText;
const context = { exports: {} };
vm.runInNewContext(source, context);
const { getComplementFilterIndex } = context.exports;
const today = new Date(2026, 11, 15, 23, 59);
const plan = (member_id, overrides = {}) => ({
  id: member_id, gym_id: "gym", member_id, name: "Pilates", is_active: true,
  start_date: "2026-12-01", end_date: "2026-12-31", ...overrides,
});

test("all states includes historical, disabled and future records without duplicating members", () => {
  const index = getComplementFilterIndex([
    plan("renewed", { end_date: "2025-01-01" }), plan("renewed"),
    plan("disabled", { is_active: false }),
    plan("future", { start_date: "2027-01-01" }),
    plan("other-gym", { gym_id: "other" }),
  ], "gym", today, "all");
  assert.deepEqual(Array.from(index.memberIdsByName.get("pilates")), ["renewed", "disabled", "future"]);
});

test("expired includes past periods even after renewal, but not today's expiration or another complement", () => {
  const index = getComplementFilterIndex([
    plan("renewed", { end_date: "2025-01-01" }), plan("renewed"),
    plan("expired", { end_date: "2026-12-14", is_active: false }),
    plan("today", { end_date: "2026-12-15" }),
    plan("current"), plan("invalid", { end_date: "invalid" }),
    plan("other", { name: "Yoga", end_date: "2025-01-01" }),
  ], "gym", today, "expired");
  assert.deepEqual(Array.from(index.memberIdsByName.get("pilates")), ["renewed", "expired"]);
  assert.deepEqual(Array.from(index.memberIdsByName.get("yoga")), ["other"]);
});

test("includes current complements through the end date and excludes expired, future and disabled ones", () => {
  const index = getComplementFilterIndex([
    plan("current"), plan("ends-today", { end_date: "2026-12-15" }),
    plan("starts-today", { start_date: "2026-12-15" }),
    plan("legacy", { start_date: null }),
    plan("expired", { end_date: "2026-12-14" }),
    plan("future", { start_date: "2027-01-01", end_date: "2027-01-31" }),
    plan("disabled", { is_active: false }), plan("invalid", { end_date: "invalid" }),
    plan("invalid-start", { start_date: "invalid" }),
    plan("other-gym", { gym_id: "other" }),
  ], "gym", today);
  assert.deepEqual(Array.from(index.memberIdsByName.get("pilates")), ["current", "ends-today", "starts-today", "legacy"]);
});

test("groups names, deduplicates renewals and retains multiple complements per member", () => {
  const index = getComplementFilterIndex([
    plan("one"), plan("one", { name: " PILATES " }),
    plan("one", { name: "Funcional" }), plan("two", { name: "pilates" }),
    plan("three", { name: "Pilates   Reformer" }),
    plan("four", { name: " pilates reformer " }),
    plan("old", { name: "Yoga", end_date: "2020-01-01" }),
    plan("foreign", { gym_id: "other", name: "Other" }),
    plan("blank", { name: "  " }),
  ], "gym", today);
  assert.deepEqual(Array.from(index.memberIdsByName.get("pilates")), ["one", "two"]);
  assert.ok(index.memberIdsByName.get("funcional").has("one"));
  assert.equal(index.memberIdsByName.get("pilates reformer").size, 2);
  assert.deepEqual(Array.from(index.options, (option) => option.value), ["funcional", "pilates", "pilates reformer", "yoga"]);
  assert.equal(index.memberIdsByName.has("yoga"), false);
});
