import type { Prisma, PrismaClient } from "@prisma/client";
import {
  ATTENDANCE_EVENT_TYPES,
  ATTENDANCE_STATES,
  type AttendanceCommandReceipt,
  type AttendanceEvent,
  type AttendanceEventHistorySnapshot,
  type AttendanceSnapshot,
  type HistoricalAttendanceEvent,
} from "./attendance-domain";
import type {
  AttendanceRecord,
  AttendanceRepository,
  AttendanceSessionRecord,
  AttendanceTransaction,
  AttendanceUserRecord,
  AutomatedDispatchRecord,
  NewAttendanceEvent,
  ScheduledDispatchRecord,
  SessionAccessRecord,
  StoredAttendanceEvent,
} from "./attendance-repository";

type PrismaAttendanceClient = Pick<PrismaClient, "$transaction">;
type PrismaAttendanceTransactionClient = Prisma.TransactionClient;

type AttendanceRow = {
  id: string;
  sessionId: string;
  remoteJid: string;
  jidHash: Uint8Array;
  state: string;
  assignedUserId: string | null;
  version: bigint;
};

type EventRow = {
  attendanceId: string;
  sessionIdSnapshot: string;
  sessionOwnerIdSnapshot: string;
  conversationHash: Uint8Array;
  conversationHashKeyVersion: number;
  type: string;
  actorType: string;
  actorId: string | null;
  previousState: string | null;
  state: string;
  previousAssigneeId: string | null;
  assigneeId: string | null;
  version: bigint;
  idempotencyKey: string;
  commandSignature: string;
  occurredAt: Date;
};

type PrismaErrorWithCode = { code?: unknown };
type ErrorRecord = Record<string, unknown>;

export type AttendancePersistenceErrorCode =
  | "UNIQUE_CONFLICT"
  | "FOREIGN_KEY_CONFLICT"
  | "RECORD_NOT_FOUND";

export class AttendancePersistenceError extends Error {
  readonly code: AttendancePersistenceErrorCode;
  readonly operation: string;
  readonly cause: unknown;

  constructor(
    code: AttendancePersistenceErrorCode,
    operation: string,
    cause?: unknown,
  ) {
    super(`ATTENDANCE_PERSISTENCE_${code}:${operation}`);
    this.name = "AttendancePersistenceError";
    this.code = code;
    this.operation = operation;
    this.cause = cause;
  }
}

export class AttendanceCommitOutcomeUnknownError extends Error {
  readonly code = "ATTENDANCE_COMMIT_OUTCOME_UNKNOWN";
  readonly cause: unknown;

  constructor(cause: unknown) {
    super("ATTENDANCE_COMMIT_OUTCOME_UNKNOWN");
    this.name = "AttendanceCommitOutcomeUnknownError";
    this.cause = cause;
  }
}

export class AttendancePersistenceUnsupportedError extends Error {
  readonly code = "ATTENDANCE_PERSISTENCE_OPERATION_UNSUPPORTED";
  readonly operation: string;

  constructor(operation: string) {
    super(`ATTENDANCE_PERSISTENCE_OPERATION_UNSUPPORTED:${operation}`);
    this.name = "AttendancePersistenceUnsupportedError";
    this.operation = operation;
  }
}

function prismaCode(error: unknown): string | null {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as PrismaErrorWithCode).code === "string"
  ) {
    return (error as PrismaErrorWithCode).code as string;
  }
  return null;
}

function hasMySqlErrorCode(error: unknown, expectedCode: string): boolean {
  const pending: unknown[] = [error];
  const visited = new Set<object>();

  while (pending.length > 0) {
    const current = pending.pop();
    if (typeof current !== "object" || current === null || visited.has(current)) {
      continue;
    }
    visited.add(current);

    const record = current as ErrorRecord;
    const code = record.code;
    const errno = record.errno;
    const message = record.message;
    if (
      typeof message === "string" &&
      /\bMysqlError\s*\{\s*code:\s*["']?1216\b/i.test(message)
    ) {
      return true;
    }
    if (
      (typeof code === "string" || typeof code === "number") &&
      String(code) === expectedCode
    ) {
      return true;
    }
    if (
      (typeof errno === "string" || typeof errno === "number") &&
      String(errno) === expectedCode
    ) {
      return true;
    }

    pending.push(record.cause, record.meta, record.originalError);
  }

  return false;
}

function throwPersistenceError(operation: string, error: unknown): never {
  const code = prismaCode(error);
  if (code === "P2003" || hasMySqlErrorCode(error, "1216")) {
    throw new AttendancePersistenceError(
      "FOREIGN_KEY_CONFLICT",
      operation,
      error,
    );
  }

  switch (code) {
    case "P2002":
      throw new AttendancePersistenceError("UNIQUE_CONFLICT", operation, error);
    case "P2025":
      throw new AttendancePersistenceError("RECORD_NOT_FOUND", operation, error);
    default:
      throw error;
  }
}

function assertString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`INVALID_ATTENDANCE_${name}`);
  }
  return value;
}

