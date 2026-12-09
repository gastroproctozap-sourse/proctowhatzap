import { createHash, createHmac } from "node:crypto";

export const ATTENDANCE_STATES = ["AUTOMATED", "HUMAN_ACTIVE"] as const;
export type AttendanceState = (typeof ATTENDANCE_STATES)[number];

export const ATTENDANCE_EVENT_TYPES = [
  "ASSUMED",
  "TRANSFERRED",
  "RELEASED",
  "SESSION_DELETED",
  "LEGACY_IMPORTED",
  "EXTERNAL_INTERVENTION",
  "AI_DISPATCH_CLAIMED",
  "AI_DISPATCH_UNKNOWN",
] as const;
export type AttendanceEventType = (typeof ATTENDANCE_EVENT_TYPES)[number];

const HISTORY_HMAC_DOMAIN = Buffer.from(
  "WA-AKG:attendance-conversation:v1\u0000",
  "utf8",
);
const ATTENDANCE_JID_HASH_DOMAIN = Buffer.from(
  "WA-AKG:attendance-jid:v1\u0000",
  "utf8",
);
const MIN_HISTORY_HMAC_KEY_BYTES = 32;
const MAX_HMAC_KEY_VERSION = 2_147_483_647;

export type AttendancePermission =
  | "SUPERADMIN"
  | "SESSION_OWNER"
  | "HANDLER"
  | "READ_ONLY"
  | "REVOKED"
  | "NONE";

export type AttendanceAuthorizationContext = {
  actorId: string;
  authMethod: "session" | "apiKey";
  permission: AttendancePermission;
};

export type AttendanceTransferTargetContext = {
  userId: string;
  permission: AttendancePermission;
};

export type AttendanceConversation = {
  id: string;
  sessionId: string;
};

export type AttendanceSnapshot = {
  conversation: AttendanceConversation;
  state: AttendanceState;
  assignedUserId: string | null;
  version: number;
};

type AttendanceCommandBase = {
  conversation: AttendanceConversation;
  actorId: string;
  expectedVersion: number;
  idempotencyKey: string;
};

export type AttendanceCommand =
  | (AttendanceCommandBase & { type: "assume" })
  | (AttendanceCommandBase & { type: "transfer"; targetUserId: string })
  | (AttendanceCommandBase & { type: "release" });

export type AttendanceEventActor =
  | { actorType: "USER"; actorId: string }
  | { actorType: "SYSTEM" | "EXTERNAL"; actorId: null };

export type AttendanceEvent = AttendanceEventActor & {
  type: AttendanceEventType;
  conversation: AttendanceConversation;
  previousState: AttendanceState | null;
  state: AttendanceState;
  previousAssigneeId: string | null;
  assigneeId: string | null;
  version: number;
  idempotencyKey: string;
  commandSignature: string;
  occurredAt: string;
};

export type AttendanceEventHistorySnapshot = {
  attendanceIdSnapshot: string;
  sessionIdSnapshot: string;
  sessionOwnerIdSnapshot: string;
  conversationHash: Uint8Array;
  conversationHashKeyVersion: number;
};

export type HistoricalAttendanceEvent = Omit<AttendanceEvent, "conversation"> &
  AttendanceEventHistorySnapshot;

export type ConversationHmacInput = {
  sessionId: string;
  remoteJid: string;
  key: Uint8Array | undefined;
  keyVersion: number;
};

export type AttendanceHistoryIdentityInput = {
  attendanceId: string;
  sessionOwnerId: string;
  remoteJid: string;
  key: Uint8Array | undefined;
  keyVersion: number;
};

export type AttendanceTransitionSuccess = {
  ok: true;
  duplicate: boolean;
  attendance: AttendanceSnapshot;
  event: AttendanceEvent;
};

