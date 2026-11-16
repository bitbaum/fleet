import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const register = JSON.parse(readFileSync(new URL("../../registers/vendors.json", import.meta.url), "utf8"));
const FIELDS = ["id", "what", "usedFor", "severity", "ifGone", "covers", "gap", "nextStep", "verified", "evidence"];

test("every vendor says what depends on it, what stops, what covers it and what is next", () => {
  assert.ok(register.vendors.length > 0);
  for (const vendor of register.vendors) {
    for (const field of FIELDS) {
      assert.ok(
        vendor[field] !== undefined && String(vendor[field]).trim() !== "",
        `${vendor.id ?? "(no id)"} has no ${field}`,
      );
    }
    assert.ok([1, 2, 3].includes(vendor.severity), `${vendor.id}: severity is 1, 2 or 3`);
    assert.ok(["read", "unverified"].includes(vendor.verified), `${vendor.id}: verified is read or unverified`);
  }
});

test("ids are unique, and a vendor that can stop everything names what to do next", () => {
  const ids = register.vendors.map((v) => v.id);
  assert.equal(new Set(ids).size, ids.length, "duplicate vendor id");
  for (const vendor of register.vendors.filter((v) => v.severity === 3)) {
    assert.ok(vendor.nextStep.length > 20, `${vendor.id}: a severity-3 vendor needs a real next step`);
  }
});