function toJidHashBytes(value: string): Buffer {
  if (!/^[\da-f]{64}$/i.test(value)) {
    throw new TypeError("INVALID_ATTENDANCE_JID_HASH");
  }
  return Buffer.from(value, "hex");
}

function toHex(bytes: Uint8Array, name: string): string {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 32) {
    throw new TypeError(`INVALID_ATTENDANCE_${name}`);
  }
  return Buffer.from(bytes).toString("hex");
}

function toSafeVersion(value: bigint, name: string): number {
  if (value < BigInt(0) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new TypeError(`INVALID_ATTENDANCE_${name}`);
  }
  return Number(value);
}

function mapAttendance(row: AttendanceRow): AttendanceRecord {
  if (!ATTENDANCE_STATES.includes(row.state as (typeof ATTENDANCE_STATES)[number])) {
    throw new TypeError("INVALID_ATTENDANCE_STATE");
  }
  return {
    id: assertString(row.id, "ID"),
    sessionId: assertString(row.sessionId, "SESSION_ID"),
    remoteJid: assertString(row.remoteJid, "REMOTE_JID"),
    jidHash: toHex(row.jidHash, "JID_HASH"),
    state: row.state as AttendanceSnapshot["state"],
    assignedUserId:
      row.assignedUserId === null
        ? null
        : assertString(row.assignedUserId, "ASSIGNED_USER_ID"),
    version: row.version,
  };
}

function mapEvent(row: EventRow): HistoricalAttendanceEvent {
  if (!ATTENDANCE_EVENT_TYPES.includes(row.type as (typeof ATTENDANCE_EVENT_TYPES)[number])) {
    throw new TypeError("INVALID_ATTENDANCE_EVENT_TYPE");
  }
  if (
    row.actorType !== "USER" &&
    row.actorType !== "SYSTEM" &&
    row.actorType !== "EXTERNAL"
  ) {
    throw new TypeError("INVALID_ATTENDANCE_EVENT_ACTOR");
  }
  if (
    row.actorType === "USER"
      ? typeof row.actorId !== "string" || row.actorId.length === 0
      : row.actorId !== null
  ) {
    throw new TypeError("INVALID_ATTENDANCE_EVENT_ACTOR_ID");
  }
  if (
    !ATTENDANCE_STATES.includes(
      row.state as (typeof ATTENDANCE_STATES)[number],
    ) ||
    (row.previousState !== null &&
      !ATTENDANCE_STATES.includes(
        row.previousState as (typeof ATTENDANCE_STATES)[number],
      ))
  ) {
    throw new TypeError("INVALID_ATTENDANCE_EVENT_STATE");
  }
  if (!(row.occurredAt instanceof Date) || !Number.isFinite(row.occurredAt.getTime())) {
    throw new TypeError("INVALID_ATTENDANCE_EVENT_TIME");
  }
  if (
    !Number.isSafeInteger(row.conversationHashKeyVersion) ||
    row.conversationHashKeyVersion <= 0
  ) {
    throw new TypeError("INVALID_ATTENDANCE_EVENT_KEY_VERSION");
  }
  return {
    attendanceIdSnapshot: assertString(row.attendanceId, "ATTENDANCE_ID_SNAPSHOT"),
    sessionIdSnapshot: assertString(row.sessionIdSnapshot, "SESSION_ID_SNAPSHOT"),
    sessionOwnerIdSnapshot: assertString(
      row.sessionOwnerIdSnapshot,
      "SESSION_OWNER_ID_SNAPSHOT",
    ),
    conversationHash: Buffer.from(toHex(row.conversationHash, "CONVERSATION_HASH"), "hex"),
    conversationHashKeyVersion: row.conversationHashKeyVersion,
    type: row.type as HistoricalAttendanceEvent["type"],
    actorType: row.actorType as HistoricalAttendanceEvent["actorType"],
    actorId: row.actorId,
    previousState: row.previousState as HistoricalAttendanceEvent["previousState"],
    state: row.state as HistoricalAttendanceEvent["state"],
    previousAssigneeId: row.previousAssigneeId,
    assigneeId: row.assigneeId,
    version: toSafeVersion(row.version, "EVENT_VERSION"),
    idempotencyKey: assertString(row.idempotencyKey, "IDEMPOTENCY_KEY"),
    commandSignature: assertString(row.commandSignature, "COMMAND_SIGNATURE"),
    occurredAt: row.occurredAt.toISOString(),
  };
}

