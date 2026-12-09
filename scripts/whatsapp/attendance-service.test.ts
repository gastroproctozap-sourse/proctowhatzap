import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createAttendanceJidHash } from "../../src/modules/whatsapp/ai/attendance-domain";
import { AttendanceService } from "../../src/modules/whatsapp/ai/attendance-service";
import { authorizeAttendanceSend } from "../../src/modules/whatsapp/ai/attendance-send-guard";
import { attendanceDto } from "../../src/modules/whatsapp/ai/attendance-dto";
import { changeAttendanceForPrincipal } from "../../src/modules/whatsapp/ai/attendance-command-handler";
import { clearAttendancePause } from "../../src/modules/whatsapp/ai/attendance-journal";
import { attendanceBlocksAutomation } from "../../src/modules/whatsapp/ai/attendance-read-gate";
import { sendManuallyOnce } from "../../src/modules/whatsapp/ai/manual-send";
import { coordinateResponse, type ResponseDependencies } from "../../src/modules/whatsapp/ai/coordinator";
import { ResponseJournal } from "../../src/modules/whatsapp/ai/journal";
import { bindSessionStore } from "../../src/modules/whatsapp/store";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { generateClinicReply } from "../../src/lib/llm/service";
import type { SavedConversation, SavedMessage } from "../../src/lib/supabase/conversations";
import type { WASocket, WAMessage } from "@whiskeysockets/baileys";
import type { ReplyRule } from "../../src/modules/whatsapp/ai/reply-policy";
import type {
  AttendanceRecord,
  AttendanceRepository,
  AttendanceSessionRecord,
  AttendanceTransaction,
  AttendanceUserRecord,
  AutomatedDispatchEvent,
  AutomatedDispatchRecord,
  NewAttendanceEvent,
  ScheduledDispatchRecord,
  StoredAttendanceEvent,
} from "../../src/modules/whatsapp/ai/attendance-repository";
import type {
  AttendanceCommandReceipt,
  AttendanceEventHistorySnapshot,
  AttendanceSnapshot,
} from "../../src/modules/whatsapp/ai/attendance-domain";

type FakeState = {
  users: Map<string, AttendanceUserRecord>;
  sessions: Map<string, AttendanceSessionRecord>;
  accesses: Map<string, { sessionId: string; userId: string; canHandle: boolean }>;
  attendances: Map<string, AttendanceRecord>;
  attendanceKeys: Map<string, string>;
  events: StoredAttendanceEvent[];
  receipts: Map<string, AttendanceCommandReceipt>;
  dispatches: Map<string, AutomatedDispatchRecord>;
  dispatchEvents: AutomatedDispatchEvent[];
  schedules: Map<string, ScheduledDispatchRecord>;
  nextAttendanceId: number;
};

const remoteJid = "12025550123@s.whatsapp.net";
const inheritedTestMode = process.env.WA_AKG_TEST_MODE;
test.before(() => { delete process.env.WA_AKG_TEST_MODE; });
test.after(() => {
  if (inheritedTestMode === undefined) delete process.env.WA_AKG_TEST_MODE;
  else process.env.WA_AKG_TEST_MODE = inheritedTestMode;
});

