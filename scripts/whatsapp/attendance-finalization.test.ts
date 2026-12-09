import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  finalizeAttendanceCommand,
  getAttendanceFinalizationRecord,
  type AttendanceFinalizationIntent,
} from "../../src/modules/whatsapp/ai/attendance-command-finalizer";
import { ResponseJournal, type ChatState } from "../../src/modules/whatsapp/ai/journal";

async function createJournal(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "whatzap-attendance-finalize-"));
  t.after(async () => fs.rm(root, { recursive: true, force: true }));
  return new ResponseJournal(root, "synthetic-attendance-test-key");
}

function intent(type: AttendanceFinalizationIntent["type"]): AttendanceFinalizationIntent {
  return {
    sessionId: "synthetic-session",
    jid: "synthetic-contact@synthetic.invalid",
    type,
    expectedVersion: 1,
    idempotencyKey: `finalize-${type}-retry-01`,
    actorId: "staff-a",
    ...(type === "transfer" ? { targetUserId: "staff-b" } : {}),
  };
}

test("attendance finalization retries recover committed side effects without duplicate referrals", async (t) => {
  const journal = await createJournal(t);
  const command = intent("assume");
  await journal.addHumanReferral(command.sessionId, command.jid, "synthetic-message");

  let previousAssigneeReads = 0;
  const record = await getAttendanceFinalizationRecord(journal, command, async () => {
    previousAssigneeReads++;
    return null;
  });
  const duplicateRecord = await getAttendanceFinalizationRecord(journal, command, async () => {
    previousAssigneeReads++;
    return "unexpected";
  });
  assert.deepEqual(duplicateRecord, record);
  assert.equal(previousAssigneeReads, 1);

  let notificationAttempts = 0;
  const dependencies = {
    journal,
    removeConversationRoom: () => {},
    emitUpdate: () => {},
    notifyEligibleHandlers: async () => {
      notificationAttempts++;
      if (notificationAttempts === 1) throw new Error("synthetic queue failure");
    },
  };
  await assert.rejects(finalizeAttendanceCommand(record, dependencies), /synthetic queue failure/);
  assert.deepEqual(await journal.listHumanReferrals(command.sessionId), []);
  await finalizeAttendanceCommand(record, dependencies);
  assert.deepEqual(await journal.listHumanReferrals(command.sessionId), []);
  assert.equal(notificationAttempts, 2);
});

test("release finalization can retry after its journal write fails", async (t) => {
  const journal = await createJournal(t);
  const command = intent("release");
  const stateKey = JSON.stringify([command.sessionId, command.jid]);
  await journal.write(stateKey, { human: true, botIds: ["synthetic-bot"] } satisfies ChatState);
  const record = {
    version: 1 as const,
    ...command,
    previousAssigneeId: "staff-a",
  };

  const write = journal.write.bind(journal);
  let failOnce = true;
  journal.write = async (key, value) => {
    if (key === stateKey && failOnce) {
      failOnce = false;
      throw new Error("synthetic journal write failure");
    }
    return write(key, value);
  };
  const dependencies = {
    journal,
    removeConversationRoom: () => {},
    emitUpdate: () => {},
    notifyEligibleHandlers: async () => {},
  };

  await assert.rejects(finalizeAttendanceCommand(record, dependencies), /synthetic journal write failure/);
  assert.equal((await journal.read<ChatState>(stateKey))?.human, true);
  await finalizeAttendanceCommand(record, dependencies);
  assert.deepEqual(await journal.read<ChatState>(stateKey), { human: false, botIds: ["synthetic-bot"] });
});