function mapStoredEvent(row: EventRow): StoredAttendanceEvent {
  return {
    attendanceId: assertString(row.attendanceId, "ATTENDANCE_ID"),
    event: mapEvent(row),
  };
}

function eventAsCommandReceipt(
  event: HistoricalAttendanceEvent,
  attendance: AttendanceRecord,
): AttendanceCommandReceipt | null {
  if (
    event.actorType !== "USER" ||
    event.actorId === null ||
    !["ASSUMED", "TRANSFERRED", "RELEASED"].includes(event.type) ||
    event.sessionIdSnapshot !== attendance.sessionId ||
    event.attendanceIdSnapshot !== attendance.id
  ) {
    return null;
  }
  const resultEvent: AttendanceEvent = {
    type: event.type,
    conversation: {
      id: attendance.jidHash,
      sessionId: attendance.sessionId,
    },
    actorType: "USER",
    actorId: event.actorId,
    previousState: event.previousState,
    state: event.state,
    previousAssigneeId: event.previousAssigneeId,
    assigneeId: event.assigneeId,
    version: event.version,
    idempotencyKey: event.idempotencyKey,
    commandSignature: event.commandSignature,
    occurredAt: event.occurredAt,
  };
  return {
    idempotencyKey: event.idempotencyKey,
    commandSignature: event.commandSignature,
    result: {
      ok: true,
      duplicate: false,
      attendance: {
        conversation: { ...resultEvent.conversation },
        state: event.state,
        assignedUserId: event.assigneeId,
        version: event.version,
      },
      event: resultEvent,
    },
  };
}

function toSessionRecord(row: {
  id: string;
  sessionId: string;
  userId: string;
  status: string;
}): AttendanceSessionRecord {
  return {
    id: assertString(row.id, "SESSION_ID"),
    externalId: assertString(row.sessionId, "SESSION_EXTERNAL_ID"),
    ownerId: assertString(row.userId, "SESSION_OWNER_ID"),
    status: assertString(row.status, "SESSION_STATUS"),
  };
}

function unsupported(operation: string): never {
  throw new AttendancePersistenceUnsupportedError(operation);
}

class PrismaAttendanceTransaction implements AttendanceTransaction {
  constructor(private readonly tx: PrismaAttendanceTransactionClient) {}

  async lockUsers(userIds: readonly string[]): Promise<AttendanceUserRecord[]> {
    const result: AttendanceUserRecord[] = [];
    for (const id of [...new Set(userIds)].sort()) {
      const rows = await this.tx.$queryRaw<
        Array<{ id: string; role: string }>
      >`SELECT id, role FROM \`user\` WHERE id = ${id} FOR UPDATE`;
      if (rows[0]) {
        if (!["SUPERADMIN", "OWNER", "STAFF"].includes(rows[0].role)) {
          throw new TypeError("INVALID_ATTENDANCE_USER_ROLE");
        }
        result.push({ id: assertString(rows[0].id, "USER_ID"), role: rows[0].role as AttendanceUserRecord["role"] });
      }
    }
    return result;
  }

  async lockSessionByExternalId(
    externalId: string,
  ): Promise<AttendanceSessionRecord | null> {
    const rows = await this.tx.$queryRaw<
      Array<{ id: string; sessionId: string; userId: string; status: string }>
    >`SELECT id, sessionId, userId, status FROM \`session\` WHERE sessionId = ${externalId} FOR UPDATE`;
    return rows[0] ? toSessionRecord(rows[0]) : null;
  }