export type AttendanceErrorCode =
  | "INVALID_COMMAND"
  | "ACTOR_CONTEXT_MISMATCH"
  | "AUTHENTICATION_REQUIRED"
  | "API_KEY_NOT_ALLOWED"
  | "FORBIDDEN"
  | "VERSION_CONFLICT"
  | "INVALID_TRANSITION"
  | "ASSIGNED_TO_OTHER"
  | "TARGET_NOT_AUTHORIZED"
  | "IDEMPOTENCY_CONFLICT"
  | "PERSISTENCE_FAILED";

export type AttendanceTransitionFailure = {
  ok: false;
  error: {
    code: AttendanceErrorCode;
  };
};

export type AttendanceTransitionResult =
  | AttendanceTransitionSuccess
  | AttendanceTransitionFailure;

export type AttendanceCommandReceipt = {
  idempotencyKey: string;
  commandSignature: string;
  result: AttendanceTransitionSuccess;
};

export type AttendanceTransitionOptions = {
  occurredAt: string;
  receipts?: readonly AttendanceCommandReceipt[];
  transferTarget?: AttendanceTransferTargetContext;
};

function failure(code: AttendanceErrorCode): AttendanceTransitionFailure {
  return { ok: false, error: { code } };
}

function isNonEmptyString(value: string) {
  return value.trim().length > 0;
}

function isValidConversation(value: AttendanceConversation) {
  return isNonEmptyString(value.id) && isNonEmptyString(value.sessionId);
}

function isValidSnapshot(value: AttendanceSnapshot) {
  return (
    isValidConversation(value.conversation) &&
    ATTENDANCE_STATES.includes(value.state) &&
    isValidVersion(value.version) &&
    (value.assignedUserId === null || isNonEmptyString(value.assignedUserId)) &&
    (value.state !== "AUTOMATED" || value.assignedUserId === null)
  );
}

function isValidIdempotencyKey(value: string) {
  return /^[A-Za-z0-9._:-]{8,128}$/.test(value);
}

