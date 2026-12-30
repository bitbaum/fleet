import { test } from "node:test";
import assert from "node:assert/strict";
import { providerSelection } from "./auth-provider-selection.mjs";

test("a product excludes only its named providers from the journey", () => {
  assert.deepEqual(providerSelection(["Google", "GitHub"], " github "), {
    visible: ["Google"],
    hidden: ["GitHub"],
  });
  assert.deepEqual(providerSelection(["Google", "GitHub"]), {
    visible: ["Google", "GitHub"],
    hidden: [],
  });
});