  async lockSessionByInternalId(
    internalId: string,
  ): Promise<AttendanceSessionRecord | null> {
    const rows = await this.tx.$queryRaw<
      Array<{ id: string; sessionId: string; userId: string; status: string }>
    >`SELECT id, sessionId, userId, status FROM \`session\` WHERE id = ${internalId} FOR UPDATE`;
    return rows[0] ? toSessionRecord(rows[0]) : null;
  }

  async lockSessionAccess(
    sessionId: string,
    userId: string,
  ): Promise<SessionAccessRecord | null> {
    const rows = await this.tx.$queryRaw<
      Array<{ sessionId: string; userId: string; canHandle: boolean | number }>
    >`SELECT sessionId, userId, canHandle FROM \`sessionaccess\` WHERE sessionId = ${sessionId} AND userId = ${userId} FOR UPDATE`;
    if (!rows[0]) return null;
    if (![true, false, 0, 1].includes(rows[0].canHandle)) {
      throw new TypeError("INVALID_SESSION_ACCESS_CAN_HANDLE");
    }
    return {
      sessionId: assertString(rows[0].sessionId, "SESSION_ACCESS_SESSION_ID"),
      userId: assertString(rows[0].userId, "SESSION_ACCESS_USER_ID"),
      canHandle: rows[0].canHandle === true || rows[0].canHandle === 1,
    };
  }

  async deleteSessionAccess(sessionId: string, userId: string): Promise<void> {
    const result = await this.tx.sessionAccess.deleteMany({
      where: { sessionId, userId },
    });
    if (result.count !== 1) {
      throw new AttendancePersistenceError(
        "RECORD_NOT_FOUND",
        "deleteSessionAccess",
      );
    }
  }

  async updateSessionAccessCanHandle(
    sessionId: string,
    userId: string,
    canHandle: boolean,
  ): Promise<void> {
    const result = await this.tx.sessionAccess.updateMany({
      where: { sessionId, userId },
      data: { canHandle },
    });
    if (result.count !== 1) {
      throw new AttendancePersistenceError(
        "RECORD_NOT_FOUND",
        "updateSessionAccessCanHandle",
      );
    }
  }

  async getOrCreateAttendance(input: {
    sessionId: string;
    remoteJid: string;
    jidHash: string;
  }): Promise<AttendanceRecord> {
    const jidHash = toJidHashBytes(input.jidHash);
    let row: AttendanceRow;
    try {
      row = (await this.tx.conversationAttendance.upsert({
        where: {
          sessionId_jidHash: { sessionId: input.sessionId, jidHash },
        },
        create: {
          sessionId: input.sessionId,
          remoteJid: input.remoteJid,
          jidHash,
          state: "AUTOMATED",
          assignedUserId: null,
          version: BigInt(0),
        },
        update: {},
      })) as AttendanceRow;
    } catch (error) {
      throwPersistenceError("getOrCreateAttendance", error);
    }
    const attendance = mapAttendance(row);
    if (
      attendance.sessionId !== input.sessionId ||
      attendance.jidHash !== input.jidHash.toLowerCase() ||
      attendance.remoteJid !== input.remoteJid
    ) {
      throw new Error("ATTENDANCE_JID_HASH_COLLISION_OR_SCOPE_MISMATCH");
    }
    return attendance;
  }

  async findAttendanceByConversation(input: {
    sessionId: string;
    remoteJid: string;
    jidHash: string;
  }): Promise<AttendanceRecord | null> {
    const jidHash = toJidHashBytes(input.jidHash);
    const row = (await this.tx.conversationAttendance.findUnique({
      where: {
        sessionId_jidHash: { sessionId: input.sessionId, jidHash },
      },
    })) as AttendanceRow | null;
    if (!row) return null;
    const attendance = mapAttendance(row);
    if (
      attendance.sessionId !== input.sessionId ||
      attendance.jidHash !== input.jidHash.toLowerCase() ||
      attendance.remoteJid !== input.remoteJid
    ) {
      throw new Error("ATTENDANCE_JID_HASH_COLLISION_OR_SCOPE_MISMATCH");
    }
    return attendance;
  }

  async findAttendanceById(id: string): Promise<AttendanceRecord | null> {
    const row = (await this.tx.conversationAttendance.findUnique({
      where: { id },
    })) as AttendanceRow | null;
    return row ? mapAttendance(row) : null;
  }

