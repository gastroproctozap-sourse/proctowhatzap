import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AttendanceSnapshot } from "../../src/modules/whatsapp/ai/attendance-domain";
import type { AttendancePrincipal, AttendanceService } from "../../src/modules/whatsapp/ai/attendance-service";
import { hasHumanReferral, listActiveHumanReferrals } from "../../src/modules/whatsapp/ai/human-referral-queue";
import { ResponseJournal } from "../../src/modules/whatsapp/ai/journal";

test("shared referral queue exposes only explicit requests in automated state", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wa-referral-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const journal = new ResponseJournal(root, "synthetic-referral-secret");
  const sessionId = "synthetic-session";
  const requestedJid = "12025550101@s.whatsapp.net";
  const unrelatedJid = "12025550102@s.whatsapp.net";
  await journal.write(JSON.stringify([sessionId, requestedJid, "request-1"]), {
    status: "human",
    decision: "human_request",
  });
  await journal.addHumanReferral(sessionId, requestedJid, "request-1");
  await journal.write(JSON.stringify([sessionId, unrelatedJid, "request-2"]), {
    status: "human",
    decision: "outgoing_pause",
  });
  await journal.addHumanReferral(sessionId, unrelatedJid, "request-2");

  assert.equal(await hasHumanReferral(journal, sessionId, requestedJid), true);
  assert.equal(await hasHumanReferral(journal, sessionId, unrelatedJid), false);

  const automated: AttendanceSnapshot = {
    conversation: { id: "opaque-hash", sessionId: "internal-session" },
    state: "AUTOMATED",
    assignedUserId: null,
    version: 0,
  };
  const owner: AttendancePrincipal = { userId: "owner", authMethod: "session" };
  const handler: AttendancePrincipal = { userId: "handler", authMethod: "session" };
  const service: Pick<AttendanceService, "getAttendance" | "getAttendanceForAssume"> = {
    async getAttendance(_principal, _sessionId, jid) {
      if (jid === requestedJid) return { ok: true, value: automated };
      return { ok: false, error: "FORBIDDEN" };
    },
    async getAttendanceForAssume(_principal, _sessionId, jid) {
      return jid === requestedJid
        ? { ok: true, value: automated }
        : { ok: false, error: "FORBIDDEN" };
    },
  };

  assert.deepEqual(
    await listActiveHumanReferrals(journal, service, owner, sessionId),
    [requestedJid],
  );
  assert.deepEqual(
    await listActiveHumanReferrals(journal, service, handler, sessionId),
    [requestedJid],
  );
  await journal.removeHumanReferral(sessionId, requestedJid);
  assert.equal(await hasHumanReferral(journal, sessionId, requestedJid), false);
});
