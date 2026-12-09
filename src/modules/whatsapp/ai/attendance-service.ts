import { createHash } from "node:crypto";
import {
  createAttendanceEventHistorySnapshot,
  createAttendanceJidHash,
  createSessionDeletedAttendanceEvent,
  recordAttendanceIntervention,
  snapshotAttendanceEvent,
  transitionAttendance,
  type AttendanceCommand,
  type AttendanceEvent,
  type AttendanceInterventionSource,
  type AttendanceEventHistorySnapshot,
  type AttendancePermission,
  type AttendanceSnapshot,
  type HistoricalAttendanceEvent,
} from "./attendance-domain";
import type {
  AttendanceRecord,
  AttendanceHistoryKey,
  AttendanceRepository,
  AttendanceSessionRecord,
  AttendanceTransaction,
  AttendanceUserRecord,
  AutomatedDispatchRecord,
  DispatchSource,
  ScheduledDispatchRecord,
} from "./attendance-repository";

export type AttendancePrincipal = {
  userId: string;
  authMethod: "session" | "apiKey";
};

export type AttendanceServiceErrorCode =
  | "AUTHENTICATION_REQUIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "SESSION_DELETING"
  | "SESSION_NOT_CONNECTED"
  | "VERSION_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "INVALID_TRANSITION"
  | "ASSIGNED_TO_OTHER"
  | "TARGET_NOT_AUTHORIZED"
  | "DISPATCH_IN_PROGRESS"
  | "DISPATCH_UNKNOWN_REVIEW"
  | "ASSIGNED_USER_MUST_BE_TRANSFERRED"
  | "INVALID_INPUT";

export type AttendanceServiceResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: AttendanceServiceErrorCode };

export type AttendanceCommandInput = {
  principal: AttendancePrincipal;
  sessionExternalId: string;
  remoteJid: string;
  command: AttendanceCommand;
};

export type AttendanceInterventionInput = {
  sessionExternalId: string;
  remoteJid: string;
  source: "WHATSAPP_FROM_ME" | "LEGACY_AMBIGUOUS";
  sourceId: string;
  occurredAt: string;
};

export type ScheduledOccurrenceDecision =
  | "ELIGIBLE"
  | "SUSPENDED_HUMAN"
  | "REQUIRES_RESUME"
  | "SKIP_BACKLOG"
  | "UNKNOWN_REVIEW"
  | "DISCARDED";

export type AttendanceServiceOptions = {
  repository: AttendanceRepository;
  historyKeyForSession: (sessionId: string) => AttendanceHistoryKey;
};

type AuthorizationContext = {
  actor: AttendanceUserRecord;
  session: AttendanceSessionRecord;
  permission: AttendancePermission;
  permissionsByUserId: Map<string, AttendancePermission>;
};

type AttendanceMutationResult = {
  attendance: AttendanceSnapshot;
  event: HistoricalAttendanceEvent;
  duplicate: boolean;
};

function success<T>(value: T): AttendanceServiceResult<T> {
  return { ok: true, value };
}

function failure<T = never>(
  error: AttendanceServiceErrorCode,
): AttendanceServiceResult<T> {
  return { ok: false, error };
}

function toSnapshot(
  record: Awaited<ReturnType<AttendanceTransaction["getOrCreateAttendance"]>>,
): AttendanceSnapshot | null {
  const version =
    record.version >= BigInt(0) &&
    record.version <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(record.version)
      : Number.NaN;
  if (
    typeof record.jidHash !== "string" ||
    typeof record.sessionId !== "string" ||
    !Number.isSafeInteger(version) ||
    version < 0 ||
    (record.state !== "AUTOMATED" && record.state !== "HUMAN_ACTIVE") ||
    (record.assignedUserId !== null &&
      typeof record.assignedUserId !== "string")
  ) {
    return null;
  }
  return {
    conversation: {
      id: record.jidHash,
      sessionId: record.sessionId,
    },
    state: record.state,
    assignedUserId: record.assignedUserId,
    version,
  };
}

async function findAttendanceWithoutCreation(
  tx: AttendanceTransaction,
  input: { sessionId: string; remoteJid: string; jidHash: string },
): Promise<AttendanceRecord | null> {
  const record = tx.findAttendanceByConversation
    ? await tx.findAttendanceByConversation(input)
    : (await tx.listAttendances(input.sessionId)).find(
        (attendance) => attendance.jidHash === input.jidHash,
      ) ?? null;
  if (record && record.remoteJid !== input.remoteJid) {
    throw new Error("ATTENDANCE_JID_HASH_COLLISION");
  }
  return record;
}

function emptyAttendanceSnapshot(
  sessionId: string,
  jidHash: string,
): AttendanceSnapshot {
  return {
    conversation: { id: jidHash, sessionId },
    state: "AUTOMATED",
    assignedUserId: null,
    version: 0,
  };
}

function canAdministerHistory(permission: AttendancePermission): boolean {
  return permission === "SUPERADMIN" || permission === "SESSION_OWNER";
}

function derivePermission(
  user: AttendanceUserRecord,
  session: AttendanceSessionRecord,
  access: Awaited<ReturnType<AttendanceTransaction["lockSessionAccess"]>>,
  authMethod: AttendancePrincipal["authMethod"],
): AttendancePermission {
  if (user.role === "SUPERADMIN") return "SUPERADMIN";
  if (session.ownerId === user.id) return "SESSION_OWNER";
  if (access?.canHandle && authMethod === "session") return "HANDLER";
  return access ? "READ_ONLY" : "NONE";
}

