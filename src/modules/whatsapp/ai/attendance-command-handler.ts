import { attendanceDto } from "./attendance-dto";
import { createAttendanceJidHash } from "./attendance-domain";
import type { AttendanceCommand } from "./attendance-domain";
import type { AttendancePrincipal, AttendanceService } from "./attendance-service";

type AttendanceCommandHandlerInput = {
  sessionId: string;
  jid: string;
  type: "assume" | "transfer" | "release";
  expectedVersion: number;
  idempotencyKey: string;
  targetUserId?: string;
};

export async function changeAttendanceForPrincipal(
  service: AttendanceService,
  principal: AttendancePrincipal,
  input: AttendanceCommandHandlerInput,
  options: {
    assumeReplayOnly?: boolean;
    replayOnly?: { sessionDbId: string };
  } = {},
) {
  if (
    typeof input.sessionId !== "string" ||
    !input.sessionId ||
    typeof input.jid !== "string" ||
    !input.jid ||
    !["assume", "transfer", "release"].includes(input.type) ||
    !Number.isSafeInteger(input.expectedVersion) ||
    input.expectedVersion < 0 ||
    typeof input.idempotencyKey !== "string" ||
    !/^[A-Za-z0-9._:-]{8,128}$/.test(input.idempotencyKey)
  ) {
    return { ok: false as const, error: "INVALID_INPUT" as const };
  }
  if (
    input.type === "transfer" &&
    (typeof input.targetUserId !== "string" || !input.targetUserId.trim())
  ) {
    return { ok: false as const, error: "INVALID_INPUT" as const };
  }

  let current = await service.getAttendance(
    principal,
    input.sessionId,
    input.jid,
  );
  if (!current.ok && input.type === "assume" && current.error === "FORBIDDEN") {
    current = await service.getAttendanceForAssume(
      principal,
      input.sessionId,
      input.jid,
    );
  }
  if (
    !current.ok &&
    current.error === "FORBIDDEN" &&
    options.replayOnly?.sessionDbId
  ) {
    current = {
      ok: true,
      value: {
        conversation: {
          id: createAttendanceJidHash(input.jid).toString("hex"),
          sessionId: options.replayOnly.sessionDbId,
        },
        state: "AUTOMATED",
        assignedUserId: null,
        version: 0,
      },
    };
  }
  if (!current.ok) return current;

  const base = {
    conversation: current.value.conversation,
    actorId: principal.userId,
    expectedVersion: input.expectedVersion,
    idempotencyKey: input.idempotencyKey,
  };
  let command: AttendanceCommand;
  if (input.type === "transfer") {
    if (!input.targetUserId) {
      return { ok: false as const, error: "INVALID_INPUT" as const };
    }
    command = {
          ...base,
          type: "transfer" as const,
          targetUserId: input.targetUserId,
        };
  } else {
    command = { ...base, type: input.type };
  }

  const result = await service.transition(
    {
      principal,
      sessionExternalId: input.sessionId,
      remoteJid: input.jid,
      command,
    },
    new Date().toISOString(),
    {
      assumeReplayOnly: options.assumeReplayOnly,
      replayOnly: Boolean(options.replayOnly),
    },
  );
  if (!result.ok) return result;
  return {
    ok: true as const,
    value: attendanceDto(result.value.attendance),
    duplicate: result.value.duplicate,
  };
}