test("access route delegates revocation using the external session identifier", async () => {
  const source = await readFile(new URL("../../src/app/api/sessions/[sessionId]/access/route.ts", import.meta.url), "utf8");
  const deletion = source.slice(source.indexOf("export async function DELETE"));
  assert.match(deletion, /attendanceService\.revokeSessionAccess\(/);
  assert.match(deletion, /authMethod:\s*user\.authMethod/);
  assert.match(deletion, /dbSession\.sessionId/);
  assert.match(deletion, /ASSIGNED_USER_MUST_BE_TRANSFERRED/);
  assert.doesNotMatch(deletion, /prisma\.sessionAccess\.delete/);
  assert.match(source, /canHandle:\s*z\.boolean\(\)\.default\(false\)/);
  assert.match(source, /userId:\s*targetUser\.id,\s*canHandle/);
  const update = source.slice(source.indexOf("export async function PATCH"), source.indexOf("export async function DELETE"));
  assert.match(update, /attendanceService\.updateSessionAccessCanHandle\(/);
  assert.match(update, /revokeUserAttendanceRooms\(/);
});

test("dashboard transfer options use only current eligible handler access", async () => {
  const actions = await readFile(new URL("../../src/app/dashboard/chat/actions.ts", import.meta.url), "utf8");
  const finalizer = await readFile(new URL("../../src/modules/whatsapp/ai/attendance-command-finalizer.ts", import.meta.url), "utf8");
  const controls = await readFile(new URL("../../src/components/chat/attendance-controls.tsx", import.meta.url), "utf8");
  assert.match(actions, /finalizeAttendanceCommand/);
  assert.match(finalizer, /clearAttendancePause\(dependencies\.journal/);
  assert.match(actions, /getAttendanceTransferCandidates/);
  assert.match(actions, /where:\s*\{\s*sessionId:\s*session\.id,\s*canHandle:\s*true,\s*user:\s*\{\s*role:\s*"STAFF"\s*\}\s*\}/);
  assert.match(actions, /access\.userId !== attendance\.value\.assignedUserId/);
  assert.match(controls, /getAttendanceTransferCandidates\(sessionId,\s*jid\)/);
  assert.match(controls, /<select/);
  assert.doesNotMatch(controls, /Target user ID/);
});

test("dashboard enforces attendance reads and limits shared socket rooms", async () => {
  const actions = await readFile(new URL("../../src/app/dashboard/chat/actions.ts", import.meta.url), "utf8");
  const referralQueue = await readFile(new URL("../../src/modules/whatsapp/ai/human-referral-queue.ts", import.meta.url), "utf8");
  const finalizer = await readFile(new URL("../../src/modules/whatsapp/ai/attendance-command-finalizer.ts", import.meta.url), "utf8");
  const chats = await readFile(new URL("../../src/modules/whatsapp/chat.service.ts", import.meta.url), "utf8");
  const socket = await readFile(new URL("../../src/server/socket.ts", import.meta.url), "utf8");
  const media = await readFile(new URL("../../src/app/api/media/[filename]/route.ts", import.meta.url), "utf8");
  const mediaDownload = await readFile(new URL("../../src/app/api/messages/[sessionId]/download/[messageId]/media/route.ts", import.meta.url), "utf8");
  const labels = await readFile(new URL("../../src/app/api/labels/[sessionId]/chats/route.ts", import.meta.url), "utf8");
  const chatApi = await readFile(new URL("../../src/app/api/chat/[sessionId]/[jid]/route.ts", import.meta.url), "utf8");
  assert.match(actions, /listVisibleConversations/);
  assert.match(actions, /listActiveHumanReferrals/);
  assert.match(referralQueue, /decision !== "human_request"/);
  assert.match(finalizer, /journal\.removeHumanReferral/);
  assert.match(actions, /attendanceService\.getAttendance/);
  assert.match(actions, /attendanceDto\(result\.value/);
  assert.ok(chats.indexOf("m1.remoteJid IN") < chats.indexOf("LIMIT ?"));
  assert.match(socket, /dependencies\.isSessionOwner\(currentUser, input\.sessionId\)/);
  assert.match(socket, /const currentUser = await getCurrentUser\(\)/);
  assert.match(socket, /join-conversation/);
  assert.match(socket, /attendanceConversationRoom\(input\.sessionId, input\.remoteJid, currentUser\.id\)/);
  assert.match(media, /attendanceService\.getAttendance/);
  assert.match(mediaDownload, /attendanceService\.getAttendance/);
  assert.match(labels, /listVisibleConversations/);
  assert.match(labels, /visibleJids/);
  assert.match(chatApi, /attendanceService\.getAttendance/);
});

test("active cron scheduler gates and defers attendance-blocked sends", async () => {
  const source = await readFile(new URL("../../src/lib/cron.ts", import.meta.url), "utf8");
  const gateIndex = source.indexOf("const attendanceBlocked");
  const sendIndex = source.indexOf("instance.socket.sendMessage(");
  assert.ok(gateIndex >= 0 && gateIndex < sendIndex);
  assert.match(source, /requireAttendanceHistoryProvider\(\)/);
  assert.match(source, /attendanceBlocksAutomation\(\s*attendanceService/);
  assert.match(source, /attendanceBlocked[\s\S]*?finish\([\s\S]*?"PENDING"/);
});

test("broadcast and forward prevalidate full scope and recheck before transport", async () => {
  const broadcast = await readFile(new URL("../../src/app/api/messages/[sessionId]/broadcast/route.ts", import.meta.url), "utf8");
  const forward = await readFile(new URL("../../src/app/api/messages/[sessionId]/forward/route.ts", import.meta.url), "utf8");
  assert.ok(broadcast.indexOf("beforeSend:") < broadcast.indexOf("prisma.broadcastLog.create"));
  assert.match(broadcast, /recipients,\s*request\.headers\.get\("Idempotency-Key"\)/);
  assert.match(broadcast, /status:\s*"cancelled"/);
  assert.match(forward, /attendanceService\.getAttendance\([\s\S]*?sessionId,\s*fromJid/);
  const destinationLoop = forward.slice(forward.indexOf("for (const toJid"));
  assert.ok(destinationLoop.indexOf("guardAttendanceSend(") < destinationLoop.indexOf("instance.socket!.sendMessage("));
  assert.match(forward, /toJids,\s*request\.headers\.get\("Idempotency-Key"\)/);
});
const session: AttendanceSessionRecord = {
  id: "internal-session-1",
  externalId: "session-external-1",
  ownerId: "owner-1",
  status: "CONNECTED",
};
const users: AttendanceUserRecord[] = [
  { id: "owner-1", role: "OWNER" },
  { id: "admin-1", role: "SUPERADMIN" },
  { id: "handler-1", role: "STAFF" },
  { id: "handler-2", role: "STAFF" },
  { id: "reader-1", role: "STAFF" },
];

function emptyState(): FakeState {
  return {
    users: new Map(users.map((user) => [user.id, user])),
    sessions: new Map([[session.id, { ...session }]]),
    accesses: new Map([
      [
        `${session.id}:handler-1`,
        { sessionId: session.id, userId: "handler-1", canHandle: true },
      ],
      [
        `${session.id}:handler-2`,
        { sessionId: session.id, userId: "handler-2", canHandle: true },
      ],
      [
        `${session.id}:reader-1`,
        { sessionId: session.id, userId: "reader-1", canHandle: false },
      ],
    ]),
    attendances: new Map(),
    attendanceKeys: new Map(),
    events: [],
    receipts: new Map(),
    dispatches: new Map(),
    dispatchEvents: [],
    schedules: new Map(),
    nextAttendanceId: 1,
  };
}

function cloneState(state: FakeState): FakeState {
  return structuredClone(state) as FakeState;
}

function mapKey(attendanceId: string, key: string): string {
  return `${attendanceId}:${key}`;
}

class FakeTransaction implements AttendanceTransaction {
  constructor(
    private readonly state: FakeState,
    private readonly failAttendanceEventAppend: boolean,
    private readonly assignedSessionQueries: string[],
  ) {}

  async lockUsers(userIds: readonly string[]): Promise<AttendanceUserRecord[]> {
    return userIds
      .map((id) => this.state.users.get(id))
      .filter((user): user is AttendanceUserRecord => Boolean(user))
      .map((user) => ({ ...user }));
  }

  async lockSessionByExternalId(
    externalId: string,
  ): Promise<AttendanceSessionRecord | null> {
    const found = [...this.state.sessions.values()].find(
      (item) => item.externalId === externalId,
    );
    return found ? { ...found } : null;
  }

  async lockSessionByInternalId(
    internalId: string,
  ): Promise<AttendanceSessionRecord | null> {
    const found = this.state.sessions.get(internalId);
    return found ? { ...found } : null;
  }

  async lockSessionAccess(sessionId: string, userId: string) {
    const found = this.state.accesses.get(`${sessionId}:${userId}`);
    return found ? { ...found } : null;
  }

  async updateSessionAccessCanHandle(sessionId: string, userId: string, canHandle: boolean): Promise<void> {
    const access = this.state.accesses.get(`${sessionId}:${userId}`);
    if (!access) throw new Error("FAKE_ACCESS_NOT_FOUND");
    access.canHandle = canHandle;
  }

  async deleteSessionAccess(sessionId: string, userId: string): Promise<void> {
    this.state.accesses.delete(`${sessionId}:${userId}`);
  }

  async getOrCreateAttendance(input: {
    sessionId: string;
    remoteJid: string;
    jidHash: string;
  }): Promise<AttendanceRecord> {
    const key = `${input.sessionId}:${input.jidHash}`;
    const existingId = this.state.attendanceKeys.get(key);
    if (existingId) {
      const existing = this.state.attendances.get(existingId);
      if (!existing) throw new Error("FAKE_ATTENDANCE_INDEX_CORRUPT");
      if (existing.remoteJid !== input.remoteJid) {
        throw new Error("FAKE_JID_HASH_COLLISION");
      }
      return { ...existing };
    }
    const record: AttendanceRecord = {
      id: `attendance-${this.state.nextAttendanceId++}`,
      sessionId: input.sessionId,
      remoteJid: input.remoteJid,
      jidHash: input.jidHash,
      state: "AUTOMATED",
      assignedUserId: null,
      version: BigInt(0),
    };
    this.state.attendanceKeys.set(key, record.id);
    this.state.attendances.set(record.id, record);
    return { ...record };
  }

  async findAttendanceById(id: string): Promise<AttendanceRecord | null> {
    const found = this.state.attendances.get(id);
    return found ? { ...found } : null;
  }

  async listAttendances(sessionId: string): Promise<AttendanceRecord[]> {
    return [...this.state.attendances.values()]
      .filter((attendance) => attendance.sessionId === sessionId)
      .map((attendance) => ({ ...attendance }));
  }

  async listAssignedAttendances(userId: string, sessionId?: string): Promise<AttendanceRecord[]> {
    this.assignedSessionQueries.push(sessionId || "");
    return [...this.state.attendances.values()]
      .filter((attendance) =>
        attendance.assignedUserId === userId &&
        (!sessionId || attendance.sessionId === sessionId)
      )
      .map((attendance) => ({ ...attendance }));
  }

  async findCommandReceipt(
    attendanceId: string,
    idempotencyKey: string,
  ): Promise<AttendanceCommandReceipt | null> {
    return (
      this.state.receipts.get(mapKey(attendanceId, idempotencyKey)) ?? null
    );
  }

  async findAttendanceEventByKey(
    attendanceId: string,
    idempotencyKey: string,
  ): Promise<StoredAttendanceEvent | null> {
    return (
      this.state.events.find(
        ({ attendanceId: id, event }) =>
          id === attendanceId && event.idempotencyKey === idempotencyKey,
      ) ?? null
    );
  }

  async findAttendanceHistorySnapshot(
    attendanceId: string,
  ): Promise<AttendanceEventHistorySnapshot | null> {
    const snapshot = this.state.events.find(
      (item) => item.attendanceId === attendanceId,
    )?.event;
    if (!snapshot) return null;
    return {
      attendanceIdSnapshot: snapshot.attendanceIdSnapshot,
      sessionIdSnapshot: snapshot.sessionIdSnapshot,
      sessionOwnerIdSnapshot: snapshot.sessionOwnerIdSnapshot,
      conversationHash: Buffer.from(snapshot.conversationHash),
      conversationHashKeyVersion: snapshot.conversationHashKeyVersion,
    };
  }

  async saveAttendance(
    attendanceId: string,
    expectedVersion: bigint,
    next: AttendanceSnapshot,
  ): Promise<boolean> {
    const current = this.state.attendances.get(attendanceId);
    if (!current || current.version !== expectedVersion) return false;
    this.state.attendances.set(attendanceId, {
      ...current,
      state: next.state,
      assignedUserId: next.assignedUserId,
      version: BigInt(next.version),
    });
    return true;
  }

  async appendAttendanceEvent(event: NewAttendanceEvent): Promise<void> {
    if (this.failAttendanceEventAppend) {
      throw new Error("FAKE_ATTENDANCE_EVENT_WRITE_FAILED");
    }
    if (
      await this.findAttendanceEventByKey(
        event.attendanceId,
        event.event.idempotencyKey,
      )
    ) {
      throw new Error("FAKE_DUPLICATE_ATTENDANCE_EVENT");
    }
    this.state.events.push(structuredClone(event));
  }

  async appendCommandReceipt(
    attendanceId: string,
    receipt: AttendanceCommandReceipt,
  ): Promise<void> {
    const key = mapKey(attendanceId, receipt.idempotencyKey);
    if (this.state.receipts.has(key)) {
      throw new Error("FAKE_DUPLICATE_COMMAND_RECEIPT");
    }
    this.state.receipts.set(key, structuredClone(receipt));
  }

  async listAttendanceEvents(
    sessionIdSnapshot: string,
  ): Promise<StoredAttendanceEvent[]> {
    return structuredClone(
      this.state.events.filter(
        ({ event }) => event.sessionIdSnapshot === sessionIdSnapshot,
      ),
    );
  }

  async findHistoryOwnerSnapshot(
    sessionIdSnapshot: string,
  ): Promise<string | null> {
    return (
      this.state.events.find(
        ({ event }) => event.sessionIdSnapshot === sessionIdSnapshot,
      )?.event.sessionOwnerIdSnapshot ?? null
    );
  }

  async setSessionStatus(sessionId: string, status: string): Promise<void> {
    const current = this.state.sessions.get(sessionId);
    if (!current) throw new Error("FAKE_SESSION_NOT_FOUND");
    this.state.sessions.set(sessionId, { ...current, status });
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.state.sessions.delete(sessionId);
    for (const [key, access] of this.state.accesses) {
      if (access.sessionId === sessionId) this.state.accesses.delete(key);
    }
    for (const [id, attendance] of this.state.attendances) {
      if (attendance.sessionId !== sessionId) continue;
      this.state.attendances.delete(id);
      this.state.attendanceKeys.delete(`${sessionId}:${attendance.jidHash}`);
    }
    for (const [id, schedule] of this.state.schedules) {
      if (schedule.sessionId === sessionId) this.state.schedules.delete(id);
    }
  }

  async countOwnedSessions(userId: string): Promise<number> {
    return [...this.state.sessions.values()].filter(
      (item) => item.ownerId === userId,
    ).length;
  }

  async countAssignedAttendances(userId: string): Promise<number> {
    return [...this.state.attendances.values()].filter(
      (item) => item.assignedUserId === userId,
    ).length;
  }

  async deleteUser(userId: string): Promise<void> {
    this.state.users.delete(userId);
    for (const [key, access] of this.state.accesses) {
      if (access.userId === userId) this.state.accesses.delete(key);
    }
  }

  async findDispatch(dispatchId: string): Promise<AutomatedDispatchRecord | null> {
    const found = this.state.dispatches.get(dispatchId);
    return found ? { ...found } : null;
  }

  async findOpenDispatch(
    attendanceId: string,
  ): Promise<AutomatedDispatchRecord | null> {
    const found = [...this.state.dispatches.values()].find(
      (item) =>
        item.attendanceId === attendanceId &&
        ["CLAIMED", "IN_FLIGHT", "UNKNOWN", "REVIEW_REQUIRED"].includes(
          item.status,
        ),
    );
    return found ? { ...found } : null;
  }

  async insertDispatch(dispatch: AutomatedDispatchRecord): Promise<void> {
    if (this.state.dispatches.has(dispatch.dispatchId)) {
      throw new Error("FAKE_DUPLICATE_DISPATCH");
    }
    this.state.dispatches.set(dispatch.dispatchId, { ...dispatch });
  }

  async updateDispatch(dispatch: AutomatedDispatchRecord): Promise<void> {
    if (!this.state.dispatches.has(dispatch.dispatchId)) {
      throw new Error("FAKE_DISPATCH_NOT_FOUND");
    }
    this.state.dispatches.set(dispatch.dispatchId, { ...dispatch });
  }

  async appendDispatchEvent(event: AutomatedDispatchEvent): Promise<void> {
    if (this.state.dispatchEvents.some((item) => item.eventId === event.eventId)) {
      throw new Error("FAKE_DUPLICATE_DISPATCH_EVENT");
    }
    this.state.dispatchEvents.push({ ...event });
  }

  async getScheduledDispatch(
    scheduleId: string,
  ): Promise<ScheduledDispatchRecord | null> {
    const found = this.state.schedules.get(scheduleId);
    return found ? { ...found } : null;
  }

  async saveScheduledDispatch(
    dispatch: ScheduledDispatchRecord,
  ): Promise<void> {
    this.state.schedules.set(dispatch.scheduleId, { ...dispatch });
  }
}

class FakeAttendanceRepository implements AttendanceRepository {
  private state = emptyState();
  private tail: Promise<void> = Promise.resolve();
  private failNextEventAppend = false;
  readonly assignedSessionQueries: string[] = [];

  async transaction<T>(
    work: (transaction: AttendanceTransaction) => Promise<T>,
  ): Promise<T> {
    const run = this.tail.then(async () => {
      const draft = cloneState(this.state);
      const failAppend = this.failNextEventAppend;
      this.failNextEventAppend = false;
      const result = await work(new FakeTransaction(draft, failAppend, this.assignedSessionQueries));
      this.state = draft;
      return result;
    });
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  seedAttendance(
    state: "AUTOMATED" | "HUMAN_ACTIVE",
    assignedUserId: string | null = null,
    version = 0,
  ): void {
    this.seedAttendanceForSession(
      session,
      remoteJid,
      state,
      assignedUserId,
      version,
    );
  }

  seedAttendanceForSession(
    targetSession: AttendanceSessionRecord,
    targetRemoteJid: string,
    state: "AUTOMATED" | "HUMAN_ACTIVE",
    assignedUserId: string | null = null,
    version = 0,
  ): void {
    const jidHash = createAttendanceJidHash(targetRemoteJid).toString("hex");
    const record: AttendanceRecord = {
      id: `attendance-${this.state.nextAttendanceId++}`,
      sessionId: targetSession.id,
      remoteJid: targetRemoteJid,
      jidHash,
      state,
      assignedUserId,
      version: BigInt(version),
    };
    this.state.attendances.set(record.id, record);
    this.state.attendanceKeys.set(`${targetSession.id}:${jidHash}`, record.id);
  }

  addSchedule(schedule: ScheduledDispatchRecord): void {
    this.state.schedules.set(schedule.scheduleId, { ...schedule });
  }

  get snapshot(): FakeState {
    return cloneState(this.state);
  }

  addSession(targetSession: AttendanceSessionRecord): void {
    this.state.sessions.set(targetSession.id, { ...targetSession });
  }

  addAccess(
    userId: string,
    canHandle: boolean,
    sessionId = session.id,
  ): void {
    this.state.accesses.set(`${sessionId}:${userId}`, {
      sessionId,
      userId,
      canHandle,
    });
  }

  failNextAttendanceEventAppend(): void {
    this.failNextEventAppend = true;
  }
}

const ownerPrincipal = { userId: "owner-1", authMethod: "session" as const };
const adminPrincipal = { userId: "admin-1", authMethod: "session" as const };
const handlerPrincipal = { userId: "handler-1", authMethod: "session" as const };
const readerPrincipal = { userId: "reader-1", authMethod: "session" as const };
const apiKeyOwner = { userId: "owner-1", authMethod: "apiKey" as const };
const timestamp = "2026-11-12T12:00:00.000Z";
const key = new Uint8Array(32).fill(9);

function createHarness(repository = new FakeAttendanceRepository()) {
  const service = new AttendanceService({
    repository,
    historyKeyForSession: () => ({ key, keyVersion: 1 }),
  });
  return { repository, service };
}

function defaultSchedule(
  kind: "ONCE" | "RECURRING" = "ONCE",
): ScheduledDispatchRecord {
  return {
    scheduleId: `schedule-${kind.toLowerCase()}`,
    attendanceId: "attendance-1",
    sessionId: session.id,
    jidHash: createAttendanceJidHash(remoteJid).toString("hex"),
    kind,
    status: "ELIGIBLE",
    occurrenceId: "occurrence-1",
    dueAt: timestamp,
    nextOccurrenceAt:
      kind === "RECURRING" ? "2026-11-13T12:00:00.000Z" : null,
    manualSendApproved: false,
    commandSignature: "initial",
    updatedAt: timestamp,
  };
}

test("simulated attendance service contracts", async (t) => {
  await t.test("canHandle can be changed only after active assignments are transferred", async () => {
    const repository = new FakeAttendanceRepository();
    repository.seedAttendance("HUMAN_ACTIVE", handlerPrincipal.userId, 1);
    const { service } = createHarness(repository);
    assert.deepEqual(
      await service.updateSessionAccessCanHandle(ownerPrincipal, session.externalId, handlerPrincipal.userId, false),
      { ok: false, error: "ASSIGNED_USER_MUST_BE_TRANSFERRED" },
    );
    const noAssignment = createHarness();
    assert.deepEqual(
      await noAssignment.service.updateSessionAccessCanHandle(ownerPrincipal, session.externalId, "handler-1", false),
      { ok: true, value: { canHandle: false } },
    );
    assert.deepEqual(
      await noAssignment.service.getAttendanceForAssume(handlerPrincipal, session.externalId, remoteJid),
      { ok: false, error: "FORBIDDEN" },
    );
  });

  await t.test("client DTO does not expose the internal session or conversation identifier", async () => {
    const { service } = createHarness();
    const result = await service.getAttendance(ownerPrincipal, session.externalId, remoteJid);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(attendanceDto(result.value), { state: "AUTOMATED", assignedUserId: null, version: 0 });
      assert.equal(JSON.stringify(attendanceDto(result.value)).includes(session.id), false);
    }
  });
  await t.test("visible lists contain only assigned active conversations in the requested session", async () => {
    const repository = new FakeAttendanceRepository();
    repository.seedAttendance("HUMAN_ACTIVE", handlerPrincipal.userId, 1);
    const other = { ...session, id: "another-internal", externalId: "another-external" };
    repository.addSession(other);
    repository.seedAttendanceForSession(other, "another@s.whatsapp.net", "HUMAN_ACTIVE", handlerPrincipal.userId, 1);
    const { service } = createHarness(repository);
    assert.deepEqual(await service.listVisibleConversations(ownerPrincipal, session.externalId), { ok: true, value: { all: true } });
    assert.deepEqual(await service.listVisibleConversations(handlerPrincipal, session.externalId), { ok: true, value: { all: false, jids: [remoteJid] } });
    assert.deepEqual(await service.listVisibleConversations(readerPrincipal, session.externalId), { ok: false, error: "FORBIDDEN" });
    assert.deepEqual(await service.listVisibleConversations({ userId: "handler-2", authMethod: "session" }, session.externalId), { ok: true, value: { all: false, jids: [] } });
    assert.deepEqual(repository.assignedSessionQueries, [session.id, session.id]);
  });
  await t.test("live socket delivery follows transfer and stops after release", async () => {
    const repository = new FakeAttendanceRepository();
    repository.seedAttendance("HUMAN_ACTIVE", handlerPrincipal.userId, 1);
    const { service } = createHarness(repository);
    assert.deepEqual(
      await service.getAssignedHandler(session.externalId, remoteJid),
      { ok: true, value: "handler-1" },
    );
    const state = await service.getAttendance(ownerPrincipal, session.externalId, remoteJid);
    assert.equal(state.ok, true);
    if (!state.ok) return;

    const transferred = await service.transition({
      principal: ownerPrincipal,
      sessionExternalId: session.externalId,
      remoteJid,
      command: {
        type: "transfer",
        conversation: state.value.conversation,
        actorId: ownerPrincipal.userId,
        targetUserId: "handler-2",
        expectedVersion: 1,
        idempotencyKey: "socket-transfer-01",
      },
    }, timestamp);
    assert.equal(transferred.ok, true);
    assert.deepEqual(
      await service.getAssignedHandler(session.externalId, remoteJid),
      { ok: true, value: "handler-2" },
    );

    const released = await service.transition({
      principal: ownerPrincipal,
      sessionExternalId: session.externalId,
      remoteJid,
      command: {
        type: "release",
        conversation: state.value.conversation,
        actorId: ownerPrincipal.userId,
        expectedVersion: 2,
        idempotencyKey: "socket-release-01",
      },
    }, timestamp);
    assert.equal(released.ok, true);
    assert.deepEqual(
      await service.getAssignedHandler(session.externalId, remoteJid),
      { ok: true, value: null },
    );
  });

  await t.test("send guard prevalidates all targets and blocks API-key sends without history key", async () => {
    const repository = new FakeAttendanceRepository();
    repository.seedAttendance("HUMAN_ACTIVE", handlerPrincipal.userId, 1);
    const { service } = createHarness(repository);
    await authorizeAttendanceSend(service, handlerPrincipal, session.externalId, [remoteJid], "test-request-1");
    await assert.rejects(authorizeAttendanceSend(service, handlerPrincipal, session.externalId, [remoteJid, "other@s.whatsapp.net"], "test-request-1"), /Attendance access denied/);
    assert.equal(repository.snapshot.events.length, 0);
    let pauses = 0;
    const guarded = {
      getAttendance: async (principal: Parameters<AttendanceService["getAttendance"]>[0], externalId: string, jid: string) =>
        jid === "denied@s.whatsapp.net" ? { ok: false as const, error: "FORBIDDEN" as const } : service.getAttendance(principal, externalId, jid),
      authorizeDashboardSend: service.authorizeDashboardSend.bind(service),
      pauseForApiKeySend: async (...args: Parameters<AttendanceService["pauseForApiKeySend"]>) => {
        pauses++;
        return service.pauseForApiKeySend(...args);
      },
    };
    await assert.rejects(authorizeAttendanceSend(guarded, apiKeyOwner, session.externalId, [remoteJid, "denied@s.whatsapp.net"], "test-request-3"), /Attendance access denied/);
    assert.equal(pauses, 0);
    const noKey = new AttendanceService({ repository, historyKeyForSession: () => { throw new Error("unavailable"); } });
    await assert.rejects(authorizeAttendanceSend(noKey, apiKeyOwner, session.externalId, [remoteJid], "test-request-2"), /Attendance authorization unavailable/);
    assert.equal(repository.snapshot.events.length, 0);
  });
  await t.test("shared handlers can send only for assigned conversations", async () => {
    const repository = new FakeAttendanceRepository();
    const harness = createHarness(repository);
    const first = await harness.service.getAttendance(
      ownerPrincipal,
      session.externalId,
      remoteJid,
    );
    assert.equal(first.ok, true);
    if (!first.ok) return;
    const result = await harness.service.transition(
      {
        principal: handlerPrincipal,
        sessionExternalId: session.externalId,
        remoteJid,
        command: {
          type: "assume",
          conversation: first.value.conversation,
          actorId: handlerPrincipal.userId,
          expectedVersion: 0,
          idempotencyKey: "assume-handler-02",
        },
      },
      timestamp,
    );
    assert.equal(result.ok, true, JSON.stringify(result));
    const assignedRead = await harness.service.getAttendance(
      handlerPrincipal,
      session.externalId,
      remoteJid,
    );
    assert.equal(assignedRead.ok, true, JSON.stringify(assignedRead));
    if (assignedRead.ok) {
      assert.equal(assignedRead.value.state, "HUMAN_ACTIVE");
      assert.equal(assignedRead.value.assignedUserId, handlerPrincipal.userId);
    }
    assert.deepEqual(
      await harness.service.authorizeDashboardSend(
        handlerPrincipal,
        session.externalId,
        remoteJid,
      ),
      { ok: true, value: { allowed: true } },
    );
    assert.deepEqual(
      await harness.service.authorizeDashboardSend(
        { userId: "handler-2", authMethod: "session" },
        session.externalId,
        remoteJid,
      ),
      { ok: true, value: { allowed: false } },
    );
  });

  await t.test("shared handler without assignment cannot read another conversation", async () => {
    const repository = new FakeAttendanceRepository();
    repository.seedAttendance("HUMAN_ACTIVE", "handler-2", 1);
    const { service } = createHarness(repository);

    const result = await service.getAttendance(
      handlerPrincipal,
      session.externalId,
      remoteJid,
    );

    assert.deepEqual(result, { ok: false, error: "FORBIDDEN" });
    assert.equal(repository.snapshot.attendances.size, 1);
    assert.equal(repository.snapshot.events.length, 0);
    const persisted = [...repository.snapshot.attendances.values()][0];
    assert.equal(persisted.assignedUserId, "handler-2");
    assert.equal(persisted.state, "HUMAN_ACTIVE");
    assert.equal(persisted.version, BigInt(1));

    const emptyRepository = new FakeAttendanceRepository();
    const emptyService = createHarness(emptyRepository).service;
    assert.deepEqual(
      await emptyService.getAttendance(
        handlerPrincipal,
        session.externalId,
        remoteJid,
      ),
      { ok: false, error: "FORBIDDEN" },
    );
    assert.equal(emptyRepository.snapshot.attendances.size, 0);
    assert.equal(emptyRepository.snapshot.events.length, 0);
  });

  await t.test("read-only and revoked shared users cannot take over or view", async () => {
    const { repository, service } = createHarness();
    assert.deepEqual(
      await service.getAttendance(readerPrincipal, session.externalId, remoteJid),
      { ok: false, error: "FORBIDDEN" },
    );
    assert.equal(repository.snapshot.attendances.size, 0);
    assert.equal(repository.snapshot.events.length, 0);
    const result = await service.transition(
      {
        principal: readerPrincipal,
        sessionExternalId: session.externalId,
        remoteJid,
        command: {
          type: "assume",
          conversation: {
            id: createAttendanceJidHash(remoteJid).toString("hex"),
            sessionId: session.id,
          },
          actorId: readerPrincipal.userId,
          expectedVersion: 0,
          idempotencyKey: "assume-reader-01",
        },
      },
      timestamp,
    );
    assert.deepEqual(result, { ok: false, error: "FORBIDDEN" });
    assert.deepEqual(
      await service.revokeSessionAccess(ownerPrincipal, session.externalId, "reader-1"),
      { ok: true, value: { revoked: true } },
    );
    assert.deepEqual(
      await service.getAttendance(readerPrincipal, session.externalId, remoteJid),
      { ok: false, error: "FORBIDDEN" },
    );
    assert.equal(repository.snapshot.attendances.size, 0);
    assert.equal(repository.snapshot.events.length, 0);
  });

  await t.test("a stale assignment cannot be read after handler access is revoked", async () => {
    const repository = new FakeAttendanceRepository();
    repository.seedAttendance("HUMAN_ACTIVE", "handler-1", 1);
    repository.addAccess("handler-1", false);
    const { service } = createHarness(repository);

    assert.deepEqual(
      await service.getAttendance(handlerPrincipal, session.externalId, remoteJid),
      { ok: false, error: "FORBIDDEN" },
    );
    assert.equal(repository.snapshot.attendances.size, 1);
    assert.equal(repository.snapshot.events.length, 0);
  });

  await t.test("a handler cannot read attendance from another session", async () => {
    const repository = new FakeAttendanceRepository();
    const otherSession: AttendanceSessionRecord = {
      id: "internal-session-2",
      externalId: "session-external-2",
      ownerId: "owner-1",
      status: "CONNECTED",
    };
    const otherRemoteJid = "synthetic-other-session@s.whatsapp.net";
    repository.addSession(otherSession);
    repository.seedAttendanceForSession(
      otherSession,
      otherRemoteJid,
      "HUMAN_ACTIVE",
      "handler-1",
      1,
    );
    const { service } = createHarness(repository);

    assert.deepEqual(
      await service.getAttendance(
        handlerPrincipal,
        otherSession.externalId,
        otherRemoteJid,
      ),
      { ok: false, error: "FORBIDDEN" },
    );
    assert.equal(repository.snapshot.attendances.size, 1);
    assert.equal(repository.snapshot.events.length, 0);
  });

  await t.test("owners and superadmins can read without creating attendance", async () => {
    const { repository, service } = createHarness();
    for (const principal of [ownerPrincipal, adminPrincipal]) {
      const result = await service.getAttendance(
        principal,
        session.externalId,
        remoteJid,
      );
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    assert.equal(repository.snapshot.attendances.size, 0);
    assert.equal(repository.snapshot.events.length, 0);

    repository.seedAttendance("HUMAN_ACTIVE", "handler-2", 1);
    for (const principal of [ownerPrincipal, adminPrincipal]) {
      const result = await service.getAttendance(
        principal,
        session.externalId,
        remoteJid,
      );
      assert.equal(result.ok, true, JSON.stringify(result));
      if (result.ok) assert.equal(result.value.assignedUserId, "handler-2");
    }
    assert.equal(repository.snapshot.attendances.size, 1);
    assert.equal(repository.snapshot.events.length, 0);
  });

  await t.test("API keys cannot invoke dashboard-only administration", async () => {
    const { service } = createHarness();
    assert.deepEqual(
      await service.authorizeDashboardSend(
        apiKeyOwner,
        session.externalId,
        remoteJid,
      ),
      { ok: false, error: "FORBIDDEN" },
    );
    assert.deepEqual(
      await service.revokeSessionAccess(
        apiKeyOwner,
        session.externalId,
        "handler-1",
      ),
      { ok: false, error: "FORBIDDEN" },
    );
  });

  await t.test("transfer records an atomic event and rejects stale versions", async () => {
    const { repository, service } = createHarness();
    const state = await service.getAttendance(
      ownerPrincipal,
      session.externalId,
      remoteJid,
    );
    assert.equal(state.ok, true);
    if (!state.ok) return;
    const assumed = await service.transition(
      {
        principal: ownerPrincipal,
        sessionExternalId: session.externalId,
        remoteJid,
        command: {
          type: "assume",
          conversation: state.value.conversation,
          actorId: ownerPrincipal.userId,
          expectedVersion: 0,
          idempotencyKey: "assume-owner-001",
        },
      },
      timestamp,
    );
    assert.equal(assumed.ok, true);
    const transferred = await service.transition(
      {
        principal: ownerPrincipal,
        sessionExternalId: session.externalId,
        remoteJid,
        command: {
          type: "transfer",
          conversation: state.value.conversation,
          actorId: ownerPrincipal.userId,
          targetUserId: "handler-1",
          expectedVersion: 1,
          idempotencyKey: "transfer-owner-01",
        },
      },
      timestamp,
    );
    assert.equal(transferred.ok, true);
    if (transferred.ok) {
      assert.equal(transferred.value.attendance.version, 2);
      assert.equal(transferred.value.event.type, "TRANSFERRED");
      assert.equal(transferred.value.event.conversationHash.byteLength, 32);
    }
    const stale = await service.transition(
      {
        principal: ownerPrincipal,
        sessionExternalId: session.externalId,
        remoteJid,
        command: {
          type: "release",
          conversation: state.value.conversation,
          actorId: ownerPrincipal.userId,
          expectedVersion: 1,
          idempotencyKey: "release-owner-01",
        },
      },
      timestamp,
    );
    assert.deepEqual(stale, { ok: false, error: "VERSION_CONFLICT" });
    assert.equal(repository.snapshot.events.length, 2);
  });

  await t.test("release retry can replay its committed receipt after assignment ends", async () => {
    const repository = new FakeAttendanceRepository();
    repository.seedAttendance("HUMAN_ACTIVE", handlerPrincipal.userId, 1);
    const { service } = createHarness(repository);
    const input = {
      sessionId: session.externalId,
      jid: remoteJid,
      type: "release" as const,
      expectedVersion: 1,
      idempotencyKey: "handler-release-replay-1",
    };

    const released = await changeAttendanceForPrincipal(service, handlerPrincipal, input);
    assert.equal(released.ok, true);
    assert.deepEqual(
      await service.getAttendance(handlerPrincipal, session.externalId, remoteJid),
      { ok: false, error: "FORBIDDEN" },
    );

    const replay = await changeAttendanceForPrincipal(
      service,
      handlerPrincipal,
      input,
      { replayOnly: { sessionDbId: session.id } },
    );
    assert.equal(replay.ok, true);
    if (replay.ok) assert.equal(replay.duplicate, true);
    assert.equal(repository.snapshot.events.length, 1);
    assert.equal(repository.snapshot.receipts.size, 1);
  });

  await t.test("command idempotency is replay-safe and rejects key reuse", async () => {
    const { service } = createHarness();
    const state = await service.getAttendance(
      ownerPrincipal,
      session.externalId,
      remoteJid,
    );
    assert.equal(state.ok, true);
    if (!state.ok) return;
    const command = {
      type: "assume" as const,
      conversation: state.value.conversation,
      actorId: ownerPrincipal.userId,
      expectedVersion: 0,
      idempotencyKey: "assume-idempotent-1",
    };
    const input = {
      principal: ownerPrincipal,
      sessionExternalId: session.externalId,
      remoteJid,
      command,
    };
    assert.equal((await service.transition(input, timestamp)).ok, true);
    const duplicate = await service.transition(input, timestamp);
    assert.equal(duplicate.ok, true);
    if (duplicate.ok) assert.equal(duplicate.value.duplicate, true);
    const conflict = await service.transition(
      {
        ...input,
        command: {
          type: "release",
          conversation: command.conversation,
          actorId: command.actorId,
          expectedVersion: command.expectedVersion,
          idempotencyKey: command.idempotencyKey,
        },
      },
      timestamp,
    );
    assert.deepEqual(conflict, { ok: false, error: "IDEMPOTENCY_CONFLICT" });
  });

  await t.test("referral-free assume permits only the assigned handler's matching replay", async () => {
    const { service, repository } = createHarness();
    const input = {
      sessionId: session.externalId,
      jid: remoteJid,
      type: "assume" as const,
      expectedVersion: 0,
      idempotencyKey: "handler-assume-replay-1",
    };
    const replayOnly = { assumeReplayOnly: true };
    assert.deepEqual(
      await changeAttendanceForPrincipal(service, handlerPrincipal, input, replayOnly),
      { ok: false, error: "FORBIDDEN" },
    );
    assert.equal(repository.snapshot.attendances.size, 0);

    const first = await changeAttendanceForPrincipal(service, handlerPrincipal, input);
    assert.equal(first.ok, true);
    const replay = await changeAttendanceForPrincipal(service, handlerPrincipal, input, replayOnly);
    assert.equal(replay.ok, true);
    if (replay.ok) assert.equal(replay.duplicate, true);
    assert.equal(repository.snapshot.events.length, 1);
    assert.deepEqual(
      await changeAttendanceForPrincipal(service, handlerPrincipal,
        { ...input, idempotencyKey: "new-handler-assume-key" }, replayOnly),
      { ok: false, error: "FORBIDDEN" },
    );
    assert.deepEqual(
      await changeAttendanceForPrincipal(service, handlerPrincipal,
        { ...input, expectedVersion: 1 }, replayOnly),
      { ok: false, error: "IDEMPOTENCY_CONFLICT" },
    );
    repository.addAccess("handler-1", false);
    assert.deepEqual(
      await changeAttendanceForPrincipal(service, handlerPrincipal, input, replayOnly),
      { ok: false, error: "FORBIDDEN" },
    );
    repository.addAccess("handler-1", true);
    const transfer = await changeAttendanceForPrincipal(service, ownerPrincipal, {
      ...input, type: "transfer", expectedVersion: 1,
      idempotencyKey: "transfer-replay-test", targetUserId: "handler-2",
    });
    assert.equal(transfer.ok, true);
    assert.deepEqual(
      await changeAttendanceForPrincipal(service, handlerPrincipal, input, replayOnly),
      { ok: false, error: "FORBIDDEN" },
    );
    assert.equal(repository.snapshot.events.length, 2);
  });

  await t.test("failed event persistence rolls back the state transition", async () => {
    const repository = new FakeAttendanceRepository();
    const { service } = createHarness(repository);
    repository.seedAttendance("AUTOMATED");
    const state = await service.getAttendance(
      ownerPrincipal,
      session.externalId,
      remoteJid,
    );
    assert.equal(state.ok, true);
    if (!state.ok) return;
    repository.failNextAttendanceEventAppend();
    await assert.rejects(
      service.transition(
        {
          principal: ownerPrincipal,
          sessionExternalId: session.externalId,
          remoteJid,
          command: {
            type: "assume",
            conversation: state.value.conversation,
            actorId: ownerPrincipal.userId,
            expectedVersion: 0,
            idempotencyKey: "assume-rollback-01",
          },
        },
        timestamp,
      ),
      /FAKE_ATTENDANCE_EVENT_WRITE_FAILED/,
    );
    const afterFailure = repository.snapshot;
    assert.equal([...afterFailure.attendances.values()][0].state, "AUTOMATED");
    assert.equal([...afterFailure.attendances.values()][0].version, BigInt(0));
    assert.equal(afterFailure.events.length, 0);
    assert.equal(afterFailure.receipts.size, 0);
  });

  await t.test("missing history key fails closed without saving attendance state", async () => {
    const repository = new FakeAttendanceRepository();
    repository.seedAttendance("AUTOMATED");
    const service = new AttendanceService({
      repository,
      historyKeyForSession: () => ({ key: new Uint8Array(0), keyVersion: 1 }),
    });
    const state = await service.getAttendance(
      ownerPrincipal,
      session.externalId,
      remoteJid,
    );
    assert.equal(state.ok, true);
    if (!state.ok) return;
    await assert.rejects(
      service.transition(
        {
          principal: ownerPrincipal,
          sessionExternalId: session.externalId,
          remoteJid,
          command: {
            type: "assume",
            conversation: state.value.conversation,
            actorId: ownerPrincipal.userId,
            expectedVersion: 0,
            idempotencyKey: "assume-missing-key",
          },
        },
        timestamp,
      ),
      /INVALID_CONVERSATION_HMAC_INPUT/,
    );
    const afterFailure = repository.snapshot;
    assert.equal([...afterFailure.attendances.values()][0].state, "AUTOMATED");
    assert.equal(afterFailure.events.length, 0);
  });

  await t.test("key rotation preserves the conversation's historical hash and version", async () => {
    const repository = new FakeAttendanceRepository();
    const first = createHarness(repository);
    const initial = await first.service.recordExternalIntervention({
      sessionExternalId: session.externalId,
      remoteJid,
      source: "WHATSAPP_FROM_ME",
      sourceId: "before-key-rotation",
      occurredAt: timestamp,
    });
    assert.equal(initial.ok, true);
    if (!initial.ok) return;
    const rotated = new AttendanceService({
      repository,
      historyKeyForSession: () => ({
        key: new Uint8Array(32).fill(10),
        keyVersion: 2,
      }),
    });
    const assumed = await rotated.transition(
      {
        principal: ownerPrincipal,
        sessionExternalId: session.externalId,
        remoteJid,
        command: {
          type: "assume",
          conversation: initial.value.attendance.conversation,
          actorId: ownerPrincipal.userId,
          expectedVersion: 1,
          idempotencyKey: "assume-after-rotation",
        },
      },
      timestamp,
    );
    assert.equal(assumed.ok, true);
    if (!assumed.ok) return;
    assert.deepEqual(
      Buffer.from(assumed.value.event.conversationHash),
      Buffer.from(initial.value.event.conversationHash),
    );
    assert.equal(assumed.value.event.conversationHashKeyVersion, 1);
  });

  await t.test("system intervention pauses automation without recording a human actor", async () => {
    const { service, repository } = createHarness();
    const result = await service.recordExternalIntervention({
      sessionExternalId: session.externalId,
      remoteJid,
      source: "WHATSAPP_FROM_ME",
      sourceId: "synthetic-message-id",
      occurredAt: timestamp,
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    if (result.ok) {
      assert.equal(result.value.attendance.state, "HUMAN_ACTIVE");
      assert.equal(result.value.event.actorType, "EXTERNAL");
      assert.equal(result.value.event.actorId, null);
    }
    assert.equal(repository.snapshot.events[0].event.type, "EXTERNAL_INTERVENTION");
  });

  await t.test("API-key sends require owner authorization and are attributed to the system", async () => {
    const { service } = createHarness();
    const paused = await service.pauseForApiKeySend(
      apiKeyOwner,
      session.externalId,
      remoteJid,
      "synthetic-request-1",
      timestamp,
    );
    assert.equal(paused.ok, true);
    if (paused.ok) {
      assert.equal(paused.value.event.actorType, "SYSTEM");
      assert.equal(paused.value.event.actorId, null);
      assert.equal(paused.value.attendance.state, "HUMAN_ACTIVE");
    }
    assert.deepEqual(
      await service.pauseForApiKeySend(
        { userId: "handler-1", authMethod: "apiKey" },
        session.externalId,
        remoteJid,
        "synthetic-request-2",
        timestamp,
      ),
      { ok: false, error: "FORBIDDEN" },
    );
  });

  await t.test("a failed API-key pause cannot continue to the sending step", async () => {
    const repository = new FakeAttendanceRepository();
    const { service } = createHarness(repository);
    repository.seedAttendance("AUTOMATED");
    await service.getAttendance(
      ownerPrincipal,
      session.externalId,
      remoteJid,
    );
    let sendCount = 0;
    const sendOnlyAfterPause = async () => {
      const paused = await service.pauseForApiKeySend(
        apiKeyOwner,
        session.externalId,
        remoteJid,
        "synthetic-request-failure",
        timestamp,
      );
      if (!paused.ok) return;
      sendCount += 1;
    };
    repository.failNextAttendanceEventAppend();
    await assert.rejects(
      sendOnlyAfterPause(),
      /FAKE_ATTENDANCE_EVENT_WRITE_FAILED/,
    );
    assert.equal(sendCount, 0);
    assert.equal([...repository.snapshot.attendances.values()][0].state, "AUTOMATED");
    assert.equal(repository.snapshot.events.length, 0);
  });

  await t.test("deletion blocks writes and preserves administrative history", async () => {
    const { service, repository } = createHarness();
    await service.recordExternalIntervention({
      sessionExternalId: session.externalId,
      remoteJid,
      source: "LEGACY_AMBIGUOUS",
      sourceId: "legacy-id-1",
      occurredAt: timestamp,
    });
    assert.deepEqual(
      await service.beginSessionDeletion(ownerPrincipal, session.externalId),
      { ok: true, value: { deleting: true } },
    );
    assert.deepEqual(
      await service.getAttendance(ownerPrincipal, session.externalId, remoteJid),
      { ok: false, error: "SESSION_DELETING" },
    );
    assert.deepEqual(
      await service.finalizeSessionDeletion(
        ownerPrincipal,
        session.externalId,
        timestamp,
      ),
      { ok: true, value: { deleted: true } },
    );
    const history = await service.getHistoricalEvents(
      ownerPrincipal,
      session.id,
    );
    assert.equal(history.ok, true);
    if (history.ok) {
      assert.deepEqual(
        history.value.events.map((event) => event.type),
        ["LEGACY_IMPORTED", "SESSION_DELETED"],
      );
      assert.equal(
        JSON.stringify(history.value.events).includes(remoteJid),
        false,
      );
      assert.equal(history.value.events[1].sessionIdSnapshot, session.id);
    }
    assert.equal(repository.snapshot.sessions.has(session.id), false);
    assert.equal(repository.snapshot.events.length, 2);
  });

  await t.test("session deletion and a concurrent transition cannot partially commit", async () => {
    const { service, repository } = createHarness();
    repository.seedAttendance("AUTOMATED");
    const attendance = await service.getAttendance(
      ownerPrincipal,
      session.externalId,
      remoteJid,
    );
    assert.equal(attendance.ok, true);
    if (!attendance.ok) return;
    const [deletion, transition] = await Promise.all([
      service.beginSessionDeletion(ownerPrincipal, session.externalId),
      service.transition(
        {
          principal: ownerPrincipal,
          sessionExternalId: session.externalId,
          remoteJid,
          command: {
            type: "assume",
            conversation: attendance.value.conversation,
            actorId: ownerPrincipal.userId,
            expectedVersion: 0,
            idempotencyKey: "assume-delete-race-01",
          },
        },
        timestamp,
      ),
    ]);
    assert.equal(deletion.ok, true);
    assert.deepEqual(transition, { ok: false, error: "SESSION_DELETING" });
    await service.finalizeSessionDeletion(
      ownerPrincipal,
      session.externalId,
      timestamp,
    );
    assert.equal(repository.snapshot.events.length, 1);
    assert.equal(repository.snapshot.events[0].event.type, "SESSION_DELETED");
  });

  await t.test("only the historical owner or a superadmin can read deleted-session history", async () => {
    const { service } = createHarness();
    await service.recordExternalIntervention({
      sessionExternalId: session.externalId,
      remoteJid,
      source: "WHATSAPP_FROM_ME",
      sourceId: "event-for-history",
      occurredAt: timestamp,
    });
    await service.beginSessionDeletion(ownerPrincipal, session.externalId);
    await service.finalizeSessionDeletion(
      ownerPrincipal,
      session.externalId,
      timestamp,
    );
    assert.deepEqual(
      await service.getHistoricalEvents(readerPrincipal, session.id),
      { ok: false, error: "FORBIDDEN" },
    );
    assert.equal(
      (await service.getHistoricalEvents(adminPrincipal, session.id)).ok,
      true,
    );
  });

  await t.test("revoking an assigned handler requires transfer or release", async () => {
    const { service } = createHarness();
    const state = await service.getAttendance(
      ownerPrincipal,
      session.externalId,
      remoteJid,
    );
    assert.equal(state.ok, true);
    if (!state.ok) return;
    await service.transition(
      {
        principal: handlerPrincipal,
        sessionExternalId: session.externalId,
        remoteJid,
        command: {
          type: "assume",
          conversation: state.value.conversation,
          actorId: handlerPrincipal.userId,
          expectedVersion: 0,
          idempotencyKey: "handler-assume-01",
        },
      },
      timestamp,
    );
    assert.deepEqual(
      await service.revokeSessionAccess(ownerPrincipal, session.externalId, "handler-1"),
      { ok: false, error: "ASSIGNED_USER_MUST_BE_TRANSFERRED" },
    );
  });

  await t.test("user deletion is blocked while sessions are owned", async () => {
    const { service } = createHarness();
    assert.deepEqual(await service.deleteUser(adminPrincipal, "owner-1"), {
      ok: false,
      error: "ASSIGNED_USER_MUST_BE_TRANSFERRED",
    });
  });

  type StoreE2eMessage = {
    id: string;
    sessionId: string;
    remoteJid: string;
    senderJid: string | null;
    fromMe: boolean;
    keyId: string;
    content: string | null;
    status: string;
    timestamp: Date;
    type: string;
  };

  async function createStoreE2eFixture(
    t: { after(fn: () => void | Promise<void>): void },
    options: { sessionId?: string; internalSessionId?: string; journalRoot?: string } = {}
  ) {
    const sessionId = options.sessionId || "demo-ai-store-e2e";
    const internalSessionId = options.internalSessionId || "e2e-internal-session";
    const chat = "12025550123@s.whatsapp.net";
    const e2eSession: AttendanceSessionRecord = {
      id: internalSessionId,
      externalId: sessionId,
      ownerId: ownerPrincipal.userId,
      status: "CONNECTED",
    };
    const repository = new FakeAttendanceRepository();
    repository.addSession(e2eSession);
    repository.addAccess("handler-1", true, internalSessionId);
    repository.addAccess("handler-2", true, internalSessionId);
    repository.addAccess("reader-1", false, internalSessionId);
    const { service } = createHarness(repository);
    const root = options.journalRoot || await mkdtemp(path.join(os.tmpdir(), "whatzap-store-e2e-"));
    if (!options.journalRoot) t.after(() => rm(root, { recursive: true, force: true }));
    const journal = new ResponseJournal(root, "synthetic-store-e2e-journal-key");
    const messages = new Map<string, StoreE2eMessage>();
    const conversations = new Map<string, { owner: string; conversation: SavedConversation; messages: SavedMessage[] }>();
    const events: string[] = [];
    const sent: Array<{ jid: string; text: string; id: string | undefined }> = [];
    const lookupCalls: unknown[] = [];
    const availabilityCalls: unknown[] = [];
    const ragQueries: string[] = [];
    const llmInputs: Array<Array<{ role: string; content: string }>> = [];
    let llmProviderCalls = 0;
    let failNextPersistence = false;
    let failGeneration = false;
    let beforeNextDispatch: (() => Promise<void>) | null = null;
    let concurrentGenerations = 0;
    let maximumConcurrentGenerations = 0;

    const botConfig = {
      enabled: true,
      botMode: "ALL",
      prefix: "#",
      enablePing: true,
      enableUptime: true,
      autoReplyMode: "ALL",
      autoReplyAllowedJids: [],
      autoReplyBlockedJids: [],
      welcomeMessage: null as string | null,
    };
    const sessionConfig = {
      aiWhatsapp: { enabled: true, testOnly: true, allowedJids: [chat], humanChats: [] },
    };
    const fakeDatabase = {
      findSessionId: async () => ({ id: internalSessionId }),
      findSessionConfig: async () => ({ config: null }),
      findBotConfig: async () => botConfig,
      findMessage: async (sessionDbId: string, keyId: string) => {
        const message = messages.get(`${sessionDbId}:${keyId}`);
        return message ? { id: message.id, status: message.status } : null;
      },
      markMessageSent: async (id: string) => {
        const message = [...messages.values()].find(item => item.id === id);
        if (message) message.status = "SENT";
      },
      findMessageContent: async (sessionDbId: string, keyId: string) => {
        const message = messages.get(`${sessionDbId}:${keyId}`);
        return message ? { content: message.content } : null;
      },
      updateMessageContent: async () => {},
      findStoredMessage: async () => null,
      createMessage: async (args: Parameters<typeof import("../../src/lib/prisma").prisma.message.create>[0]) => {
        events.push("persist_inbound");
        if (failNextPersistence) {
          failNextPersistence = false;
          throw new Error("SYNTHETIC_PERSISTENCE_FAILURE");
        }
        const data = args.data;
        if (!data.sessionId || !data.remoteJid || !data.keyId) throw new Error("SYNTHETIC_MESSAGE_KEY_MISSING");
        const message: StoreE2eMessage = {
          id: `e2e-message-${messages.size + 1}`,
          sessionId: data.sessionId,
          remoteJid: data.remoteJid,
          senderJid: data.senderJid ?? null,
          fromMe: data.fromMe,
          keyId: data.keyId,
          content: data.content ?? null,
          status: data.status ?? "PENDING",
          timestamp: data.timestamp instanceof Date ? data.timestamp : new Date(data.timestamp ?? timestamp),
          type: data.type ?? "TEXT",
        };
        messages.set(`${message.sessionId}:${message.keyId}`, message);
        return message;
      },
      upsertContact: async () => {},
    };
    const fakeEffects = {
      downloadMedia: async () => null,
      dispatchWebhook: async () => {},
      onMessageSent: async () => {},
      onMessageReceived: async () => {},
      emitMessageUpdates: async () => {},
    };
    const aiDependencies: typeof attendanceDependencies = {
      ...attendanceDependencies,
      clinicId: () => "synthetic-clinic",
      getConversation: async (owner, id) => {
        const saved = conversations.get(id);
        if (saved && saved.owner !== owner) throw new Error("NOT_FOUND");
        return saved
          ? { conversation: saved.conversation, messages: [...saved.messages] }
          : { conversation: null, messages: [] };
      },
      commitTurn: async (owner:string, id:string, requestId:string, version:number, question:string, answer:string, sources:any[]) => {
        events.push("history_commit");
        let saved = conversations.get(id);
        if (!saved) {
          saved = {
            owner,
            conversation: { id, title: "Synthetic conversation", version: 0, updated_at: timestamp },
            messages: [],
          };
          conversations.set(id, saved);
        }
        if (saved.owner !== owner || saved.conversation.version !== version) throw new Error("CONFLICT");
        const messageTime = timestamp;
        saved.messages.push(
          { role: "user" as const, content: question, position: version * 2, request_id: requestId, sources: [], created_at: messageTime },
          { role: "assistant" as const, content: answer, position: version * 2 + 1, request_id: requestId, sources, created_at: messageTime },
        );
        saved.conversation = { ...saved.conversation, version: version + 1, updated_at: messageTime };
        return { conversationId: id, message: { role: "assistant" as const, content: answer }, sources };
      },
      lookup: async input => {
        lookupCalls.push(input);
        return { outcome: "candidate" as const };
      },
      availability: async input => {
        availabilityCalls.push(input);
        return {
          professionals: [{ name: "Dra. Gastro Demo", specialty: "Gastroenterologia" }],
          slots: [{ professional: "Dra. Gastro Demo", service: "Consulta demo", startsAt: "2027-01-05T10:00:00-03:00", status: "AVAILABLE" }],
        };
      },
      clinicQuery: async () => ({ slots: [], professionals: [] }),
      retrieveKnowledge: async question => {
        ragQueries.push(question);
        return [{
          document_id: "synthetic-approved-source",
          version: 1,
          title: "Preparo sintético",
          source: "Fixture de teste",
          content: "Para o preparo da colonoscopia, siga as orientações oficiais da clínica e confirme dúvidas com a recepção.",
          similarity: 0.99,
        }];
      },
      generateClinicReply: async (input, _fetcher, sources, relevance) => {
        concurrentGenerations++;
        maximumConcurrentGenerations = Math.max(maximumConcurrentGenerations, concurrentGenerations);
        llmInputs.push(input);
        events.push("llm_generate");
        try {
          if (failGeneration) throw new Error("SYNTHETIC_LLM_FAILURE");
          return await generateClinicReply(input, async (url, init) => {
            llmProviderCalls++;
            assert.equal(url, "https://api.openai.com/v1/responses");
            const body = JSON.parse(String(init?.body));
            assert.equal(body.store, false);
            assert.equal(body.tools, undefined);
            return Response.json({
              status: "completed",
              output: [{
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "Para o preparo da colonoscopia, siga as orientações oficiais da clínica e confirme dúvidas com a recepção [1]." }],
              }],
            });
          }, sources, relevance);
        } finally {
          concurrentGenerations--;
        }
      },
    };
    const autoReplyRules: ReplyRule[] = [];
    const runtimeAdapters = {
      loadSession: async () => ({
        id: internalSessionId,
        userId: ownerPrincipal.userId,
        status: "CONNECTED",
        config: sessionConfig,
        botConfig,
      }),
      findMessage: async (sessionDbId: string, keyId: string) => messages.get(`${sessionDbId}:${keyId}`) ?? null,
      createBotConfig: async () => botConfig,
      loadCurrentSession: async () => ({ status: "CONNECTED", config: sessionConfig }),
      countMessages: async (sessionDbId: string, jid: string) =>
        [...messages.values()].filter(message => message.sessionId === sessionDbId && message.remoteJid === jid).length,
      upsertOutgoing: async (sessionDbId: string, jid: string, outgoingId: string, text: string) => {
        events.push("persist_outgoing");
        const message: StoreE2eMessage = {
          id: `e2e-message-${messages.size + 1}`,
          sessionId: sessionDbId,
          remoteJid: jid,
          senderJid: null,
          fromMe: true,
          keyId: outgoingId,
          content: text,
          status: "PENDING",
          timestamp: new Date(timestamp),
          type: "TEXT",
        };
        messages.set(`${sessionDbId}:${outgoingId}`, message);
        const beforeDispatch = beforeNextDispatch;
        beforeNextDispatch = null;
        if (beforeDispatch) await beforeDispatch();
      },
      updateOutgoing: async (sessionDbId: string, outgoingId: string, status: "SENT" | "FAILED" | "PENDING") => {
        const message = messages.get(`${sessionDbId}:${outgoingId}`);
        if (!message) throw new Error("SYNTHETIC_OUTGOING_NOT_FOUND");
        message.status = status;
        return message;
      },
      hasOperatorMessage: async () => false,
      journal: () => journal,
      enabled: () => true,
      attend: (input: Parameters<typeof attend>[0]) => attend(input, aiDependencies),
      attendance: service,
      requireHistoryProvider: () => {},
      commandData: {
        session: async () => ({ id: internalSessionId }),
        config: async () => botConfig,
      },
      autoReplyData: {
        rules: async () => autoReplyRules,
      },
      onMessageSent: async () => {},
      emitMessageUpdates: async () => {},
      now: () => timestamp,
    };

    const handlers = new Map<string, unknown>();
    const ev = {
      on: (event: string, handler: unknown) => {
        handlers.set(event, handler);
        return ev;
      },
    };
    const sock = {
      ev,
      readMessages: async () => {},
      sendMessage: async (jid: string, payload: { text?: string }, options?: { messageId?: string }) => {
        events.push("transport");
        sent.push({ jid, text: payload.text || "", id: options?.messageId });
        return { key: { id: options?.messageId, remoteJid: jid, fromMe: true } };
      },
    } as unknown as WASocket;

    bindSessionStore(sock, sessionId, null, {
      database: fakeDatabase,
      effects: fakeEffects,
      response: runtimeAdapters,
    });

    const message = (id: string, text: string): WAMessage => ({
      key: { id, remoteJid: chat, fromMe: false },
      message: { conversation: text },
      messageTimestamp: Math.floor(Date.now() / 1000),
      pushName: "Paciente Sintético",
    }) as WAMessage;
    const send = async (id: string, text: string) => {
      const handler = handlers.get("messages.upsert");
      if (typeof handler !== "function") throw new Error("REAL_MESSAGES_UPSERT_LISTENER_NOT_REGISTERED");
      await Reflect.apply(handler, undefined, [{ messages: [message(id, text)], type: "notify" }]);
    };
    const history = async (id: string, text: string) => {
      const handler = handlers.get("messaging-history.set");
      if (typeof handler !== "function") throw new Error("REAL_HISTORY_LISTENER_NOT_REGISTERED");
      await Reflect.apply(handler, undefined, [{ messages: [message(id, text)], chats: [], contacts: [], isLatest: true }]);
    };

    return {
      sessionId, internalSessionId, journalRoot: root, chat, botConfig, messages, conversations, events, sent,
      lookupCalls, availabilityCalls, ragQueries, llmInputs, repository, service, journal,
      send, history, setFailNextPersistence: () => { failNextPersistence = true; },
      setFailGeneration: (value: boolean) => { failGeneration = value; },
      setWelcome: (value: string | null) => { botConfig.welcomeMessage = value; },
      setAutoReply: (keyword: string, response: string) => {
        autoReplyRules.push({ keyword, matchType: "EXACT", response, isMedia: false, triggerType: "PRIVATE" });
      },
      setBeforeDispatch: (callback: () => Promise<void>) => { beforeNextDispatch = callback; },
      llmProviderCalls: () => llmProviderCalls,
      maximumConcurrentGenerations: () => maximumConcurrentGenerations,
    };
  }

  test("real Baileys messages.upsert listener with controlled external adapters", async t => {
    const original = { ...process.env };
    process.env.AUTH_SECRET = "synthetic-e2e-auth-secret";
    process.env.LLM_ENABLED = "true";
    process.env.LLM_PROVIDER = "openai";
    process.env.LLM_MODEL = "synthetic-e2e-model";
    process.env.OPENAI_API_KEY = "synthetic-key-not-real";
    t.after(() => { process.env = original; });

    await t.test("new inbound is persisted before AI/RAG and fake transport; replay sends once", async t => {
      const f = await createStoreE2eFixture(t);
      await f.send("inbound-1", "Como funciona o preparo para colonoscopia?");
      const message = f.messages.get(`${f.internalSessionId}:inbound-1`);
      assert.equal(message?.content, "Como funciona o preparo para colonoscopia?");
      assert.ok(f.events.indexOf("persist_inbound") < f.events.indexOf("llm_generate"));
      assert.ok(f.events.indexOf("llm_generate") < f.events.indexOf("history_commit"));
      assert.ok(f.events.indexOf("history_commit") < f.events.indexOf("persist_outgoing"));
      assert.ok(f.events.indexOf("persist_outgoing") < f.events.indexOf("transport"));
      assert.equal(f.ragQueries.length, 1);
      assert.equal(f.llmProviderCalls(), 1);
      assert.equal(f.sent.length, 1);

      await f.send("inbound-1", "Como funciona o preparo para colonoscopia?");
      assert.equal(f.llmProviderCalls(), 1);
      assert.equal(f.sent.length, 1);
      assert.equal([...f.messages.values()].filter(item => item.keyId === "inbound-1").length, 1);
    });

    await t.test("historical sync persists without invoking response coordination", async t => {
      const f = await createStoreE2eFixture(t);
      await f.history("history-1", "Mensagem histórica sintética.");
      assert.equal(f.messages.get(`${f.internalSessionId}:history-1`)?.content, "Mensagem histórica sintética.");
      assert.equal(f.llmProviderCalls(), 0);
      assert.equal(f.sent.length, 0);
    });

    await t.test("inbound persistence failure prevents AI and transport", async t => {
      const f = await createStoreE2eFixture(t);
      f.setFailNextPersistence();
      await f.send("failed-persist-1", "Pergunta sintética.");
      assert.equal(f.messages.has(`${f.internalSessionId}:failed-persist-1`), false);
      assert.equal(f.llmProviderCalls(), 0);
      assert.equal(f.sent.length, 0);
    });

    await t.test("real welcome, auto-reply and command handlers each dispatch exactly once", async t => {
      const welcome = await createStoreE2eFixture(t);
      welcome.setWelcome("Boas-vindas sintéticas.");
      await welcome.send("welcome-1", "Olá.");
      assert.deepEqual(welcome.sent.map(item => item.text), ["Boas-vindas sintéticas."]);

      const autoReply = await createStoreE2eFixture(t);
      autoReply.setAutoReply("Olá", "Resposta cadastrada sintética.");
      await autoReply.send("auto-1", "Olá");
      assert.deepEqual(autoReply.sent.map(item => item.text), ["Resposta cadastrada sintética."]);
      assert.equal(autoReply.llmProviderCalls(), 0);

      const command = await createStoreE2eFixture(t);
      await command.send("command-1", "#ping");
      assert.match(command.sent[0]?.text || "", /Pong/);
      assert.equal(command.llmProviderCalls(), 0);
    });

    await t.test("synthetic identification and demo availability stay pending and never book", async t => {
      const f = await createStoreE2eFixture(t);
      await f.send("identify-1", "Quero agendar com gastroenterologista.");
      assert.equal(f.lookupCalls.length, 1);
      assert.match(f.sent[0]?.text || "", /nome completo/);
      assert.doesNotMatch(f.sent[0]?.text || "", /patientId|identidade validada/i);

      await f.send("identify-name-1", "Paciente Sintético Fictício");
      await f.send("identify-birthdate-1", "05/04/1990");
      assert.match(f.sent.at(-1)?.text || "", /Nenhum cadastro foi criado|identidade ainda não foi validada/i);
      assert.doesNotMatch(JSON.stringify([...f.conversations.values()]), /Paciente Sintético Fictício|1990-04-05|05\/04\/1990/);

      await f.send("availability-1", "Quais horários estão disponíveis?");
      assert.equal(f.availabilityCalls.length, 1);
      assert.match(f.sent.at(-1)?.text || "", /Dra\. Gastro Demo/);
      assert.match(f.sent.at(-1)?.text || "", /Nenhum horário foi reservado/);
      assert.equal(f.conversations.size, 1);
    });

    await t.test("simulated provider failure is fail-closed and creates no response", async t => {
      const f = await createStoreE2eFixture(t);
      f.setFailGeneration(true);
      await f.send("llm-failure-1", "Como funciona o preparo para colonoscopia?");
      assert.equal(f.sent.length, 0);
      assert.equal([...f.messages.values()].filter(item => item.fromMe).length, 0);
      assert.equal(f.llmProviderCalls(), 0);
      assert.equal(await f.send("llm-failure-1", "Como funciona o preparo para colonoscopia?"), undefined);
      assert.equal(f.sent.length, 0);
    });

    await t.test("assigned handler assumes, sends, transfers, loses and gains access, releases, then AI resumes", async t => {
      const f = await createStoreE2eFixture(t);
      await f.send("human-before-1", "Pergunta automatizada inicial.");
      assert.equal(f.sent.length, 1);
      const assumed = await changeAttendanceForPrincipal(f.service, handlerPrincipal, {
        sessionId: f.sessionId, jid: f.chat, type: "assume", expectedVersion: 0, idempotencyKey: "e2e-assume-001",
      });
      assert.equal(assumed.ok, true);
      await f.send("human-active-1", "A IA deve parar.");
      assert.equal(f.sent.length, 1);

      let deniedTransport = 0;
      await assert.rejects(sendManuallyOnce({
        sessionId: f.sessionId, jid: f.chat, idempotencyKey: "e2e-denied-0001", fingerprint: "blocked",
        journal: f.journal,
        beforeSend: () => authorizeAttendanceSend(f.service, { userId: "handler-2", authMethod: "session" }, f.sessionId, [f.chat], "e2e-denied-0001"),
        send: async () => { deniedTransport++; },
      }), /Attendance access denied/);
      assert.equal(deniedTransport, 0);

      const authorized = await sendManuallyOnce({
        sessionId: f.sessionId, jid: f.chat, idempotencyKey: "e2e-human-send-1", fingerprint: "authorized",
        journal: f.journal,
        beforeSend: () => authorizeAttendanceSend(f.service, handlerPrincipal, f.sessionId, [f.chat], "e2e-human-send-1"),
        send: async () => { f.sent.push({ jid: f.chat, text: "Resposta humana sintética.", id: undefined }); },
      });
      assert.deepEqual(authorized, { duplicate: false, result: undefined });

      const transferred = await changeAttendanceForPrincipal(f.service, ownerPrincipal, {
        sessionId: f.sessionId, jid: f.chat, type: "transfer", expectedVersion: 1, idempotencyKey: "e2e-transfer-01", targetUserId: "handler-2",
      });
      assert.equal(transferred.ok, true);
      await assert.rejects(authorizeAttendanceSend(f.service, handlerPrincipal, f.sessionId, [f.chat], "e2e-old-handler"),
        /Attendance access denied/);
      await authorizeAttendanceSend(f.service, { userId: "handler-2", authMethod: "session" }, f.sessionId, [f.chat], "e2e-new-handler");

      const released = await changeAttendanceForPrincipal(f.service, { userId: "handler-2", authMethod: "session" }, {
        sessionId: f.sessionId, jid: f.chat, type: "release", expectedVersion: 2, idempotencyKey: "e2e-release-01",
      });
      assert.equal(released.ok, true);
      await clearAttendancePause(f.journal, f.sessionId, f.chat);
      await f.send("after-release-1", "Como funciona o preparo para colonoscopia após a liberação?");
      assert.equal(f.sent.length, 3);
      assert.equal(f.llmProviderCalls(), 2);
      assert.equal(f.sent.at(-1)?.text, "Para o preparo da colonoscopia, siga as orientações oficiais da clínica e confirme dúvidas com a recepção [1].");
    });

    await t.test("human takeover between response persistence and dispatch blocks transport", async t => {
      const f = await createStoreE2eFixture(t);
      f.setBeforeDispatch(async () => {
        const result = await changeAttendanceForPrincipal(f.service, ownerPrincipal, {
          sessionId: f.sessionId, jid: f.chat, type: "assume", expectedVersion: 0, idempotencyKey: "e2e-race-assume-01",
        });
        assert.equal(result.ok, true);
      });
      await f.send("race-1", "Pergunta concorrente sintética.");
      assert.equal(f.events.includes("persist_outgoing"), true);
      assert.equal(f.sent.length, 0);
    });

    await t.test("same-chat messages serialize and separate sessions do not share receipts or conversations", async t => {
      const f = await createStoreE2eFixture(t);
      await Promise.all([
        f.send("concurrent-1", "Como funciona o preparo para colonoscopia?"),
        f.send("concurrent-2", "Qual é o preparo aprovado para colonoscopia?"),
      ]);
      assert.equal(f.maximumConcurrentGenerations(), 1);
      assert.equal(f.sent.length, 2);

      const other = await createStoreE2eFixture(t, {
        sessionId: "demo-ai-store-e2e-second",
        internalSessionId: "e2e-internal-session-second",
        journalRoot: f.journalRoot,
      });
      await other.send("concurrent-1", "Como funciona o preparo para colonoscopia?");
      assert.equal(other.sent.length, 1);
      assert.notEqual([...f.conversations.keys()][0], [...other.conversations.keys()][0]);
      assert.equal(f.messages.has(`${other.internalSessionId}:concurrent-1`), false);
    });
  });

  await t.test("simulated AI-to-human-to-release flow uses the attendance command handler", async t => {
    const { service } = createHarness();
    const journalRoot = await mkdtemp(path.join(os.tmpdir(), "whatzap-attendance-flow-"));
    t.after(async () => rm(journalRoot, { recursive: true, force: true }));
    const journal = new ResponseJournal(journalRoot, "synthetic-attendance-flow-secret");
    const transported: unknown[] = [];
    let messageNumber = 0;
    const dependencies: ResponseDependencies = {
      journal,
      enabled: () => true,
      settings: async () => ({ enabled: true, testOnly: true, allowedJids: [remoteJid], humanChats: [] }),
      command: async () => {},
      commandPrefix: "#",
      autoReply: async () => false,
      welcome: async () => null,
      generate: async () => "Synthetic automated reply",
      persistResponse: async () => {},
      send: async (payload, outgoingId) => {
        transported.push(payload);
        return { kind: "sent", id: outgoingId };
      },
      result: async () => {},
      audit: () => {},
      humanActive: () => attendanceBlocksAutomation(service, ownerPrincipal, session.externalId, remoteJid),
    };
    const receive = (text: string) => coordinateResponse({
      sessionId: "demo-ai-attendance-flow",
      ownerId: ownerPrincipal.userId,
      chat: remoteJid,
      messageId: `incoming-${++messageNumber}`,
      text,
      fromMe: false,
      persisted: true,
      notify: true,
      connected: true,
      trustedPhone: remoteJid.split("@")[0],
    }, dependencies);

    assert.equal(await receive("Initial synthetic question"), "llm");
    assert.equal(transported.length, 1);

    const assumed = await changeAttendanceForPrincipal(service, ownerPrincipal, {
      sessionId: session.externalId,
      jid: remoteJid,
      type: "assume",
      expectedVersion: 0,
      idempotencyKey: "flow-assume-0001",
    });
    assert.equal(assumed.ok, true);
    assert.equal(await receive("Question during human handling"), "human");
    assert.equal(transported.length, 1);

    const transferred = await changeAttendanceForPrincipal(service, ownerPrincipal, {
      sessionId: session.externalId,
      jid: remoteJid,
      type: "transfer",
      expectedVersion: 1,
      idempotencyKey: "flow-transfer-01",
      targetUserId: handlerPrincipal.userId,
    });
    assert.equal(transferred.ok, true);
    await assert.rejects(
      authorizeAttendanceSend(service, { userId: "handler-2", authMethod: "session" }, session.externalId, [remoteJid], "manual-denied-01"),
      /Attendance access denied/,
    );
    assert.equal(transported.length, 1);
    await authorizeAttendanceSend(service, handlerPrincipal, session.externalId, [remoteJid], "manual-send-0001");
    transported.push({ text: "Synthetic human reply" });

    await clearAttendancePause(journal, "demo-ai-attendance-flow", remoteJid);
    const released = await changeAttendanceForPrincipal(service, handlerPrincipal, {
      sessionId: session.externalId,
      jid: remoteJid,
      type: "release",
      expectedVersion: 2,
      idempotencyKey: "flow-release-0001",
    });
    assert.equal(released.ok, true);
    assert.equal(await receive("Question after release"), "llm");
    assert.equal(transported.length, 3);
  });

  await t.test("user deletion is blocked while the user is assigned to attendance", async () => {
    const repository = new FakeAttendanceRepository();
    repository.seedAttendance("HUMAN_ACTIVE", "handler-1", 1);
    const { service } = createHarness(repository);
    assert.deepEqual(await service.deleteUser(adminPrincipal, "handler-1"), {
      ok: false,
      error: "ASSIGNED_USER_MUST_BE_TRANSFERRED",
    });
  });

  await t.test("concurrent dispatch claims serialize to one winner", async () => {
    const { service } = createHarness();
    const results = await Promise.all([
      service.claimAutomatedDispatch({
        sessionExternalId: session.externalId,
        remoteJid,
        source: "AI",
        dispatchId: "dispatch-a",
        expectedVersion: 0,
        idempotencyKey: "ai-send-0001",
        occurredAt: timestamp,
      }),
      service.claimAutomatedDispatch({
        sessionExternalId: session.externalId,
        remoteJid,
        source: "AI",
        dispatchId: "dispatch-b",
        expectedVersion: 0,
        idempotencyKey: "ai-send-0002",
        occurredAt: timestamp,
      }),
    ]);
    assert.equal(results.filter((result) => result.ok).length, 1);
    assert.equal(
      results.filter(
        (result) => !result.ok && result.error === "DISPATCH_IN_PROGRESS",
      ).length,
      1,
    );
  });

  await t.test("unknown dispatch outcome pauses the conversation and blocks retry", async () => {
    const { service } = createHarness();
    const claimed = await service.claimAutomatedDispatch({
      sessionExternalId: session.externalId,
      remoteJid,
      source: "AI",
      dispatchId: "dispatch-unknown-1",
      expectedVersion: 0,
      idempotencyKey: "ai-send-unknown-1",
      occurredAt: timestamp,
    });
    assert.equal(claimed.ok, true);
    await service.markDispatchInFlight("dispatch-unknown-1", timestamp);
    const outcome = await service.recordDispatchOutcome(
      "dispatch-unknown-1",
      "UNKNOWN",
      timestamp,
    );
    assert.deepEqual(outcome, {
      ok: true,
      value: { status: "UNKNOWN", reviewRequired: true, duplicate: false },
    });
    const retry = await service.claimAutomatedDispatch({
      sessionExternalId: session.externalId,
      remoteJid,
      source: "AI",
      dispatchId: "dispatch-retry",
      expectedVersion: 1,
      idempotencyKey: "ai-send-retry-1",
      occurredAt: timestamp,
    });
    assert.deepEqual(retry, { ok: false, error: "DISPATCH_UNKNOWN_REVIEW" });
  });

  await t.test("scheduled occurrences remain suspended until an explicit decision", async () => {
    const repository = new FakeAttendanceRepository();
    repository.seedAttendance("HUMAN_ACTIVE", "handler-1", 1);
    const schedule = defaultSchedule("RECURRING");
    schedule.attendanceId = "attendance-1";
    schedule.status = "ELIGIBLE";
    repository.addSchedule(schedule);
    const { service } = createHarness(repository);
    assert.deepEqual(
      await service.evaluateScheduledOccurrence(schedule.scheduleId, timestamp),
      { ok: true, value: { decision: "SUSPENDED_HUMAN", due: true } },
    );
    await service.transition(
      {
        principal: handlerPrincipal,
        sessionExternalId: session.externalId,
        remoteJid,
        command: {
          type: "release",
          conversation: {
            id: schedule.jidHash,
            sessionId: session.id,
          },
          actorId: handlerPrincipal.userId,
          expectedVersion: 1,
          idempotencyKey: "release-handler-01",
        },
      },
      timestamp,
    );
    assert.deepEqual(
      await service.evaluateScheduledOccurrence(
        schedule.scheduleId,
        "2026-11-12T13:00:00.000Z",
      ),
      {
        ok: true,
        value: { decision: "SUSPENDED_HUMAN", due: true },
      },
    );
    assert.deepEqual(
      await service.resumeScheduledOccurrence({
        principal: ownerPrincipal,
        scheduleId: schedule.scheduleId,
        decision: "FUTURE_ONLY",
        now: "2026-11-12T13:00:00.000Z",
      }),
      { ok: true, value: { decision: "SKIP_BACKLOG" } },
    );
  });

  await t.test("a one-time schedule requires explicit send or discard", async () => {
    const repository = new FakeAttendanceRepository();
    repository.seedAttendance("HUMAN_ACTIVE", "handler-1", 1);
    const schedule = defaultSchedule("ONCE");
    schedule.attendanceId = "attendance-1";
    repository.addSchedule(schedule);
    const { service } = createHarness(repository);
    const check = await service.evaluateScheduledOccurrence(
      schedule.scheduleId,
      timestamp,
    );
    assert.deepEqual(check, {
      ok: true,
      value: { decision: "REQUIRES_RESUME", due: true },
    });
    assert.deepEqual(
      await service.resumeScheduledOccurrence({
        principal: apiKeyOwner,
        scheduleId: schedule.scheduleId,
        decision: "SEND_ONCE",
        now: timestamp,
      }),
      { ok: false, error: "FORBIDDEN" },
    );
    const resume = await service.resumeScheduledOccurrence({
      principal: ownerPrincipal,
      scheduleId: schedule.scheduleId,
      decision: "SEND_ONCE",
      now: timestamp,
    });
    assert.deepEqual(resume, {
      ok: true,
      value: { decision: "ELIGIBLE" },
    });
    const claimed = await service.claimAutomatedDispatch({
      sessionExternalId: session.externalId,
      remoteJid,
      source: "SCHEDULED",
      scheduleId: schedule.scheduleId,
      dispatchId: "dispatch-scheduled-1",
      expectedVersion: 1,
      idempotencyKey: "scheduled-send-1",
      occurredAt: timestamp,
    });
    assert.equal(claimed.ok, true);
  });

  await t.test("recurring claims atomically advance to a future occurrence", async () => {
    const repository = new FakeAttendanceRepository();
    repository.seedAttendance("AUTOMATED", null, 0);
    const schedule = defaultSchedule("RECURRING");
    schedule.attendanceId = "attendance-1";
    repository.addSchedule(schedule);
    const { service } = createHarness(repository);
    const claimed = await service.claimAutomatedDispatch({
      sessionExternalId: session.externalId,
      remoteJid,
      source: "SCHEDULED",
      scheduleId: schedule.scheduleId,
      dispatchId: "dispatch-recurring-1",
      expectedVersion: 0,
      idempotencyKey: "scheduled-recurring-1",
      occurredAt: timestamp,
      nextOccurrenceId: "occurrence-2",
      nextOccurrenceAt: "2026-11-14T12:00:00.000Z",
    });
    assert.equal(claimed.ok, true);
    await service.recordDispatchOutcome(
      "dispatch-recurring-1",
      "FAILED",
      timestamp,
    );
    const advanced = repository.snapshot.schedules.get(schedule.scheduleId);
    assert.equal(advanced?.occurrenceId, "occurrence-2");
    assert.equal(advanced?.dueAt, "2026-11-13T12:00:00.000Z");
    assert.equal(
      advanced?.nextOccurrenceAt,
      "2026-11-14T12:00:00.000Z",
    );
    assert.deepEqual(
      await service.claimAutomatedDispatch({
        sessionExternalId: session.externalId,
        remoteJid,
        source: "SCHEDULED",
        scheduleId: schedule.scheduleId,
        dispatchId: "dispatch-recurring-duplicate",
        expectedVersion: 0,
        idempotencyKey: "scheduled-recurring-duplicate",
        occurredAt: timestamp,
        nextOccurrenceId: "occurrence-3",
        nextOccurrenceAt: "2026-11-15T12:00:00.000Z",
      }),
      { ok: false, error: "INVALID_INPUT" },
    );
  });
});