async function loadAuthorizationContext(
  tx: AttendanceTransaction,
  principal: AttendancePrincipal,
  sessionExternalId: string,
  extraUserIds: string[] = [],
  allowDeleting = false,
): Promise<AuthorizationContext | AttendanceServiceErrorCode> {
  if (
    !principal ||
    typeof principal.userId !== "string" ||
    principal.userId.length === 0
  ) {
    return "AUTHENTICATION_REQUIRED";
  }
  const ids = [...new Set([principal.userId, ...extraUserIds])].sort();
  const users = await tx.lockUsers(ids);
  const usersById = new Map(users.map((user) => [user.id, user]));
  const actor = usersById.get(principal.userId);
  if (!actor) return "AUTHENTICATION_REQUIRED";

  const session = await tx.lockSessionByExternalId(sessionExternalId);
  if (!session) return "NOT_FOUND";
  if (!allowDeleting && session.status === "DELETING") {
    return "SESSION_DELETING";
  }

  const permissionsByUserId = new Map<string, AttendancePermission>();
  const sessionAccesses = new Map<
    string,
    Awaited<ReturnType<AttendanceTransaction["lockSessionAccess"]>>
  >();
  for (const id of ids) {
    if (session.ownerId !== id && usersById.get(id)?.role !== "SUPERADMIN") {
      sessionAccesses.set(id, await tx.lockSessionAccess(session.id, id));
    }
  }
  for (const id of ids) {
    const user = usersById.get(id);
    if (!user) continue;
    const authMethod =
      id === principal.userId ? principal.authMethod : "session";
    permissionsByUserId.set(
      id,
      derivePermission(
        user,
        session,
        sessionAccesses.get(id) ?? null,
        authMethod,
      ),
    );
  }

  return {
    actor,
    session,
    permission: permissionsByUserId.get(principal.userId) ?? "NONE",
    permissionsByUserId,
  };
}

function asContextError(
  context: AuthorizationContext | AttendanceServiceErrorCode,
): context is AttendanceServiceErrorCode {
  return typeof context === "string";
}

