import test from "node:test";
import assert from "node:assert/strict";
import { loginWithCredentials, openSyntheticConversation, assertAttendanceView } from "./wa-akg-browser-steps.mjs";
import { changeAttendanceViaUi, assertHumanRequestInList, assertRevokedView, sendSyntheticMessageViaUi,
  reloadAndAssert, observeAttendanceWebSocket } from "./wa-akg-browser-attendance.mjs";

test("all browser operations are blocked before touching page, configuration or verifier", async () => {
  const untouched = new Proxy({}, { get() { throw new Error("unexpected access"); } });
  const error = /^Error: BROWSER_LAB_BLOCKED:VERIFIED_SEED_BINDING_UNAVAILABLE$/;
  for (const operation of [
    () => loginWithCredentials(untouched, untouched),
    () => openSyntheticConversation(untouched, untouched),
    () => assertAttendanceView(untouched, untouched),
    () => changeAttendanceViaUi(untouched, untouched, untouched),
    () => assertHumanRequestInList(untouched, untouched),
    () => assertRevokedView(untouched, untouched),
    () => sendSyntheticMessageViaUi(untouched, untouched, untouched),
    () => reloadAndAssert(untouched, untouched),
  ]) await assert.rejects(operation, error);
  assert.throws(() => observeAttendanceWebSocket(untouched, untouched), error);
});