function isValidVersion(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isAdministrator(permission: AttendancePermission) {
  return permission === "SUPERADMIN" || permission === "SESSION_OWNER";
}

function canOperate(permission: AttendancePermission) {
  return isAdministrator(permission) || permission === "HANDLER";
}

function commandEventType(command: AttendanceCommand): AttendanceEventType {
  switch (command.type) {
    case "assume":
      return "ASSUMED";
    case "transfer":
      return "TRANSFERRED";
    case "release":
      return "RELEASED";
  }
}

export function attendanceCommandSignature(command: AttendanceCommand) {
  const actionData = command.type === "transfer" ? command.targetUserId : null;
  return JSON.stringify([
    command.type,
    command.conversation.id,
    command.conversation.sessionId,
    command.actorId,
    command.expectedVersion,
    actionData,
  ]);
}

function isValidEventActor(actor: AttendanceEventActor) {
  return (
    (actor.actorType === "USER" && isNonEmptyString(actor.actorId)) ||
    ((actor.actorType === "SYSTEM" || actor.actorType === "EXTERNAL") &&
      actor.actorId === null)
  );
}

function isValidHmacKeyVersion(keyVersion: number) {
  return (
    Number.isSafeInteger(keyVersion) &&
    keyVersion > 0 &&
    keyVersion <= MAX_HMAC_KEY_VERSION
  );
}

export function createConversationHmac(
  input: ConversationHmacInput,
): Buffer {
  if (
    !isNonEmptyString(input.sessionId) ||
    !isNonEmptyString(input.remoteJid) ||
    !(input.key instanceof Uint8Array) ||
    input.key.byteLength < MIN_HISTORY_HMAC_KEY_BYTES ||
    !isValidHmacKeyVersion(input.keyVersion)
  ) {
    throw new TypeError("INVALID_CONVERSATION_HMAC_INPUT");
  }

  const sessionIdBytes = Buffer.from(input.sessionId, "utf8");
  const remoteJidBytes = Buffer.from(input.remoteJid, "utf8");
  const keyVersionBytes = Buffer.alloc(4);
  keyVersionBytes.writeUInt32BE(input.keyVersion);
  const sessionIdLengthBytes = Buffer.alloc(4);
  sessionIdLengthBytes.writeUInt32BE(sessionIdBytes.byteLength);

  return createHmac("sha256", input.key)
    .update(HISTORY_HMAC_DOMAIN)
    .update(keyVersionBytes)
    .update(sessionIdLengthBytes)
    .update(sessionIdBytes)
    .update(remoteJidBytes)
    .digest();
}

export function createAttendanceJidHash(remoteJid: string): Buffer {
  if (!isNonEmptyString(remoteJid)) {
    throw new TypeError("INVALID_ATTENDANCE_JID");
  }

  return createHash("sha256")
    .update(ATTENDANCE_JID_HASH_DOMAIN)
    .update(Buffer.from(remoteJid, "utf8"))
    .digest();
}

export function createAttendanceEventHistorySnapshot(
  conversation: AttendanceConversation,
  input: AttendanceHistoryIdentityInput,
): AttendanceEventHistorySnapshot {
  if (
    !isValidConversation(conversation) ||
    !isNonEmptyString(input.attendanceId) ||
    !isNonEmptyString(input.sessionOwnerId)
  ) {
    throw new TypeError("INVALID_ATTENDANCE_HISTORY_IDENTITY");
  }

  return {
    attendanceIdSnapshot: input.attendanceId,
    sessionIdSnapshot: conversation.sessionId,
    sessionOwnerIdSnapshot: input.sessionOwnerId,
    conversationHash: createConversationHmac({
      sessionId: conversation.sessionId,
      remoteJid: input.remoteJid,
      key: input.key,
      keyVersion: input.keyVersion,
    }),
    conversationHashKeyVersion: input.keyVersion,
  };
}

export function snapshotAttendanceEvent(
  event: AttendanceEvent,
  snapshot: AttendanceEventHistorySnapshot,
): HistoricalAttendanceEvent {
  if (
    !isValidConversation(event.conversation) ||
    !isValidEventActor(event) ||
    !isValidIdempotencyKey(event.idempotencyKey) ||
    !isNonEmptyString(event.commandSignature) ||
    !Number.isFinite(Date.parse(event.occurredAt)) ||
    !isNonEmptyString(snapshot.attendanceIdSnapshot) ||
    !isNonEmptyString(snapshot.sessionIdSnapshot) ||
    !isNonEmptyString(snapshot.sessionOwnerIdSnapshot) ||
    snapshot.sessionIdSnapshot !== event.conversation.sessionId ||
    !(snapshot.conversationHash instanceof Uint8Array) ||
    snapshot.conversationHash.byteLength !== 32 ||
    !isValidHmacKeyVersion(snapshot.conversationHashKeyVersion)
  ) {
    throw new TypeError("INVALID_ATTENDANCE_EVENT_SNAPSHOT");
  }

  return {
    type: event.type,
    actorType: event.actorType,
    actorId: event.actorId,
    previousState: event.previousState,
    state: event.state,
    previousAssigneeId: event.previousAssigneeId,
    assigneeId: event.assigneeId,
    version: event.version,
    idempotencyKey: event.idempotencyKey,
    commandSignature: event.commandSignature,
    occurredAt: event.occurredAt,
    ...snapshot,
    conversationHash: Buffer.from(snapshot.conversationHash),
  };
}

export type SessionDeletedEventInput = {
  current: AttendanceSnapshot;
  actor: AttendanceEventActor;
  idempotencyKey: string;
  occurredAt: string;
  historySnapshot: AttendanceEventHistorySnapshot;
};

export function createSessionDeletedAttendanceEvent(
  input: SessionDeletedEventInput,
): HistoricalAttendanceEvent {
  const { current, actor, idempotencyKey, occurredAt, historySnapshot } =
    input;
  if (
    !isValidSnapshot(current) ||
    !isValidEventActor(actor) ||
    !isValidIdempotencyKey(idempotencyKey) ||
    !Number.isFinite(Date.parse(occurredAt))
  ) {
    throw new TypeError("INVALID_SESSION_DELETED_EVENT");
  }

  const event: AttendanceEvent = {
    type: "SESSION_DELETED",
    conversation: { ...current.conversation },
    ...actor,
    previousState: current.state,
    state: current.state,
    previousAssigneeId: current.assignedUserId,
    assigneeId: current.assignedUserId,
    version: current.version,
    idempotencyKey,
    commandSignature: JSON.stringify([
      "SESSION_DELETED",
      current.conversation.sessionId,
      historySnapshot.attendanceIdSnapshot,
      actor.actorType,
      actor.actorId,
      current.version,
    ]),
    occurredAt,
  };

  return snapshotAttendanceEvent(event, historySnapshot);
}

export type AttendanceInterventionSource =
  | "WHATSAPP_FROM_ME"
  | "API_KEY_SEND"
  | "LEGACY_AMBIGUOUS"
  | "DISPATCH_UNKNOWN";

export type AttendanceInterventionInput = {
  current: AttendanceSnapshot;
  source: AttendanceInterventionSource;
  idempotencyKey: string;
  occurredAt: string;
};

export function recordAttendanceIntervention(
  input: AttendanceInterventionInput,
): AttendanceTransitionResult {
  const { current, source, idempotencyKey, occurredAt } = input;
  if (
    !isValidSnapshot(current) ||
    ![
      "WHATSAPP_FROM_ME",
      "API_KEY_SEND",
      "LEGACY_AMBIGUOUS",
      "DISPATCH_UNKNOWN",
    ].includes(source) ||
    !isValidIdempotencyKey(idempotencyKey) ||
    !Number.isFinite(Date.parse(occurredAt))
  ) {
    return failure("INVALID_COMMAND");
  }

  const eventType: AttendanceEventType =
    source === "LEGACY_AMBIGUOUS"
      ? "LEGACY_IMPORTED"
      : source === "DISPATCH_UNKNOWN"
        ? "AI_DISPATCH_UNKNOWN"
        : "EXTERNAL_INTERVENTION";
  const actorType: AttendanceEventActor["actorType"] =
    source === "WHATSAPP_FROM_ME" ? "EXTERNAL" : "SYSTEM";
  const actor: AttendanceEventActor = { actorType, actorId: null };
  const changesState = current.state !== "HUMAN_ACTIVE";

  if (changesState && current.version === Number.MAX_SAFE_INTEGER) {
    return failure("INVALID_COMMAND");
  }

  const attendance: AttendanceSnapshot = {
    conversation: { ...current.conversation },
    state: "HUMAN_ACTIVE",
    assignedUserId: current.assignedUserId,
    version: current.version + (changesState ? 1 : 0),
  };
  const event: AttendanceEvent = {
    type: eventType,
    conversation: { ...current.conversation },
    ...actor,
    previousState: current.state,
    state: attendance.state,
    previousAssigneeId: current.assignedUserId,
    assigneeId: attendance.assignedUserId,
    version: attendance.version,
    idempotencyKey,
    commandSignature: JSON.stringify([
      eventType,
      source,
      current.conversation.id,
      current.conversation.sessionId,
      current.version,
    ]),
    occurredAt,
  };

  return { ok: true, duplicate: false, attendance, event };
}

function isAuthorizedTransferTarget(permission: AttendancePermission) {
  return canOperate(permission);
}

/**
 * Authorization is resolved by the server from the authenticated actor and persisted access.
 * Never construct this context from client-supplied role or permission fields.
 */
export function transitionAttendance(
  current: AttendanceSnapshot,
  command: AttendanceCommand,
  authorization: AttendanceAuthorizationContext,
  options: AttendanceTransitionOptions,
): AttendanceTransitionResult {
  if (
    !isValidSnapshot(current) ||
    !isValidConversation(command.conversation) ||
    current.conversation.id !== command.conversation.id ||
    current.conversation.sessionId !== command.conversation.sessionId ||
    !isValidVersion(command.expectedVersion) ||
    !isValidIdempotencyKey(command.idempotencyKey) ||
    !isNonEmptyString(command.actorId) ||
    !["assume", "transfer", "release"].includes(command.type) ||
    !Number.isFinite(Date.parse(options.occurredAt))
  ) {
    return failure("INVALID_COMMAND");
  }

  if (!isNonEmptyString(authorization.actorId)) {
    return failure("AUTHENTICATION_REQUIRED");
  }

  if (authorization.actorId !== command.actorId) {
    return failure("ACTOR_CONTEXT_MISMATCH");
  }

  if (authorization.authMethod !== "session") {
    return failure("API_KEY_NOT_ALLOWED");
  }

  if (!canOperate(authorization.permission)) {
    return failure("FORBIDDEN");
  }

  const commandSignature = attendanceCommandSignature(command);
  const previous = options.receipts?.find(
    receipt => receipt.idempotencyKey === command.idempotencyKey,
  );
  if (previous) {
    if (previous.commandSignature !== commandSignature) {
      return failure("IDEMPOTENCY_CONFLICT");
    }
    return { ...previous.result, duplicate: true };
  }

  if (command.expectedVersion !== current.version) {
    return failure("VERSION_CONFLICT");
  }

  let state = current.state;
  let assignedUserId = current.assignedUserId;

  switch (command.type) {
    case "assume": {
      if (current.state === "AUTOMATED" && current.assignedUserId !== null) {
        return failure("INVALID_TRANSITION");
      }
      if (current.state === "HUMAN_ACTIVE") {
        if (current.assignedUserId === command.actorId) {
          return failure("INVALID_TRANSITION");
        }
        if (
          current.assignedUserId !== null &&
          !isAdministrator(authorization.permission)
        ) {
          return failure("ASSIGNED_TO_OTHER");
        }
      }
      state = "HUMAN_ACTIVE";
      assignedUserId = command.actorId;
      break;
    }
    case "transfer": {
      if (current.state !== "HUMAN_ACTIVE") {
        return failure("INVALID_TRANSITION");
      }
      const isAssignedHandler =
        authorization.permission === "HANDLER" &&
        current.assignedUserId === command.actorId;
      if (!isAdministrator(authorization.permission) && !isAssignedHandler) {
        return failure("FORBIDDEN");
      }
      if (
        !isNonEmptyString(command.targetUserId) ||
        command.targetUserId === current.assignedUserId ||
        options.transferTarget?.userId !== command.targetUserId ||
        !options.transferTarget ||
        !isAuthorizedTransferTarget(options.transferTarget.permission)
      ) {
        return failure("TARGET_NOT_AUTHORIZED");
      }
      assignedUserId = command.targetUserId;
      break;
    }
    case "release": {
      if (current.state !== "HUMAN_ACTIVE") {
        return failure("INVALID_TRANSITION");
      }
      const isAssignedHandler =
        authorization.permission === "HANDLER" &&
        current.assignedUserId === command.actorId;
      if (!isAdministrator(authorization.permission) && !isAssignedHandler) {
        return failure("FORBIDDEN");
      }
      state = "AUTOMATED";
      assignedUserId = null;
      break;
    }
  }

  if (current.version === Number.MAX_SAFE_INTEGER) {
    return failure("INVALID_COMMAND");
  }

  const attendance: AttendanceSnapshot = {
    conversation: { ...current.conversation },
    state,
    assignedUserId,
    version: current.version + 1,
  };
  const event: AttendanceEvent = {
    type: commandEventType(command),
    conversation: { ...current.conversation },
    actorType: "USER",
    actorId: command.actorId,
    previousState: current.state,
    state: attendance.state,
    previousAssigneeId: current.assignedUserId,
    assigneeId: attendance.assignedUserId,
    version: attendance.version,
    idempotencyKey: command.idempotencyKey,
    commandSignature,
    occurredAt: options.occurredAt,
  };

  return { ok: true, duplicate: false, attendance, event };
}