function hashOpaqueId(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function makeHistorySnapshot(
  attendance: Awaited<ReturnType<AttendanceTransaction["getOrCreateAttendance"]>>,
  session: AttendanceSessionRecord,
  historyKey: AttendanceHistoryKey,
) {
  return createAttendanceEventHistorySnapshot(
    { id: attendance.jidHash, sessionId: session.id },
    {
      attendanceId: attendance.id,
      sessionOwnerId: session.ownerId,
      remoteJid: attendance.remoteJid,
      key: historyKey.key,
      keyVersion: historyKey.keyVersion,
    },
  );
}

function isCompatibleHistorySnapshot(
  snapshot: AttendanceEventHistorySnapshot,
  attendance: AttendanceRecord,
  session: AttendanceSessionRecord,
): boolean {
  return (
    snapshot.attendanceIdSnapshot === attendance.id &&
    snapshot.sessionIdSnapshot === session.id &&
    snapshot.sessionOwnerIdSnapshot === session.ownerId &&
    snapshot.conversationHash instanceof Uint8Array &&
    snapshot.conversationHash.byteLength === 32
  );
}

function mapTransitionError(
  code: string,
): AttendanceServiceErrorCode {
  switch (code) {
    case "AUTHENTICATION_REQUIRED":
    case "FORBIDDEN":
    case "VERSION_CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
    case "INVALID_TRANSITION":
    case "ASSIGNED_TO_OTHER":
    case "TARGET_NOT_AUTHORIZED":
      return code;
    case "API_KEY_NOT_ALLOWED":
    case "ACTOR_CONTEXT_MISMATCH":
      return "FORBIDDEN";
    case "INVALID_COMMAND":
      return "INVALID_INPUT";
    default:
      return "FORBIDDEN";
  }
}

function opaqueEventKey(prefix: string, value: string): string {
  return `${prefix}-${hashOpaqueId(value)}`;
}

export class AttendanceService {
  private readonly repository: AttendanceRepository;
  private readonly historyKeyForSession: (
    sessionId: string,
  ) => AttendanceHistoryKey;

  constructor(options: AttendanceServiceOptions) {
    this.repository = options.repository;
    this.historyKeyForSession = options.historyKeyForSession;
  }

  private async historySnapshotFor(
    tx: AttendanceTransaction,
    attendance: AttendanceRecord,
    session: AttendanceSessionRecord,
  ): Promise<AttendanceEventHistorySnapshot> {
    const existing = await tx.findAttendanceHistorySnapshot(attendance.id);
    if (existing) {
      if (!isCompatibleHistorySnapshot(existing, attendance, session)) {
        throw new Error("ATTENDANCE_HISTORY_SNAPSHOT_MISMATCH");
      }
      return existing;
    }
    return makeHistorySnapshot(
      attendance,
      session,
      this.historyKeyForSession(session.id),
    );
  }

  async transition(
    input: AttendanceCommandInput,
    occurredAt: string,
    options: { assumeReplayOnly?: boolean; replayOnly?: boolean } = {},
  ): Promise<AttendanceServiceResult<AttendanceMutationResult>> {
    if (
      !input ||
      typeof input.sessionExternalId !== "string" ||
      typeof input.remoteJid !== "string" ||
      !Number.isFinite(Date.parse(occurredAt))
    ) {
      return failure("INVALID_INPUT");
    }
    if (input.principal?.authMethod !== "session") {
      return failure("FORBIDDEN");
    }

    return this.repository.transaction(async (tx) => {
      const targetIds =
        input.command?.type === "transfer"
          ? [input.command.targetUserId]
          : [];
      const context = await loadAuthorizationContext(
        tx,
        input.principal,
        input.sessionExternalId,
        targetIds,
      );
      if (asContextError(context)) return failure(context);
      if (
        context.permission === "NONE" ||
        context.permission === "READ_ONLY" ||
        context.permission === "REVOKED"
      ) {
        return failure("FORBIDDEN");
      }

      const jidHash = createAttendanceJidHash(input.remoteJid).toString("hex");
      const lookup = {
        sessionId: context.session.id,
        remoteJid: input.remoteJid,
        jidHash,
      };
      const record = options.assumeReplayOnly || options.replayOnly
        ? await findAttendanceWithoutCreation(tx, lookup)
        : await tx.getOrCreateAttendance(lookup);
      if (!record) return failure("FORBIDDEN");
      const current = toSnapshot(record);
      if (!current) return failure("INVALID_INPUT");
      if (
        options.assumeReplayOnly &&
        (input.command?.type !== "assume" ||
          context.permission !== "HANDLER" ||
          current.state !== "HUMAN_ACTIVE" ||
          current.assignedUserId !== context.actor.id)
      ) {
        return failure("FORBIDDEN");
      }

      const command = input.command;
      if (
        !command ||
        command.actorId !== context.actor.id ||
        command.conversation.id !== current.conversation.id ||
        command.conversation.sessionId !== context.session.id
      ) {
        return failure("INVALID_INPUT");
      }

      const receipt = await tx.findCommandReceipt(
        record.id,
        command.idempotencyKey,
      );
      if (options.replayOnly && !receipt) return failure("FORBIDDEN");
      if (options.assumeReplayOnly && !receipt) return failure("FORBIDDEN");
      const eventWithKey = await tx.findAttendanceEventByKey(
        record.id,
        command.idempotencyKey,
      );
      if (eventWithKey && !receipt) {
        throw new Error("ATTENDANCE_EVENT_WITHOUT_COMMAND_RECEIPT");
      }
      const transferTargetId =
        command.type === "transfer" ? command.targetUserId : null;
      const transferTargetPermission = transferTargetId
        ? context.permissionsByUserId.get(transferTargetId) ?? "NONE"
        : undefined;
      const result = transitionAttendance(
        current,
        command,
        {
          actorId: context.actor.id,
          authMethod: input.principal.authMethod,
          permission: context.permission,
        },
        {
          occurredAt,
          receipts: receipt ? [receipt] : [],
          transferTarget:
            transferTargetId && transferTargetPermission
              ? {
                  userId: transferTargetId,
                  permission: transferTargetPermission,
                }
              : undefined,
        },
      );
      if (!result.ok) return failure(mapTransitionError(result.error.code));
      if (result.duplicate) {
        const previousEvent = await tx.findAttendanceEventByKey(
          record.id,
          command.idempotencyKey,
        );
        if (!previousEvent) return failure("IDEMPOTENCY_CONFLICT");
        return success({
          attendance: result.attendance,
          event: previousEvent.event,
          duplicate: true,
        });
      }

      const saved = await tx.saveAttendance(
        record.id,
        record.version,
        result.attendance,
      );
      if (!saved) return failure("VERSION_CONFLICT");
      const historyEvent = snapshotAttendanceEvent(
        result.event,
        await this.historySnapshotFor(tx, record, context.session),
      );
      await tx.appendAttendanceEvent({
        attendanceId: record.id,
        event: historyEvent,
      });
      await tx.appendCommandReceipt(record.id, {
        idempotencyKey: result.event.idempotencyKey,
        commandSignature: result.event.commandSignature,
        result,
      });
      return success({
        attendance: result.attendance,
        event: historyEvent,
        duplicate: false,
      });
    });
  }

  async revokeSessionAccess(
    principal: AttendancePrincipal,
    sessionExternalId: string,
    targetUserId: string,
  ): Promise<AttendanceServiceResult<{ revoked: true }>> {
    if (principal?.authMethod !== "session") return failure("FORBIDDEN");
    return this.repository.transaction(async (tx) => {
      const context = await loadAuthorizationContext(
        tx,
        principal,
        sessionExternalId,
        [targetUserId],
      );
      if (asContextError(context)) return failure(context);
      if (!canAdministerHistory(context.permission)) return failure("FORBIDDEN");
      const access = await tx.lockSessionAccess(
        context.session.id,
        targetUserId,
      );
      if (!access) return failure("NOT_FOUND");
      const assigned = await tx.listAttendances(context.session.id);
      if (
        assigned.some(
          (attendance) =>
            attendance.assignedUserId === targetUserId &&
            attendance.state === "HUMAN_ACTIVE",
        )
      ) {
        return failure("ASSIGNED_USER_MUST_BE_TRANSFERRED");
      }
      await tx.deleteSessionAccess(context.session.id, targetUserId);
      return success({ revoked: true });
    });
  }

  async updateSessionAccessCanHandle(
    principal: AttendancePrincipal,
    sessionExternalId: string,
    targetUserId: string,
    canHandle: boolean,
  ): Promise<AttendanceServiceResult<{ canHandle: boolean }>> {
    if (principal?.authMethod !== "session") return failure("FORBIDDEN");
    if (typeof canHandle !== "boolean" || !targetUserId) return failure("INVALID_INPUT");
    return this.repository.transaction(async (tx) => {
      const context = await loadAuthorizationContext(
        tx,
        principal,
        sessionExternalId,
        [targetUserId],
      );
      if (asContextError(context)) return failure(context);
      if (!canAdministerHistory(context.permission)) return failure("FORBIDDEN");
      const access = await tx.lockSessionAccess(context.session.id, targetUserId);
      if (!access) return failure("NOT_FOUND");
      if (access.canHandle === canHandle) return success({ canHandle });
      if (!canHandle) {
        const assigned = await tx.listAttendances(context.session.id);
        if (assigned.some(attendance =>
          attendance.assignedUserId === targetUserId &&
          attendance.state === "HUMAN_ACTIVE"
        )) {
          return failure("ASSIGNED_USER_MUST_BE_TRANSFERRED");
        }
      }
      await tx.updateSessionAccessCanHandle(context.session.id, targetUserId, canHandle);
      return success({ canHandle });
    });
  }

  async deleteUser(
    principal: AttendancePrincipal,
    targetUserId: string,
  ): Promise<AttendanceServiceResult<{ deleted: true }>> {
    if (principal?.authMethod !== "session") {
      return failure("FORBIDDEN");
    }
    return this.repository.transaction(async (tx) => {
      const userIds = [...new Set([principal.userId, targetUserId])].sort();
      const users = await tx.lockUsers(userIds);
      const actor = users.find((user) => user.id === principal.userId);
      const target = users.find((user) => user.id === targetUserId);
      if (!actor || actor.role !== "SUPERADMIN") return failure("FORBIDDEN");
      if (!target) return failure("NOT_FOUND");
      if (
        (await tx.countOwnedSessions(targetUserId)) > 0 ||
        (await tx.countAssignedAttendances(targetUserId)) > 0
      ) {
        return failure("ASSIGNED_USER_MUST_BE_TRANSFERRED");
      }
      await tx.deleteUser(targetUserId);
      return success({ deleted: true });
    });
  }

  async beginSessionDeletion(
    principal: AttendancePrincipal,
    sessionExternalId: string,
  ): Promise<AttendanceServiceResult<{ deleting: true }>> {
    if (principal?.authMethod !== "session") return failure("FORBIDDEN");
    return this.repository.transaction(async (tx) => {
      const context = await loadAuthorizationContext(
        tx,
        principal,
        sessionExternalId,
        [],
        true,
      );
      if (asContextError(context)) return failure(context);
      if (!canAdministerHistory(context.permission)) return failure("FORBIDDEN");
      if (context.session.status !== "DELETING") {
        await tx.setSessionStatus(context.session.id, "DELETING");
      }
      return success({ deleting: true });
    });
  }

  async finalizeSessionDeletion(
    principal: AttendancePrincipal,
    sessionExternalId: string,
    occurredAt: string,
  ): Promise<AttendanceServiceResult<{ deleted: true }>> {
    if (
      principal?.authMethod !== "session" ||
      !Number.isFinite(Date.parse(occurredAt))
    ) {
      return failure("INVALID_INPUT");
    }
    return this.repository.transaction(async (tx) => {
      const context = await loadAuthorizationContext(
        tx,
        principal,
        sessionExternalId,
        [],
        true,
      );
      if (asContextError(context)) return failure(context);
      if (!canAdministerHistory(context.permission)) return failure("FORBIDDEN");
      if (context.session.status !== "DELETING") return failure("INVALID_INPUT");

      const records = await tx.listAttendances(context.session.id);
      for (const record of records) {
        const current = toSnapshot(record);
        if (!current) return failure("INVALID_INPUT");
        const idempotencyKey = opaqueEventKey(
          "session-deleted",
          `${context.session.id}:${record.id}`,
        );
        const previous = await tx.findAttendanceEventByKey(
          record.id,
          idempotencyKey,
        );
        if (previous) {
          if (previous.event.type !== "SESSION_DELETED") {
            return failure("IDEMPOTENCY_CONFLICT");
          }
          continue;
        }

        const event = createSessionDeletedAttendanceEvent({
          current,
          actor: { actorType: "USER", actorId: context.actor.id },
          idempotencyKey,
          occurredAt,
          historySnapshot: await this.historySnapshotFor(
            tx,
            record,
            context.session,
          ),
        });
        await tx.appendAttendanceEvent({
          attendanceId: record.id,
          event,
        });
      }
      await tx.deleteSession(context.session.id);
      return success({ deleted: true });
    });
  }

  async getHistoricalEvents(
    principal: AttendancePrincipal,
    sessionIdSnapshot: string,
  ): Promise<
    AttendanceServiceResult<{
      events: HistoricalAttendanceEvent[];
    }>
  > {
    return this.repository.transaction(async (tx) => {
      if (
        !principal ||
        principal.authMethod !== "session" ||
        typeof sessionIdSnapshot !== "string" ||
        sessionIdSnapshot.length === 0
      ) {
        return failure("AUTHENTICATION_REQUIRED");
      }
      const ownerId = await tx.findHistoryOwnerSnapshot(sessionIdSnapshot);
      if (!ownerId) return failure("NOT_FOUND");
      const users = await tx.lockUsers(
        [...new Set([principal.userId, ownerId])].sort(),
      );
      const actor = users.find((user) => user.id === principal.userId);
      if (
        !actor ||
        (actor.role !== "SUPERADMIN" && actor.id !== ownerId)
      ) {
        return failure("FORBIDDEN");
      }
      const events = await tx.listAttendanceEvents(sessionIdSnapshot);
      if (
        events.some(
          ({ event }) => event.sessionOwnerIdSnapshot !== ownerId,
        )
      ) {
        throw new Error("ATTENDANCE_HISTORY_OWNER_SNAPSHOT_MISMATCH");
      }
      return success({ events: events.map(({ event }) => event) });
    });
  }

  async getAttendance(
    principal: AttendancePrincipal,
    sessionExternalId: string,
    remoteJid: string,
  ): Promise<AttendanceServiceResult<AttendanceSnapshot>> {
    if (typeof remoteJid !== "string" || remoteJid.length === 0) {
      return failure("INVALID_INPUT");
    }
    return this.repository.transaction(async (tx) => {
      const context = await loadAuthorizationContext(
        tx,
        principal,
        sessionExternalId,
      );
      if (asContextError(context)) return failure(context);
      if (
        context.permission !== "SUPERADMIN" &&
        context.permission !== "SESSION_OWNER" &&
        context.permission !== "HANDLER"
      ) {
        return failure("FORBIDDEN");
      }
      const jidHash = createAttendanceJidHash(remoteJid).toString("hex");
      const record = await findAttendanceWithoutCreation(tx, {
        sessionId: context.session.id,
        remoteJid,
        jidHash,
      });
      if (!record) {
        if (context.permission === "HANDLER") return failure("FORBIDDEN");
        return success(emptyAttendanceSnapshot(context.session.id, jidHash));
      }
      const attendance = toSnapshot(record);
      if (!attendance) return failure("INVALID_INPUT");
      if (
        context.permission === "HANDLER" &&
        (attendance.state !== "HUMAN_ACTIVE" ||
          attendance.assignedUserId !== context.actor.id)
      ) {
        return failure("FORBIDDEN");
      }
      return success(attendance);
    });
  }

  async getAttendanceForAssume(
    principal: AttendancePrincipal,
    sessionExternalId: string,
    remoteJid: string,
  ): Promise<AttendanceServiceResult<AttendanceSnapshot>> {
    if (typeof remoteJid !== "string" || remoteJid.length === 0) {
      return failure("INVALID_INPUT");
    }
    return this.repository.transaction(async (tx) => {
      const context = await loadAuthorizationContext(
        tx,
        principal,
        sessionExternalId,
      );
      if (asContextError(context)) return failure(context);
      if (context.permission !== "HANDLER") return failure("FORBIDDEN");

      const jidHash = createAttendanceJidHash(remoteJid).toString("hex");
      const record = await findAttendanceWithoutCreation(tx, {
        sessionId: context.session.id,
        remoteJid,
        jidHash,
      });
      if (!record) {
        return success(emptyAttendanceSnapshot(context.session.id, jidHash));
      }

      const attendance = toSnapshot(record);
      if (!attendance) return failure("INVALID_INPUT");
      if (attendance.state !== "AUTOMATED") return failure("FORBIDDEN");
      return success(attendance);
    });
  }

  async getAssignedHandler(
    sessionExternalId: string,
    remoteJid: string,
  ): Promise<AttendanceServiceResult<string | null>> {
    if (
      typeof sessionExternalId !== "string" ||
      sessionExternalId.length === 0 ||
      typeof remoteJid !== "string" ||
      remoteJid.length === 0
    ) {
      return failure("INVALID_INPUT");
    }
    return this.repository.transaction(async (tx) => {
      const session = await tx.lockSessionByExternalId(sessionExternalId);
      if (!session) return failure("NOT_FOUND");
      if (session.status === "DELETING") return success(null);
      const jidHash = createAttendanceJidHash(remoteJid).toString("hex");
      const record = await findAttendanceWithoutCreation(tx, {
        sessionId: session.id,
        remoteJid,
        jidHash,
      });
      if (!record) return success(null);
      const attendance = toSnapshot(record);
      if (!attendance) return failure("INVALID_INPUT");
      return success(
        attendance.state === "HUMAN_ACTIVE"
          ? attendance.assignedUserId
          : null,
      );
    });
  }

  async listVisibleConversations(
    principal: AttendancePrincipal,
    sessionExternalId: string,
  ): Promise<AttendanceServiceResult<{ all: true } | { all: false; jids: string[] }>> {
    if (principal?.authMethod !== "session") return failure("FORBIDDEN");
    return this.repository.transaction(async (tx) => {
      const context = await loadAuthorizationContext(tx, principal, sessionExternalId);
      if (asContextError(context)) return failure(context);
      if (canAdministerHistory(context.permission)) return success({ all: true as const });
      if (context.permission !== "HANDLER") return failure("FORBIDDEN");
      const records = await tx.listAssignedAttendances(context.actor.id, context.session.id);
      return success({
        all: false as const,
        jids: records.filter(record =>
          record.sessionId === context.session.id &&
          record.state === "HUMAN_ACTIVE" &&
          record.assignedUserId === context.actor.id
        ).map(record => record.remoteJid),
      });
    });
  }

  async authorizeDashboardSend(
    principal: AttendancePrincipal,
    sessionExternalId: string,
    remoteJid: string,
  ): Promise<AttendanceServiceResult<{ allowed: boolean }>> {
    if (principal?.authMethod !== "session") return failure("FORBIDDEN");
    return this.repository.transaction(async (tx) => {
      const context = await loadAuthorizationContext(
        tx,
        principal,
        sessionExternalId,
      );
      if (asContextError(context)) return failure(context);
      if (
        context.permission === "SUPERADMIN" ||
        context.permission === "SESSION_OWNER"
      ) {
        return success({ allowed: true });
      }
      if (context.permission !== "HANDLER") return failure("FORBIDDEN");

      const jidHash = createAttendanceJidHash(remoteJid).toString("hex");
      const record = await findAttendanceWithoutCreation(tx, {
        sessionId: context.session.id,
        remoteJid,
        jidHash,
      });
      if (!record) return success({ allowed: false });
      const attendance = toSnapshot(record);
      if (!attendance) return failure("INVALID_INPUT");
      return success({
        allowed:
          attendance.state === "HUMAN_ACTIVE" &&
          attendance.assignedUserId === context.actor.id,
      });
    });
  }

  async recordExternalIntervention(
    input: AttendanceInterventionInput,
  ): Promise<AttendanceServiceResult<AttendanceMutationResult>> {
    if (!input) return failure("INVALID_INPUT");
    return this.recordSystemIntervention(
      input,
      input.source,
      input.sourceId,
    );
  }

  async pauseForApiKeySend(
    principal: AttendancePrincipal,
    sessionExternalId: string,
    remoteJid: string,
    requestId: string,
    occurredAt: string,
  ): Promise<AttendanceServiceResult<AttendanceMutationResult>> {
    if (
      principal?.authMethod !== "apiKey" ||
      typeof requestId !== "string" ||
      requestId.length === 0
    ) {
      return failure("AUTHENTICATION_REQUIRED");
    }
    return this.repository.transaction(async (tx) => {
      const context = await loadAuthorizationContext(
        tx,
        principal,
        sessionExternalId,
      );
      if (asContextError(context)) return failure(context);
      if (!canAdministerHistory(context.permission)) {
        return failure("FORBIDDEN");
      }
      return this.recordInterventionInTransaction(
        tx,
        context.session,
        remoteJid,
        "API_KEY_SEND",
        requestId,
        occurredAt,
      );
    });
  }

  private async recordSystemIntervention(
    input: AttendanceInterventionInput,
    source: AttendanceInterventionInput["source"],
    sourceId: string,
  ): Promise<AttendanceServiceResult<AttendanceMutationResult>> {
    if (
      !input ||
      typeof input.sessionExternalId !== "string" ||
      typeof input.remoteJid !== "string" ||
      typeof sourceId !== "string" ||
      sourceId.length === 0 ||
      !Number.isFinite(Date.parse(input.occurredAt))
    ) {
      return failure("INVALID_INPUT");
    }
    return this.repository.transaction(async (tx) => {
      const session = await tx.lockSessionByExternalId(
        input.sessionExternalId,
      );
      if (!session) return failure("NOT_FOUND");
      if (session.status === "DELETING") return failure("SESSION_DELETING");
      if (session.status !== "CONNECTED") return failure("SESSION_NOT_CONNECTED");
      return this.recordInterventionInTransaction(
        tx,
        session,
        input.remoteJid,
        source,
        sourceId,
        input.occurredAt,
      );
    });
  }

  private async recordInterventionInTransaction(
    tx: AttendanceTransaction,
    session: AttendanceSessionRecord,
    remoteJid: string,
    source: AttendanceInterventionSource,
    sourceId: string,
    occurredAt: string,
  ): Promise<AttendanceServiceResult<AttendanceMutationResult>> {
    if (
      typeof remoteJid !== "string" ||
      remoteJid.length === 0 ||
      !Number.isFinite(Date.parse(occurredAt))
    ) {
      return failure("INVALID_INPUT");
    }
    const record = await tx.getOrCreateAttendance({
      sessionId: session.id,
      remoteJid,
      jidHash: createAttendanceJidHash(remoteJid).toString("hex"),
    });
    const current = toSnapshot(record);
    if (!current) return failure("INVALID_INPUT");

    const idempotencyKey = opaqueEventKey(
      source.toLowerCase(),
      sourceId,
    );
    const commandSignature = JSON.stringify([
      source,
      record.id,
      record.sessionId,
      hashOpaqueId(sourceId),
    ]);
    const previous = await tx.findAttendanceEventByKey(
      record.id,
      idempotencyKey,
    );
    if (previous) {
      if (previous.event.commandSignature !== commandSignature) {
        return failure("IDEMPOTENCY_CONFLICT");
      }
      return success({
        attendance: current,
        event: previous.event,
        duplicate: true,
      });
    }

    const result = recordAttendanceIntervention({
      current,
      source,
      idempotencyKey,
      occurredAt,
    });
    if (!result.ok) return failure(mapTransitionError(result.error.code));
    const event: AttendanceEvent = {
      ...result.event,
      commandSignature,
    };
    if (result.attendance.version !== current.version) {
      const saved = await tx.saveAttendance(
        record.id,
        record.version,
        result.attendance,
      );
      if (!saved) return failure("VERSION_CONFLICT");
    }
    const historyEvent = snapshotAttendanceEvent(
      event,
      await this.historySnapshotFor(tx, record, session),
    );
    await tx.appendAttendanceEvent({
      attendanceId: record.id,
      event: historyEvent,
    });
    return success({
      attendance: result.attendance,
      event: historyEvent,
      duplicate: false,
    });
  }

  async claimAutomatedDispatch(input: {
    sessionExternalId: string;
    remoteJid: string;
    source: DispatchSource;
    dispatchId: string;
    expectedVersion: number;
    idempotencyKey: string;
    occurredAt: string;
    scheduleId?: string;
    nextOccurrenceId?: string;
    nextOccurrenceAt?: string;
  }): Promise<
    AttendanceServiceResult<{
      dispatch: AutomatedDispatchRecord;
      duplicate: boolean;
    }>
  > {
    if (
      !input ||
      typeof input.sessionExternalId !== "string" ||
      typeof input.remoteJid !== "string" ||
      typeof input.dispatchId !== "string" ||
      input.dispatchId.length === 0 ||
      !Number.isSafeInteger(input.expectedVersion) ||
      input.expectedVersion < 0 ||
      typeof input.idempotencyKey !== "string" ||
      input.idempotencyKey.length < 8 ||
      !Number.isFinite(Date.parse(input.occurredAt))
    ) {
      return failure("INVALID_INPUT");
    }

    return this.repository.transaction(async (tx) => {
      const session = await tx.lockSessionByExternalId(
        input.sessionExternalId,
      );
      if (!session) return failure("NOT_FOUND");
      if (session.status === "DELETING") return failure("SESSION_DELETING");
      if (session.status !== "CONNECTED") return failure("SESSION_NOT_CONNECTED");
      if (
        !["AI", "COMMAND", "AUTO_REPLY", "WELCOME", "SCHEDULED"].includes(
          input.source,
        )
      ) {
        return failure("INVALID_INPUT");
      }
      const record = await tx.getOrCreateAttendance({
        sessionId: session.id,
        remoteJid: input.remoteJid,
        jidHash: createAttendanceJidHash(input.remoteJid).toString("hex"),
      });
      const attendance = toSnapshot(record);
      if (!attendance) return failure("INVALID_INPUT");

      const signature = JSON.stringify([
        record.id,
        session.id,
        input.source,
        input.scheduleId ?? null,
        input.expectedVersion,
        input.idempotencyKey,
      ]);
      const existing = await tx.findDispatch(input.dispatchId);
      if (existing) {
        if (existing.commandSignature !== signature) {
          return failure("IDEMPOTENCY_CONFLICT");
        }
        return success({ dispatch: existing, duplicate: true });
      }

      const open = await tx.findOpenDispatch(record.id);
      if (open) {
        return failure(
          open.status === "UNKNOWN" || open.status === "REVIEW_REQUIRED"
            ? "DISPATCH_UNKNOWN_REVIEW"
            : "DISPATCH_IN_PROGRESS",
        );
      }

      const schedule =
        input.source === "SCHEDULED" && input.scheduleId
          ? await tx.getScheduledDispatch(input.scheduleId)
          : null;
      if (
        input.source === "SCHEDULED" &&
        (!schedule ||
          schedule.sessionId !== session.id ||
          schedule.attendanceId !== record.id ||
          schedule.jidHash !== record.jidHash ||
          !Number.isFinite(Date.parse(schedule.dueAt)) ||
          schedule.status !== "ELIGIBLE")
      ) {
        return failure("DISPATCH_UNKNOWN_REVIEW");
      }
      if (
        schedule &&
        Date.parse(schedule.dueAt) > Date.parse(input.occurredAt)
      ) {
        return failure("INVALID_INPUT");
      }

      const manualScheduledApproval =
        input.source === "SCHEDULED" && schedule?.manualSendApproved === true;
      let nextScheduleOccurrence: {
        occurrenceId: string;
        dueAt: string;
        nextOccurrenceAt: string;
      } | null = null;
      if (schedule?.kind === "RECURRING") {
        const dueAt = schedule.nextOccurrenceAt;
        const occurrenceId = input.nextOccurrenceId;
        const nextOccurrenceAt = input.nextOccurrenceAt;
        if (
          !dueAt ||
          !occurrenceId ||
          !nextOccurrenceAt ||
          !Number.isFinite(Date.parse(dueAt)) ||
          !Number.isFinite(Date.parse(nextOccurrenceAt)) ||
          Date.parse(dueAt) <= Date.parse(input.occurredAt) ||
          Date.parse(nextOccurrenceAt) <= Date.parse(dueAt)
        ) {
          return failure("INVALID_INPUT");
        }
        nextScheduleOccurrence = {
          occurrenceId,
          dueAt,
          nextOccurrenceAt,
        };
      }
      if (
        attendance.state !== "AUTOMATED" &&
        !manualScheduledApproval
      ) {
        return failure("FORBIDDEN");
      }
      if (attendance.version !== input.expectedVersion) {
        return failure("VERSION_CONFLICT");
      }
      const dispatch: AutomatedDispatchRecord = {
        dispatchId: input.dispatchId,
        attendanceId: record.id,
        sessionId: session.id,
        source: input.source,
        scheduleId: input.scheduleId ?? null,
        expectedVersion: attendance.version,
        idempotencyKey: input.idempotencyKey,
        commandSignature: signature,
        status: "CLAIMED",
        createdAt: input.occurredAt,
        updatedAt: input.occurredAt,
      };
      await tx.insertDispatch(dispatch);
      await tx.appendDispatchEvent({
        eventId: opaqueEventKey("dispatch-claimed", input.dispatchId),
        attendanceId: record.id,
        dispatchId: input.dispatchId,
        source: input.source,
        kind: "CLAIMED",
        attendanceVersion: attendance.version,
        idempotencyKey: dispatch.idempotencyKey,
        commandSignature: signature,
        occurredAt: input.occurredAt,
      });
      const claimEvent: AttendanceEvent = {
        type: "AI_DISPATCH_CLAIMED",
        conversation: attendance.conversation,
        actorType: "SYSTEM",
        actorId: null,
        previousState: attendance.state,
        state: attendance.state,
        previousAssigneeId: attendance.assignedUserId,
        assigneeId: attendance.assignedUserId,
        version: attendance.version,
        idempotencyKey: opaqueEventKey("dispatch-claim", input.dispatchId),
        commandSignature: signature,
        occurredAt: input.occurredAt,
      };
      await tx.appendAttendanceEvent({
        attendanceId: record.id,
        event: snapshotAttendanceEvent(
          claimEvent,
          await this.historySnapshotFor(tx, record, session),
        ),
      });
      if (schedule?.kind === "ONCE") {
        await tx.saveScheduledDispatch({
          ...schedule,
          status: "DISCARDED",
          manualSendApproved: false,
          updatedAt: input.occurredAt,
        });
      } else if (schedule?.kind === "RECURRING" && nextScheduleOccurrence) {
        await tx.saveScheduledDispatch({
          ...schedule,
          occurrenceId: nextScheduleOccurrence.occurrenceId,
          dueAt: nextScheduleOccurrence.dueAt,
          nextOccurrenceAt: nextScheduleOccurrence.nextOccurrenceAt,
          manualSendApproved: false,
          updatedAt: input.occurredAt,
          commandSignature: JSON.stringify([
            "ADVANCE_OCCURRENCE",
            schedule.occurrenceId,
            nextScheduleOccurrence.occurrenceId,
            nextScheduleOccurrence.nextOccurrenceAt,
          ]),
        });
      }
      return success({ dispatch, duplicate: false });
    });
  }

  async markDispatchInFlight(
    dispatchId: string,
    occurredAt: string,
  ): Promise<AttendanceServiceResult<{ status: "IN_FLIGHT" }>> {
    if (
      typeof dispatchId !== "string" ||
      dispatchId.length === 0 ||
      !Number.isFinite(Date.parse(occurredAt))
    ) {
      return failure("INVALID_INPUT");
    }
    return this.repository.transaction(async (tx) => {
      const dispatch = await tx.findDispatch(dispatchId);
      if (!dispatch) return failure("NOT_FOUND");
      if (dispatch.status === "IN_FLIGHT") {
        return success({ status: "IN_FLIGHT" });
      }
      if (dispatch.status !== "CLAIMED") {
        return failure("IDEMPOTENCY_CONFLICT");
      }
      const updated = { ...dispatch, status: "IN_FLIGHT" as const, updatedAt: occurredAt };
      await tx.updateDispatch(updated);
      await tx.appendDispatchEvent({
        eventId: opaqueEventKey("dispatch-in-flight", dispatchId),
        attendanceId: dispatch.attendanceId,
        dispatchId,
        source: dispatch.source,
        kind: "IN_FLIGHT",
        attendanceVersion: dispatch.expectedVersion,
        idempotencyKey: dispatch.idempotencyKey,
        commandSignature: dispatch.commandSignature,
        occurredAt,
      });
      return success({ status: "IN_FLIGHT" });
    });
  }

  async recordDispatchOutcome(
    dispatchId: string,
    outcome: "SENT" | "FAILED" | "UNKNOWN",
    occurredAt: string,
  ): Promise<
    AttendanceServiceResult<{
      status: "SENT" | "FAILED" | "UNKNOWN";
      reviewRequired: boolean;
      duplicate: boolean;
    }>
  > {
    if (
      typeof dispatchId !== "string" ||
      dispatchId.length === 0 ||
      !["SENT", "FAILED", "UNKNOWN"].includes(outcome) ||
      !Number.isFinite(Date.parse(occurredAt))
    ) {
      return failure("INVALID_INPUT");
    }
    return this.repository.transaction(async (tx) => {
      const dispatch = await tx.findDispatch(dispatchId);
      if (!dispatch) return failure("NOT_FOUND");
      if (
        dispatch.status === "SENT" ||
        dispatch.status === "FAILED" ||
        dispatch.status === "UNKNOWN" ||
        dispatch.status === "REVIEW_REQUIRED"
      ) {
        const sameOutcome = dispatch.status === outcome ||
          (dispatch.status === "REVIEW_REQUIRED" && outcome === "UNKNOWN");
        if (!sameOutcome) return failure("IDEMPOTENCY_CONFLICT");
        return success({
          status: outcome,
          reviewRequired: outcome === "UNKNOWN",
          duplicate: true,
        });
      }
      if (dispatch.status !== "CLAIMED" && dispatch.status !== "IN_FLIGHT") {
        return failure("IDEMPOTENCY_CONFLICT");
      }

      const signature = JSON.stringify([
        dispatch.commandSignature,
        outcome,
      ]);
      const status = outcome === "UNKNOWN" ? "REVIEW_REQUIRED" : outcome;
      await tx.updateDispatch({
        ...dispatch,
        status,
        updatedAt: occurredAt,
      });
      await tx.appendDispatchEvent({
        eventId: opaqueEventKey(`dispatch-${outcome.toLowerCase()}`, dispatchId),
        attendanceId: dispatch.attendanceId,
        dispatchId,
        source: dispatch.source,
        kind: outcome,
        attendanceVersion: dispatch.expectedVersion,
        idempotencyKey: opaqueEventKey("dispatch-outcome", dispatchId),
        commandSignature: signature,
        occurredAt,
      });

      if (outcome === "UNKNOWN") {
        const session = await tx.lockSessionByInternalId(dispatch.sessionId);
        const record = await tx.findAttendanceById(dispatch.attendanceId);
        if (session && record) {
          const current = toSnapshot(record);
          if (!current) return failure("INVALID_INPUT");
          const intervention = await this.recordInterventionInTransaction(
            tx,
            session,
            record.remoteJid,
            "DISPATCH_UNKNOWN",
            dispatchId,
            occurredAt,
          );
          if (!intervention.ok) return intervention;
        }
      }
      return success({
        status: outcome,
        reviewRequired: outcome === "UNKNOWN",
        duplicate: false,
      });
    });
  }

  async evaluateScheduledOccurrence(
    scheduleId: string,
    now: string,
  ): Promise<
    AttendanceServiceResult<{
      decision: ScheduledOccurrenceDecision;
      due: boolean;
    }>
  > {
    if (
      typeof scheduleId !== "string" ||
      scheduleId.length === 0 ||
      !Number.isFinite(Date.parse(now))
    ) {
      return failure("INVALID_INPUT");
    }
    return this.repository.transaction(async (tx) => {
      const schedule = await tx.getScheduledDispatch(scheduleId);
      if (!schedule) return failure("NOT_FOUND");
      const session = await tx.lockSessionByInternalId(schedule.sessionId);
      if (!session) return failure("NOT_FOUND");
      if (session.status === "DELETING") return failure("SESSION_DELETING");
      if (session.status !== "CONNECTED") return failure("SESSION_NOT_CONNECTED");
      const record = await tx.findAttendanceById(schedule.attendanceId);
      if (!record) return failure("NOT_FOUND");
      if (
        record.sessionId !== session.id ||
        record.jidHash !== schedule.jidHash ||
        !Number.isFinite(Date.parse(schedule.dueAt))
      ) {
        return failure("INVALID_INPUT");
      }
      const attendance = toSnapshot(record);
      if (!attendance) return failure("INVALID_INPUT");

      if (
        schedule.status === "DISCARDED" ||
        schedule.status === "UNKNOWN_REVIEW" ||
        schedule.status === "SKIP_BACKLOG"
      ) {
        return success({ decision: schedule.status, due: false });
      }
      const open = await tx.findOpenDispatch(record.id);
      if (open?.status === "UNKNOWN" || open?.status === "REVIEW_REQUIRED") {
        const updated = {
          ...schedule,
          status: "UNKNOWN_REVIEW" as const,
          manualSendApproved: false,
          updatedAt: now,
        };
        await tx.saveScheduledDispatch(updated);
        return success({ decision: "UNKNOWN_REVIEW", due: false });
      }
      if (attendance.state === "HUMAN_ACTIVE" && !schedule.manualSendApproved) {
        const decision =
          schedule.kind === "ONCE" ? "REQUIRES_RESUME" : "SUSPENDED_HUMAN";
        await tx.saveScheduledDispatch({
          ...schedule,
          status: decision,
          manualSendApproved: false,
          updatedAt: now,
        });
        return success({ decision, due: Date.parse(schedule.dueAt) <= Date.parse(now) });
      }
      if (
        schedule.status === "SUSPENDED_HUMAN" ||
        schedule.status === "REQUIRES_RESUME"
      ) {
        return success({
          decision: schedule.status,
          due: Date.parse(schedule.dueAt) <= Date.parse(now),
        });
      }
      if (
        schedule.kind === "RECURRING" &&
        Date.parse(schedule.dueAt) < Date.parse(now)
      ) {
        await tx.saveScheduledDispatch({
          ...schedule,
          status: "SKIP_BACKLOG",
          manualSendApproved: false,
          updatedAt: now,
        });
        return success({ decision: "SKIP_BACKLOG", due: false });
      }
      return success({
        decision: "ELIGIBLE",
        due: Date.parse(schedule.dueAt) <= Date.parse(now),
      });
    });
  }

  async resumeScheduledOccurrence(input: {
    principal: AttendancePrincipal;
    scheduleId: string;
    decision: "SEND_ONCE" | "DISCARD" | "FUTURE_ONLY";
    now: string;
  }): Promise<AttendanceServiceResult<{ decision: ScheduledOccurrenceDecision }>> {
    if (
      !input ||
      typeof input.scheduleId !== "string" ||
      !["SEND_ONCE", "DISCARD", "FUTURE_ONLY"].includes(input.decision) ||
      !Number.isFinite(Date.parse(input.now))
    ) {
      return failure("INVALID_INPUT");
    }
    if (input.principal?.authMethod !== "session") {
      return failure("FORBIDDEN");
    }
    return this.repository.transaction(async (tx) => {
      const schedule = await tx.getScheduledDispatch(input.scheduleId);
      if (!schedule) return failure("NOT_FOUND");
      const session = await tx.lockSessionByInternalId(schedule.sessionId);
      if (!session) return failure("NOT_FOUND");
      const context = await loadAuthorizationContext(
        tx,
        input.principal,
        session.externalId,
      );
      if (asContextError(context)) return failure(context);
      if (!canAdministerHistory(context.permission)) return failure("FORBIDDEN");
      const record = await tx.findAttendanceById(schedule.attendanceId);
      if (!record) return failure("NOT_FOUND");
      if (
        record.sessionId !== session.id ||
        record.jidHash !== schedule.jidHash ||
        !Number.isFinite(Date.parse(schedule.dueAt))
      ) {
        return failure("INVALID_INPUT");
      }
      const attendance = toSnapshot(record);
      if (!attendance) return failure("INVALID_INPUT");
      if (schedule.status === "UNKNOWN_REVIEW") {
        return failure("DISPATCH_UNKNOWN_REVIEW");
      }

      if (schedule.kind === "ONCE") {
        if (input.decision === "FUTURE_ONLY") return failure("INVALID_INPUT");
        if (
          input.decision === "SEND_ONCE" &&
          schedule.status !== "REQUIRES_RESUME"
        ) {
          return failure("INVALID_INPUT");
        }
        const updated: ScheduledDispatchRecord = {
          ...schedule,
          status: input.decision === "DISCARD" ? "DISCARDED" : "ELIGIBLE",
          manualSendApproved: input.decision === "SEND_ONCE",
          commandSignature: JSON.stringify([
            "RESUME_ONCE",
            input.decision,
            context.actor.id,
            schedule.occurrenceId,
          ]),
          updatedAt: input.now,
        };
        await tx.saveScheduledDispatch(updated);
        return success({
          decision: input.decision === "DISCARD" ? "DISCARDED" : "ELIGIBLE",
        });
      }

      if (input.decision !== "FUTURE_ONLY") return failure("INVALID_INPUT");
      if (
        schedule.status !== "SUSPENDED_HUMAN" &&
        schedule.status !== "SKIP_BACKLOG"
      ) {
        return failure("INVALID_INPUT");
      }
      if (attendance.state !== "AUTOMATED") {
        return success({ decision: "SUSPENDED_HUMAN" });
      }
      if (
        !schedule.nextOccurrenceAt ||
        Date.parse(schedule.nextOccurrenceAt) <= Date.parse(input.now)
      ) {
        return failure("INVALID_INPUT");
      }
      const updated: ScheduledDispatchRecord = {
        ...schedule,
        status: "ELIGIBLE",
        manualSendApproved: false,
        occurrenceId: opaqueEventKey(
          "recurrence",
          `${schedule.scheduleId}:${schedule.nextOccurrenceAt}`,
        ),
        dueAt: schedule.nextOccurrenceAt,
        commandSignature: JSON.stringify([
          "RESUME_FUTURE_ONLY",
          context.actor.id,
          schedule.nextOccurrenceAt,
        ]),
        updatedAt: input.now,
      };
      await tx.saveScheduledDispatch(updated);
      return success({ decision: "SKIP_BACKLOG" });
    });
  }
}
