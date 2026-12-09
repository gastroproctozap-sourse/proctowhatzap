import test from "node:test";
import assert from "node:assert/strict";
import { matchesAttendanceStateEvent, parseAttendanceFrame, parseBrowserLabConfig, parseConversationSocketFrame } from "./wa-akg-browser-helpers.mjs";

const config = {
  baseUrl: "http://127.0.0.1:3000", confirmTarget: "wa_akg_homolog",
  email: "fixture@example.test", password: "synthetic-password", userId: "fixture-user",
  sessionId: "fixture-session", phone: "15550100101",
  state: "AUTOMATED", assignedUserId: null, canSend: false,
};

test("validates the synthetic execution shape without exposing secrets in errors", () => {
  assert.equal(parseBrowserLabConfig(config).origin, "http://127.0.0.1:3000");
  assert.equal(parseBrowserLabConfig(config).password, config.password);
  assert.equal(JSON.stringify(parseBrowserLabConfig(config)).includes(config.password), false);
  for (const change of [
    { baseUrl: "http://localhost:3000" }, { baseUrl: "https://127.0.0.1:3000" },
    { baseUrl: "http://127.0.0.1:3000/path" }, { confirmTarget: "other" },
    { phone: "0123" }, { phone: "1555@s.whatsapp.net" }, { state: "HUMAN_ACTIVE" },
    { canSend: "true" }, { password: "" },
  ]) {
    assert.throws(() => parseBrowserLabConfig({ ...config, ...change }), error =>
      /^BROWSER_LAB_BLOCKED:[A-Z_]+$/.test(error.message) && !error.message.includes(config.password));
  }
});

test("parses join and denial frames without treating unrelated packets as evidence", () => {
  const join = '42["join-conversation",{"sessionId":"fixture-session","remoteJid":"15550100101@s.whatsapp.net"}]';
  assert.deepEqual(parseConversationSocketFrame(join), { event: "join-conversation", sessionId: "fixture-session", jid: "15550100101@s.whatsapp.net" });
  assert.deepEqual(parseConversationSocketFrame('42["conversation-access-denied",{"sessionId":"fixture-session"}]'),
    { event: "conversation-access-denied", sessionId: "fixture-session" });
  for (const packet of ['42["join-conversation",{"sessionId":"fixture-session"}]', '42["other",{"sessionId":"fixture-session"}]', "not-json"]) {
    assert.equal(parseConversationSocketFrame(packet), null);
  }
});

test("parses only valid default-namespace attendance state events", () => {
  const packet = '42["attendance:update",{"sessionId":"fixture-session","type":"state","jid":"15550100101@s.whatsapp.net"}]';
  assert.equal(matchesAttendanceStateEvent(packet, config.sessionId, `${config.phone}@s.whatsapp.net`), true);
  assert.equal(matchesAttendanceStateEvent(packet, "other", `${config.phone}@s.whatsapp.net`), false);
  assert.equal(matchesAttendanceStateEvent(packet, config.sessionId, "other"), false);
  for (const frame of ["", "2", "42oops", '42["attendance:update",{"sessionId":"x","type":"state"}]', '42["other",{}]', '42/admin,["attendance:update",{}]']) {
    assert.equal(parseAttendanceFrame(frame), null);
  }
  assert.equal(matchesAttendanceStateEvent('42["attendance:update",{"sessionId":"fixture-session","type":"access"}]', config.sessionId, `${config.phone}@s.whatsapp.net`), false);
});