  async listAttendances(sessionId: string): Promise<AttendanceRecord[]> {
    const rows = (await this.tx.conversationAttendance.findMany({
      where: { sessionId },
      orderBy: { id: "asc" },
    })) as AttendanceRow[];
    return rows.map(mapAttendance);
  }

  async listAssignedAttendances(
    userId: string,
    sessionId?: string,
  ): Promise<AttendanceRecord[]> {
    const rows = (await this.tx.conversationAttendance.findMany({
      where: { assignedUserId: userId, ...(sessionId ? { sessionId } : {}) },
      orderBy: { id: "asc" },
    })) as AttendanceRow[];
    return rows.map(mapAttendance);
  }

  async findCommandReceipt(
    attendanceId: string,
    idempotencyKey: string,
  ): Promise<AttendanceCommandReceipt | null> {
    const stored = await this.findAttendanceEventByKey(
      attendanceId,
      idempotencyKey,
    );
    if (!stored) return null;
    const attendance = await this.findAttendanceById(attendanceId);
    if (!attendance) {
      throw new Error("ATTENDANCE_RECEIPT_WITHOUT_ATTENDANCE");
    }
    return eventAsCommandReceipt(stored.event, attendance);
  }

  async findAttendanceEventByKey(
    attendanceId: string,
    idempotencyKey: string,
  ): Promise<StoredAttendanceEvent | null> {
    const row = (await this.tx.conversationEvent.findUnique({
      where: {
        attendanceId_idempotencyKey: { attendanceId, idempotencyKey },
      },
    })) as EventRow | null;
    return row ? mapStoredEvent(row) : null;
  }

  async findAttendanceHistorySnapshot(
    attendanceId: string,
  ): Promise<AttendanceEventHistorySnapshot | null> {
    const row = (await this.tx.conversationEvent.findFirst({
      where: { attendanceId },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    })) as EventRow | null;
    if (!row) return null;
    const event = mapEvent(row);
    return {
      attendanceIdSnapshot: event.attendanceIdSnapshot,
      sessionIdSnapshot: event.sessionIdSnapshot,
      sessionOwnerIdSnapshot: event.sessionOwnerIdSnapshot,
      conversationHash: Buffer.from(event.conversationHash),
      conversationHashKeyVersion: event.conversationHashKeyVersion,
    };
  }

  async saveAttendance(
    attendanceId: string,
    expectedVersion: bigint,
    next: AttendanceSnapshot,
  ): Promise<boolean> {
    if (
      expectedVersion < BigInt(0) ||
      !Number.isSafeInteger(next.version) ||
      BigInt(next.version) !== expectedVersion + BigInt(1)
    ) {
      throw new TypeError("INVALID_ATTENDANCE_VERSION_UPDATE");
    }
    try {
      const result = await this.tx.conversationAttendance.updateMany({
        where: {
          id: attendanceId,
          sessionId: next.conversation.sessionId,
          version: expectedVersion,
        },
        data: {
          state: next.state,
          assignedUserId: next.assignedUserId,
          version: BigInt(next.version),
        },
      });
      return result.count === 1;
    } catch (error) {
      throwPersistenceError("saveAttendance", error);
    }
  }

  async appendAttendanceEvent(event: NewAttendanceEvent): Promise<void> {
    if (
      event.event.attendanceIdSnapshot !== event.attendanceId ||
      event.event.version < 0 ||
      !Number.isSafeInteger(event.event.version)
    ) {
      throw new TypeError("INVALID_ATTENDANCE_EVENT_SNAPSHOT");
    }
    try {
      await this.tx.conversationEvent.create({
        data: {
          attendanceId: event.attendanceId,
          sessionIdSnapshot: event.event.sessionIdSnapshot,
          sessionOwnerIdSnapshot: event.event.sessionOwnerIdSnapshot,
          conversationHash: Buffer.from(event.event.conversationHash),
          conversationHashKeyVersion:
            event.event.conversationHashKeyVersion,
          type: event.event.type,
          actorType: event.event.actorType,
          actorId: event.event.actorId,
          previousState: event.event.previousState,
          state: event.event.state,
          previousAssigneeId: event.event.previousAssigneeId,
          assigneeId: event.event.assigneeId,
          version: BigInt(event.event.version),
          idempotencyKey: event.event.idempotencyKey,
          commandSignature: event.event.commandSignature,
          occurredAt: new Date(event.event.occurredAt),
        },
      });
    } catch (error) {
      throwPersistenceError("appendAttendanceEvent", error);
    }
  }

