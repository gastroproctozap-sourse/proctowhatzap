import type { ResponseJournal } from "./journal";
import { clearAttendancePause } from "./attendance-journal";

export type AttendanceFinalizationRecord = {
  version: 1;
  sessionId: string;
  jid: string;
  type: "assume" | "transfer" | "release";
  expectedVersion: number;
  idempotencyKey: string;
  actorId: string;
  targetUserId?: string;
  previousAssigneeId: string | null;
};

export type AttendanceFinalizationIntent = Omit<
  AttendanceFinalizationRecord,
  "version" | "previousAssigneeId"
>;

function finalizationKey(intent: AttendanceFinalizationIntent) {
  return JSON.stringify([
    "attendance-finalization",
    intent.sessionId,
    intent.jid,
    intent.idempotencyKey,
  ]);
}

function matchesIntent(
  existing: AttendanceFinalizationRecord,
  intent: AttendanceFinalizationIntent,
) {
  return (
    existing.version === 1 &&
    existing.sessionId === intent.sessionId &&
    existing.jid === intent.jid &&
    existing.type === intent.type &&
    existing.expectedVersion === intent.expectedVersion &&
    existing.idempotencyKey === intent.idempotencyKey &&
    existing.actorId === intent.actorId &&
    existing.targetUserId === intent.targetUserId
  );
}

export async function readAttendanceFinalizationRecord(
  journal: ResponseJournal,
  intent: AttendanceFinalizationIntent,
): Promise<AttendanceFinalizationRecord | null> {
  const existing = await journal.read<AttendanceFinalizationRecord>(
    finalizationKey(intent),
  );
  if (existing && !matchesIntent(existing, intent)) {
    throw new Error("ATTENDANCE_FINALIZATION_CONFLICT");
  }
  return existing;
}

export async function getAttendanceFinalizationRecord(
  journal: ResponseJournal,
  intent: AttendanceFinalizationIntent,
  previousAssignee: () => Promise<string | null>,
) {
  const key = finalizationKey(intent);
  return journal.locked(key, async () => {
    const existing = await journal.read<AttendanceFinalizationRecord>(key);
    if (existing) {
      if (!matchesIntent(existing, intent)) {
        throw new Error("ATTENDANCE_FINALIZATION_CONFLICT");
      }
      return existing;
    }
    const record: AttendanceFinalizationRecord = {
      version: 1,
      ...intent,
      previousAssigneeId: await previousAssignee(),
    };
    await journal.write(key, record);
    return record;
  });
}

export async function finalizeAttendanceCommand(
  record: AttendanceFinalizationRecord,
  dependencies: {
    journal: ResponseJournal;
    removeConversationRoom: (assignedUserId: string) => void;
    emitUpdate: (userIds: string[]) => void;
    notifyEligibleHandlers: () => Promise<void>;
  },
) {
  if (
    (record.type === "transfer" || record.type === "release") &&
    record.previousAssigneeId
  ) {
    dependencies.removeConversationRoom(record.previousAssigneeId);
  }

  const nextAssigneeId = record.type === "release"
    ? null
    : record.type === "transfer"
      ? record.targetUserId || null
      : record.actorId;
  const affectedUsers = [...new Set(
    [record.previousAssigneeId, nextAssigneeId, record.actorId]
      .filter((userId): userId is string => Boolean(userId)),
  )];
  dependencies.emitUpdate(affectedUsers);

  if (record.type === "assume") {
    await dependencies.journal.removeHumanReferral(record.sessionId, record.jid);
    await dependencies.notifyEligibleHandlers();
  } else if (record.type === "release") {
    await clearAttendancePause(dependencies.journal, record.sessionId, record.jid);
  }
}
