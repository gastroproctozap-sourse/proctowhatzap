import { test } from "node:test";
import assert from "node:assert/strict";
import { assessPreparation, parsePreparationArguments, type PreparationSnapshot } from "./controlled-test-readiness";
const safe: PreparationSnapshot = { sessionId: "demo-ai-procto-gastro", sessionFound: true, status: "STOPPED", aiEnabled: false, automationEnabled: false, testOnly: true, allowedJids: [], globalAiEnabled: false, llmConfigured: true, historyConfigured: true, production: false };
test("preparation never grants activation", () => {
  const result = assessPreparation(safe);
  assert.equal(result.prepared, true); assert.equal(result.activationAuthorized, false); assert.equal(result.canStartRealTest, false);
});
test("providing contact only masks it, without releasing it", () => {
  const result = assessPreparation({ ...safe, contact: "5511988887777@s.whatsapp.net" });
  assert.equal(result.contactMasked, "***7777"); assert.equal(result.canStartRealTest, false);
  assert.ok(!JSON.stringify(result).includes("5511988887777"));
});
for (const change of [{ status: "CONNECTED" }, { sessionFound: false }, { globalAiEnabled: true }, { aiEnabled: true }, { automationEnabled: true }, { testOnly: false }, { allowedJids: ["5511988887777@s.whatsapp.net"] }, { production: true }, { llmConfigured: false }, { historyConfigured: false }]) {
  test(`unsafe preparation is reported: ${Object.keys(change)[0]}`, () => { assert.equal(assessPreparation({ ...safe, ...change }).prepared, false); });
}
test("activation and send arguments are rejected", () => {
  for (const option of ["--activate", "--send", "--enable"]) assert.throws(() => parsePreparationArguments([option, "true"]));
});
test("operational sessions are rejected", () => { assert.throws(() => parsePreparationArguments(["--session-id", "operational-clinic"])); });
test("international contact format is validated", () => {
  assert.equal(parsePreparationArguments(["--contact", "+55 (11) 98888-7777"]).contact, "5511988887777@s.whatsapp.net");
  assert.throws(() => parsePreparationArguments(["--contact", "123"]));
});