  async appendCommandReceipt(
    attendanceId: string,
    receipt: AttendanceCommandReceipt,
  ): Promise<void> {
    const stored = await this.findCommandReceipt(
      attendanceId,
      receipt.idempotencyKey,
    );
    if (
      !stored ||
      stored.commandSignature !== receipt.commandSignature ||
      stored.result.attendance.version !== receipt.result.attendance.version ||
      stored.result.attendance.state !== receipt.result.attendance.state ||
      stored.result.attendance.assignedUserId !==
        receipt.result.attendance.assignedUserId ||
      stored.result.event.commandSignature !==
        receipt.result.event.commandSignature
    ) {
      throw new Error("ATTENDANCE_RECEIPT_EVENT_MISMATCH");
    }
  }

  async listAttendanceEvents(
    sessionIdSnapshot: string,
  ): Promise<StoredAttendanceEvent[]> {
    const rows = (await this.tx.conversationEvent.findMany({
      where: { sessionIdSnapshot },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    })) as EventRow[];
    return rows.map(mapStoredEvent);
  }

  async findHistoryOwnerSnapshot(
    sessionIdSnapshot: string,
  ): Promise<string | null> {
    const row = (await this.tx.conversationEvent.findFirst({
      where: { sessionIdSnapshot },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
      select: { sessionOwnerIdSnapshot: true },
    })) as { sessionOwnerIdSnapshot: string } | null;
    return row
      ? assertString(row.sessionOwnerIdSnapshot, "SESSION_OWNER_ID_SNAPSHOT")
      : null;
  }

  async setSessionStatus(sessionId: string, status: string): Promise<void> {
    const result = await this.tx.session.updateMany({
      where: { id: sessionId },
      data: { status },
    });
    if (result.count !== 1) {
      throw new AttendancePersistenceError(
        "RECORD_NOT_FOUND",
        "setSessionStatus",
      );
    }
  }

  async deleteSession(sessionId: string): Promise<void> {
    try {
      await this.tx.session.delete({ where: { id: sessionId } });
    } catch (error) {
      throwPersistenceError("deleteSession", error);
    }
  }

  async countOwnedSessions(userId: string): Promise<number> {
    return this.tx.session.count({ where: { userId } });
  }

  async countAssignedAttendances(userId: string): Promise<number> {
    return this.tx.conversationAttendance.count({
      where: { assignedUserId: userId },
    });
  }

  async deleteUser(userId: string): Promise<void> {
    try {
      await this.tx.user.delete({ where: { id: userId } });
    } catch (error) {
      throwPersistenceError("deleteUser", error);
    }
  }

  async findDispatch(): Promise<AutomatedDispatchRecord | null> {
    return unsupported("findDispatch");
  }

  async findOpenDispatch(): Promise<AutomatedDispatchRecord | null> {
    return unsupported("findOpenDispatch");
  }

  async insertDispatch(): Promise<void> {
    return unsupported("insertDispatch");
  }

  async updateDispatch(): Promise<void> {
    return unsupported("updateDispatch");
  }

  async appendDispatchEvent(): Promise<void> {
    return unsupported("appendDispatchEvent");
  }

  async getScheduledDispatch(): Promise<ScheduledDispatchRecord | null> {
    return unsupported("getScheduledDispatch");
  }

  async saveScheduledDispatch(): Promise<void> {
    return unsupported("saveScheduledDispatch");
  }
}

export class PrismaAttendanceRepository implements AttendanceRepository {
  constructor(private readonly client: PrismaAttendanceClient) {}

  async transaction<T>(
    work: (transaction: AttendanceTransaction) => Promise<T>,
  ): Promise<T> {
    let callbackCompleted = false;
    try {
      return await this.client.$transaction(async (tx) => {
        const result = await work(new PrismaAttendanceTransaction(tx));
        callbackCompleted = true;
        return result;
      });
    } catch (error) {
      if (callbackCompleted) {
        throw new AttendanceCommitOutcomeUnknownError(error);
      }
      throw error;
    }
  }
}
