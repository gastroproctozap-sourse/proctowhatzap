import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { Prisma, PrismaClient as PrismaClientType } from "@prisma/client";
import {
  createAttendanceJidHash,
  createConversationHmac,
} from "../../src/modules/whatsapp/ai/attendance-domain";
import type { AttendanceCommand } from "../../src/modules/whatsapp/ai/attendance-domain";
import { AttendanceService } from "../../src/modules/whatsapp/ai/attendance-service";
import { getAttendanceHistoryKey } from "../../src/modules/whatsapp/ai/attendance-history-key";
import {
  AttendancePersistenceError,
  PrismaAttendanceRepository,
} from "../../src/modules/whatsapp/ai/prisma-attendance-repository";
import {
  assertLabIdentityRow,
  createLabPreflightError,
  disconnectAfterPreflightFailure,
  importPrismaClientSafely,
  resolveLabConfig,
  serializeLabIdentityRow,
} from "./attendance-prisma-lab-config.mjs";

type LabFixture = {
  owner: { id: string };
  admin: { id: string };
  handlerA: { id: string };
  handlerB: { id: string };
  reader: { id: string };
  session: { id: string; sessionId: string };
  suffix: string;
  accessCanHandle: {
    handlerA: boolean;
    handlerB: boolean;
    reader: boolean;
  };
};

type LabFixtureCleanup = {
  sessionDeleted: boolean;
  usersDeleted: number;
  usersPreserved: number;
  accessDeleted: number;
  attendanceDeleted: number;
  eventsDeleted: number;
  eventsPreserved: number;
};

type LabConversation = {
  remoteJid: string;
  jidHash: string;
  sessionId: string;
};

const runId = randomUUID().replaceAll("-", "");
const now = () => new Date().toISOString();
const LAB_HISTORY_KEY_ENV = "WA_AKG_LAB_SYNTHETIC_ATTENDANCE_HISTORY_KEY";
const HISTORY_KEY_VERSION_ENV = "WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION";
const HISTORY_KEY_PREFIX = "WA_AKG_ATTENDANCE_HISTORY_KEY_V";
let config: ReturnType<typeof resolveLabConfig>;
let client: PrismaClientType | undefined;
let fixture: LabFixture;
const fixtures: LabFixture[] = [];
let repository: PrismaAttendanceRepository;
let service: AttendanceService;
let historyKeyVersion: number | undefined;

function createService(): AttendanceService {
  return new AttendanceService({
    repository,
    historyKeyForSession: () => getAttendanceHistoryKey(process.env),
  });
}

function newConversation(sessionId = fixture.session.id): LabConversation {
  const remoteJid = `b3p9-${randomUUID().replaceAll("-", "")}@s.whatsapp.net`;
  return {
    remoteJid,
    jidHash: createAttendanceJidHash(remoteJid).toString("hex"),
    sessionId,
  };
}

function assumeCommand(
  conversation: LabConversation,
  actorId: string,
  idempotencyKey = `b3p9-${randomUUID()}`,
) {
  return {
    type: "assume" as const,
    conversation: { id: conversation.jidHash, sessionId: conversation.sessionId },
    actorId,
    expectedVersion: 0,
    idempotencyKey,
  };
}

async function connectAndVerifyIdentity() {
  let prismaModule: typeof import("@prisma/client");
  try {
    const isolatedClientUrl = process.env.WA_AKG_LAB_PRISMA_CLIENT_URL;
    if (
      typeof isolatedClientUrl !== "string" ||
      !isolatedClientUrl.startsWith("file:")
    ) {
      throw Object.assign(new Error("Isolated Prisma Client is required"), {
        code: "ISOLATED_PRISMA_CLIENT_REQUIRED",
      });
    }
    prismaModule = await importPrismaClientSafely(
      process.env,
      () => import(isolatedClientUrl),
    );
  } catch (error) {
    throw createLabPreflightError(error, "PRISMA_IMPORT_FAILED");
  }

  let next: PrismaClientType;
  try {
    next = new prismaModule.PrismaClient({
      datasources: { db: { url: config.databaseUrl } },
    });
  } catch (error) {
    throw createLabPreflightError(error, "PRISMA_CLIENT_INIT_FAILED");
  }

  try {
    await next.$connect();
  } catch (error) {
    throw await disconnectAfterPreflightFailure(
      error,
      () => next.$disconnect(),
      "CONNECTION_OR_AUTH_FAILED",
    );
  }

  try {
    const identity = await next.$queryRaw<
      Array<{
        databaseName: string | null;
        currentUser: string | null;
        serverPort: number | bigint | string;
      }>
    >`
      SELECT
        DATABASE() AS databaseName,
        CURRENT_USER() AS currentUser,
        @@port AS serverPort
    `;
    assertLabIdentityRow(identity[0]);
    console.info(
      `[PORTAO_A] PASS host=${config.host};identity=${serializeLabIdentityRow(identity[0])}`,
    );
    return next;
  } catch (error) {
    throw await disconnectAfterPreflightFailure(
      error,
      () => next.$disconnect(),
      "IDENTITY_QUERY_OR_CONVERSION_FAILED",
    );
  }
}

async function createFixture(suffix: string): Promise<LabFixture> {
  assert.ok(client, "LAB_CLIENT_NOT_CONNECTED");
  const email = (role: string) => `b3p9-${role}-${suffix}@invalid.test`;
  const created = await client.$transaction(async (tx) => {
    const owner = await tx.user.create({
      data: {
        email: email("owner"),
        password: "B3P9_SYNTHETIC_NON_LOGIN_FIXTURE",
        role: "OWNER",
      },
      select: { id: true },
    });
    const admin = await tx.user.create({
      data: {
        email: email("superadmin"),
        password: "B3P9_SYNTHETIC_NON_LOGIN_FIXTURE",
        role: "SUPERADMIN",
      },
      select: { id: true },
    });
    const handlerA = await tx.user.create({
      data: {
        email: email("handler-a"),
        password: "B3P9_SYNTHETIC_NON_LOGIN_FIXTURE",
        role: "STAFF",
      },
      select: { id: true },
    });
    const handlerB = await tx.user.create({
      data: {
        email: email("handler-b"),
        password: "B3P9_SYNTHETIC_NON_LOGIN_FIXTURE",
        role: "STAFF",
      },
      select: { id: true },
    });
    const reader = await tx.user.create({
      data: {
        email: email("reader"),
        password: "B3P9_SYNTHETIC_NON_LOGIN_FIXTURE",
        role: "STAFF",
      },
      select: { id: true },
    });
    const session = await tx.session.create({
      data: {
        userId: owner.id,
        name: `B3P9-${suffix}`,
        sessionId: `b3p9-${suffix}`,
        status: "CONNECTED",
      },
      select: { id: true, sessionId: true },
    });
    await tx.sessionAccess.createMany({
      data: [
        { sessionId: session.id, userId: handlerA.id, canHandle: true },
        { sessionId: session.id, userId: handlerB.id, canHandle: true },
        { sessionId: session.id, userId: reader.id, canHandle: false },
      ],
    });
    return { owner, admin, handlerA, handlerB, reader, session };
  });
  const fixtureRecord = {
    ...created,
    suffix,
    accessCanHandle: { handlerA: true, handlerB: true, reader: false },
  };
  fixtures.push(fixtureRecord);
  console.info(`[B3P9_FIXTURE] run=${suffix}; synthetic fixture created`);
  return fixtureRecord;
}

function fixtureCleanupError(code: string) {
  return Object.assign(
    new Error(`LAB_FIXTURE_CLEANUP_BLOCKED:${code}`),
    { code: `FIXTURE_${code}` },
  );
}

async function cleanupFixture(
  tx: Prisma.TransactionClient,
  fixtureRecord: LabFixture,
): Promise<LabFixtureCleanup> {
  const lockedSession = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM session
    WHERE id = ${fixtureRecord.session.id}
    FOR UPDATE
  `;
  if (lockedSession.length !== 1) {
    throw fixtureCleanupError("SESSION_OWNERSHIP_MISMATCH");
  }

  const userIds = [
    fixtureRecord.owner.id,
    fixtureRecord.admin.id,
    fixtureRecord.handlerA.id,
    fixtureRecord.handlerB.id,
    fixtureRecord.reader.id,
  ];
  const expectedEmails = new Map<string, string>([
    [fixtureRecord.owner.id, `b3p9-owner-${fixtureRecord.suffix}@invalid.test`],
    [
      fixtureRecord.admin.id,
      `b3p9-superadmin-${fixtureRecord.suffix}@invalid.test`,
    ],
    [
      fixtureRecord.handlerA.id,
      `b3p9-handler-a-${fixtureRecord.suffix}@invalid.test`,
    ],
    [
      fixtureRecord.handlerB.id,
      `b3p9-handler-b-${fixtureRecord.suffix}@invalid.test`,
    ],
    [fixtureRecord.reader.id, `b3p9-reader-${fixtureRecord.suffix}@invalid.test`],
  ]);
  const session = await tx.session.findUnique({
    where: { id: fixtureRecord.session.id },
    select: { id: true, sessionId: true, userId: true },
  });
  if (
    !session ||
    session.sessionId !== `b3p9-${fixtureRecord.suffix}` ||
    session.userId !== fixtureRecord.owner.id
  ) {
    throw fixtureCleanupError("SESSION_OWNERSHIP_MISMATCH");
  }

  const users = await tx.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, email: true },
  });
  if (
    users.length !== userIds.length ||
    users.some((user) => expectedEmails.get(user.id) !== user.email)
  ) {
    throw fixtureCleanupError("USER_OWNERSHIP_MISMATCH");
  }

  const expectedAccess = new Map<string, boolean>([
    [fixtureRecord.handlerA.id, fixtureRecord.accessCanHandle.handlerA],
    [fixtureRecord.handlerB.id, fixtureRecord.accessCanHandle.handlerB],
    [fixtureRecord.reader.id, fixtureRecord.accessCanHandle.reader],
  ]);
  const accesses = await tx.sessionAccess.findMany({
    where: { sessionId: session.id },
    select: { id: true, userId: true, canHandle: true },
  });
  if (
    accesses.length !== expectedAccess.size ||
    accesses.some(
      (access) => expectedAccess.get(access.userId) !== access.canHandle,
    )
  ) {
    throw fixtureCleanupError("SESSION_ACCESS_OWNERSHIP_MISMATCH");
  }

  const attendances = await tx.conversationAttendance.findMany({
    where: { sessionId: session.id },
    select: { id: true, remoteJid: true },
  });
  if (
    attendances.some(
      (attendance) => !attendance.remoteJid.startsWith("b3p9-"),
    )
  ) {
    throw fixtureCleanupError("ATTENDANCE_OWNERSHIP_MISMATCH");
  }

  const unrelatedSessionChildren = await Promise.all([
    tx.contact.count({ where: { sessionId: session.id } }),
    tx.message.count({ where: { sessionId: session.id } }),
    tx.group.count({ where: { sessionId: session.id } }),
    tx.autoReply.count({ where: { sessionId: session.id } }),
    tx.story.count({ where: { sessionId: session.id } }),
    tx.scheduledMessage.count({ where: { sessionId: session.id } }),
    tx.webhook.count({ where: { sessionId: session.id } }),
    tx.botConfig.count({ where: { sessionId: session.id } }),
    tx.authState.count({ where: { sessionId: session.sessionId } }),
  ]);
  if (unrelatedSessionChildren.some((count) => count > 0)) {
    throw fixtureCleanupError("UNEXPECTED_SESSION_CHILDREN");
  }

  const attendanceIds = attendances.map((attendance) => attendance.id);
  const attendanceIdSet = new Set(attendanceIds);
  const eventRows = await tx.conversationEvent.findMany({
    where: { sessionIdSnapshot: session.id },
    select: {
      id: true,
      attendanceId: true,
      sessionOwnerIdSnapshot: true,
    },
  });
  const ownedEvents = eventRows.filter(
    (event) =>
      attendanceIdSet.has(event.attendanceId) &&
      event.sessionOwnerIdSnapshot === fixtureRecord.owner.id,
  );
  if (ownedEvents.length !== eventRows.length) {
    throw fixtureCleanupError("UNOWNED_HISTORY_PRESENT");
  }
  const eventIds = ownedEvents.map((event) => event.id);
  const eventDelete = eventIds.length
    ? await tx.conversationEvent.deleteMany({ where: { id: { in: eventIds } } })
    : { count: 0 };
  if (eventDelete.count !== eventIds.length) {
    throw fixtureCleanupError("EVENT_CLEANUP_COUNT_MISMATCH");
  }

  const attendanceDelete = attendanceIds.length
    ? await tx.conversationAttendance.deleteMany({
        where: { id: { in: attendanceIds } },
      })
    : { count: 0 };
  if (attendanceDelete.count !== attendanceIds.length) {
    throw fixtureCleanupError("ATTENDANCE_CLEANUP_COUNT_MISMATCH");
  }

  const accessIds = accesses.map((access) => access.id);
  const accessDelete = accessIds.length
    ? await tx.sessionAccess.deleteMany({ where: { id: { in: accessIds } } })
    : { count: 0 };
  if (accessDelete.count !== accessIds.length) {
    throw fixtureCleanupError("SESSION_ACCESS_CLEANUP_COUNT_MISMATCH");
  }

  const sessionDelete = await tx.session.deleteMany({
    where: {
      id: session.id,
      sessionId: session.sessionId,
      userId: fixtureRecord.owner.id,
    },
  });
  if (sessionDelete.count !== 1) {
    throw fixtureCleanupError("SESSION_CLEANUP_COUNT_MISMATCH");
  }

  const remainingUserDependencies = await Promise.all([
    tx.session.count({ where: { userId: { in: userIds } } }),
    tx.webhook.count({ where: { userId: { in: userIds } } }),
    tx.notification.count({ where: { userId: { in: userIds } } }),
    tx.sessionAccess.count({ where: { userId: { in: userIds } } }),
    tx.conversationAttendance.count({
      where: { assignedUserId: { in: userIds } },
    }),
  ]);
  const eventsPreserved = eventRows.length - eventDelete.count;
  const usersPreserved =
    remainingUserDependencies.some((count) => count > 0) || eventsPreserved > 0
      ? userIds.length
      : 0;
  let usersDeleted = 0;
  if (usersPreserved === 0) {
    const userDelete = await tx.user.deleteMany({
      where: {
        id: { in: userIds },
        email: { in: [...expectedEmails.values()] },
      },
    });
    if (userDelete.count !== userIds.length) {
      throw fixtureCleanupError("USER_CLEANUP_COUNT_MISMATCH");
    }
    usersDeleted = userDelete.count;
  }

  return {
    sessionDeleted: true,
    usersDeleted,
    usersPreserved,
    accessDeleted: accessDelete.count,
    attendanceDeleted: attendanceDelete.count,
    eventsDeleted: eventDelete.count,
    eventsPreserved,
  };
}

before(async () => {
  console.info(`[B3P12_RUN] id=${runId}`);
  config = resolveLabConfig(process.env, { requireRunner: true });
  client = await connectAndVerifyIdentity();
  const syntheticKey = process.env[LAB_HISTORY_KEY_ENV];
  if (typeof syntheticKey !== "string") {
    throw Object.assign(new Error("LAB_SYNTHETIC_HISTORY_KEY_REQUIRED"), {
      code: "SYNTHETIC_HISTORY_KEY_REQUIRED",
    });
  }
  const keyBytes = Buffer.from(syntheticKey, "base64");
  if (keyBytes.byteLength < 32 || keyBytes.toString("base64") !== syntheticKey) {
    throw Object.assign(new Error("LAB_SYNTHETIC_HISTORY_KEY_INVALID"), {
      code: "SYNTHETIC_HISTORY_KEY_INVALID",
    });
  }
  const latestHistory = await client.conversationEvent.aggregate({
    _max: { conversationHashKeyVersion: true },
  });
  const nextVersion = (latestHistory._max.conversationHashKeyVersion ?? 0) + 1;
  if (!Number.isSafeInteger(nextVersion) || nextVersion > 2_147_483_647) {
    throw Object.assign(new Error("LAB_HISTORY_KEY_VERSION_EXHAUSTED"), {
      code: "HISTORY_KEY_VERSION_EXHAUSTED",
    });
  }
  historyKeyVersion = nextVersion;
  process.env[HISTORY_KEY_VERSION_ENV] = String(nextVersion);
  process.env[`${HISTORY_KEY_PREFIX}${nextVersion}`] = syntheticKey;
  console.info(
    `[B3P14_HISTORY_KEY] run=${runId};version=${nextVersion};bytes=${keyBytes.byteLength};material=redacted`,
  );
  repository = new PrismaAttendanceRepository(client);
  service = createService();
  fixture = await createFixture(runId);
});

after(async () => {
  if (!client) return;
  const cleanupResults: LabFixtureCleanup[] = [];
  let cleanupFailure: Error | undefined;
  try {
    for (const fixtureRecord of [...fixtures].reverse()) {
      try {
        cleanupResults.push(
          await client.$transaction(
            (tx) => cleanupFixture(tx, fixtureRecord),
            { timeout: 30_000 },
          ),
        );
      } catch (error) {
        cleanupFailure = createLabPreflightError(
          error,
          "FIXTURE_CLEANUP_FAILED",
        );
        break;
      }
    }
  } catch (error) {
    cleanupFailure = createLabPreflightError(error, "FIXTURE_CLEANUP_FAILED");
  }

  const total = (key: keyof LabFixtureCleanup) =>
    cleanupResults.reduce((sum, result) => sum + Number(result[key]), 0);
  console.info(
    `[B3P12_CLEANUP] run=${runId};fixtures=${fixtures.length};sessions_deleted=${total("sessionDeleted")};users_deleted=${total("usersDeleted")};users_preserved=${total("usersPreserved")};session_access_deleted=${total("accessDeleted")};attendances_deleted=${total("attendanceDeleted")};events_deleted=${total("eventsDeleted")};events_preserved=${total("eventsPreserved")};cleanup=${cleanupFailure ? "FAIL" : "PASS"}`,
  );

  try {
    await client.$disconnect();
  } catch (error) {
    const disconnectFailure = createLabPreflightError(
      error,
      "DISCONNECT_FAILED",
    );
    if (cleanupFailure) {
      throw new Error(`${cleanupFailure.message};${disconnectFailure.message}`);
    }
    throw disconnectFailure;
  }
  if (historyKeyVersion !== undefined) {
    delete process.env[HISTORY_KEY_VERSION_ENV];
    delete process.env[`${HISTORY_KEY_PREFIX}${historyKeyVersion}`];
  }
  if (cleanupFailure) throw cleanupFailure;
});

test("commits attendance and event and replays the durable receipt after reconnect", async () => {
  const conversation = newConversation();
  const command = assumeCommand(conversation, fixture.owner.id);
  const input = {
    principal: { userId: fixture.owner.id, authMethod: "session" as const },
    sessionExternalId: fixture.session.sessionId,
    remoteJid: conversation.remoteJid,
    command,
  };
  const occurredAt = now();
  const first = await service.transition(input, occurredAt);

  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.value.attendance.state, "HUMAN_ACTIVE");

  const persistedAttendance = await client!.conversationAttendance.findUnique({
    where: {
      sessionId_jidHash: {
        sessionId: fixture.session.id,
        jidHash: Buffer.from(conversation.jidHash, "hex"),
      },
    },
  });
  assert.equal(persistedAttendance?.state, "HUMAN_ACTIVE");
  assert.equal(persistedAttendance?.version, BigInt(1));
  assert.ok(persistedAttendance?.jidHash instanceof Uint8Array);
  assert.equal(persistedAttendance?.jidHash.byteLength, 32);
  assert.equal(
    await client!.conversationEvent.count({
      where: {
        attendanceId: persistedAttendance!.id,
        idempotencyKey: command.idempotencyKey,
      },
    }),
    1,
  );

  await client!.$disconnect();
  client = await connectAndVerifyIdentity();
  repository = new PrismaAttendanceRepository(client);
  service = createService();

  const replay = await service.transition(input, occurredAt);
  assert.equal(replay.ok, true);
  if (replay.ok) {
    assert.equal(replay.value.duplicate, true);
    assert.equal(replay.value.attendance.version, 1);
    assert.equal(replay.value.event.idempotencyKey, command.idempotencyKey);
  }
  const conflictingReplay = await service.transition(
    {
      ...input,
      command: {
        type: "release",
        conversation: command.conversation,
        actorId: fixture.owner.id,
        expectedVersion: 1,
        idempotencyKey: command.idempotencyKey,
      },
    },
    occurredAt,
  );
  assert.deepEqual(conflictingReplay, {
    ok: false,
    error: "IDEMPOTENCY_CONFLICT",
  });
});

test("rolls back a state CAS when the unique audit event write fails", async () => {
  const conversation = newConversation();
  const attendance = await repository.transaction((tx) =>
    tx.getOrCreateAttendance({
      sessionId: conversation.sessionId,
      remoteJid: conversation.remoteJid,
      jidHash: conversation.jidHash,
    }),
  );
  const idempotencyKey = `b3p9-${randomUUID()}`;
  const event = {
    attendanceIdSnapshot: attendance.id,
    sessionIdSnapshot: fixture.session.id,
    sessionOwnerIdSnapshot: fixture.owner.id,
    conversationHash: createConversationHmac({
      sessionId: fixture.session.id,
      remoteJid: conversation.remoteJid,
      key: getAttendanceHistoryKey(process.env).key,
      keyVersion: historyKeyVersion!,
    }),
    conversationHashKeyVersion: historyKeyVersion!,
    type: "LEGACY_IMPORTED" as const,
    actorType: "EXTERNAL" as const,
    actorId: null,
    previousState: null,
    state: "AUTOMATED" as const,
    previousAssigneeId: null,
    assigneeId: null,
    version: 0,
    idempotencyKey,
    commandSignature: "synthetic-rollback-probe",
    occurredAt: now(),
  };
  await repository.transaction((tx) =>
    tx.appendAttendanceEvent({ attendanceId: attendance.id, event }),
  );

  await assert.rejects(
    repository.transaction(async (tx) => {
      const saved = await tx.saveAttendance(attendance.id, BigInt(0), {
        conversation: { id: conversation.jidHash, sessionId: conversation.sessionId },
        state: "HUMAN_ACTIVE",
        assignedUserId: fixture.owner.id,
        version: 1,
      });
      assert.equal(saved, true);
      await tx.appendAttendanceEvent({ attendanceId: attendance.id, event });
    }),
    (error: unknown) =>
      error instanceof AttendancePersistenceError &&
      error.code === "UNIQUE_CONFLICT",
  );

  const afterFailure = await client!.conversationAttendance.findUnique({
    where: { id: attendance.id },
  });
  assert.equal(afterFailure?.state, "AUTOMATED");
  assert.equal(afterFailure?.version, BigInt(0));
  assert.equal(
    await client!.conversationEvent.count({
      where: { attendanceId: attendance.id, idempotencyKey },
    }),
    1,
  );
});

test("uses a real version CAS under concurrent updates", async () => {
  const conversation = newConversation();
  const attendance = await repository.transaction((tx) =>
    tx.getOrCreateAttendance({
      sessionId: conversation.sessionId,
      remoteJid: conversation.remoteJid,
      jidHash: conversation.jidHash,
    }),
  );
  const update = (assignedUserId: string) =>
    repository.transaction((tx) =>
      tx.saveAttendance(attendance.id, BigInt(0), {
        conversation: { id: conversation.jidHash, sessionId: conversation.sessionId },
        state: "HUMAN_ACTIVE",
        assignedUserId,
        version: 1,
      }),
    );

  const results = await Promise.all([
    update(fixture.owner.id),
    update(fixture.handlerA.id),
  ]);
  assert.deepEqual(results.sort(), [false, true]);
  const persisted = await client!.conversationAttendance.findUnique({
    where: { id: attendance.id },
  });
  assert.equal(persisted?.version, BigInt(1));
  assert.equal(persisted?.state, "HUMAN_ACTIVE");
});

test("serializes two agents attempting to assume the same conversation", async () => {
  const conversation = newConversation();
  const occurredAt = now();
  const commandA = assumeCommand(conversation, fixture.handlerA.id);
  const commandB = assumeCommand(conversation, fixture.handlerB.id);
  const input = (userId: string, command: ReturnType<typeof assumeCommand>) => ({
    principal: { userId, authMethod: "session" as const },
    sessionExternalId: fixture.session.sessionId,
    remoteJid: conversation.remoteJid,
    command,
  });

  const results = await Promise.all([
    service.transition(input(fixture.handlerA.id, commandA), occurredAt),
    service.transition(input(fixture.handlerB.id, commandB), occurredAt),
  ]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  const rejected = results.find((result) => !result.ok);
  assert.deepEqual(rejected, { ok: false, error: "VERSION_CONFLICT" });

  const persisted = await client!.conversationAttendance.findUnique({
    where: {
      sessionId_jidHash: {
        sessionId: fixture.session.id,
        jidHash: Buffer.from(conversation.jidHash, "hex"),
      },
    },
  });
  assert.equal(persisted?.state, "HUMAN_ACTIVE");
  assert.ok([fixture.handlerA.id, fixture.handlerB.id].includes(persisted!.assignedUserId!));
  assert.equal(
    await client!.conversationEvent.count({
      where: { attendanceId: persisted!.id },
    }),
    1,
  );
});

test("serializes concurrent transfers with a real service-level version check", async () => {
  const conversation = newConversation();
  const assumed = await service.transition(
    {
      principal: { userId: fixture.handlerA.id, authMethod: "session" },
      sessionExternalId: fixture.session.sessionId,
      remoteJid: conversation.remoteJid,
      command: assumeCommand(conversation, fixture.handlerA.id),
    },
    now(),
  );
  assert.equal(assumed.ok, true);
  if (!assumed.ok) return;

  const transfer = (targetUserId: string) => {
    const command = {
      type: "transfer" as const,
      conversation: {
        id: conversation.jidHash,
        sessionId: conversation.sessionId,
      },
      actorId: fixture.handlerA.id,
      targetUserId,
      expectedVersion: 1,
      idempotencyKey: `b3p9-${randomUUID()}`,
    };
    return service.transition(
      {
        principal: { userId: fixture.handlerA.id, authMethod: "session" },
        sessionExternalId: fixture.session.sessionId,
        remoteJid: conversation.remoteJid,
        command,
      },
      now(),
    );
  };
  const results = await Promise.all([
    transfer(fixture.handlerB.id),
    transfer(fixture.owner.id),
  ]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.deepEqual(
    results.filter((result) => !result.ok),
    [{ ok: false, error: "VERSION_CONFLICT" }],
  );

  const persisted = await client!.conversationAttendance.findUnique({
    where: {
      sessionId_jidHash: {
        sessionId: fixture.session.id,
        jidHash: Buffer.from(conversation.jidHash, "hex"),
      },
    },
  });
  assert.equal(persisted?.state, "HUMAN_ACTIVE");
  assert.equal(persisted?.version, BigInt(2));
  assert.ok(
    [fixture.handlerB.id, fixture.owner.id].includes(
      persisted?.assignedUserId ?? "",
    ),
  );
  assert.equal(
    await client!.conversationEvent.count({
      where: { attendanceId: persisted!.id },
    }),
    2,
  );
});

test("enforces attendance foreign keys for sessions and assignees", async () => {
  const missingSessionConversation = newConversation(`missing-${runId}`);
  await assert.rejects(
    repository.transaction((tx) =>
      tx.getOrCreateAttendance({
        sessionId: missingSessionConversation.sessionId,
        remoteJid: missingSessionConversation.remoteJid,
        jidHash: missingSessionConversation.jidHash,
      }),
    ),
    (error: unknown) =>
      error instanceof AttendancePersistenceError &&
      error.code === "FOREIGN_KEY_CONFLICT",
  );

  const conversation = newConversation();
  const attendance = await repository.transaction((tx) =>
    tx.getOrCreateAttendance({
      sessionId: conversation.sessionId,
      remoteJid: conversation.remoteJid,
      jidHash: conversation.jidHash,
    }),
  );
  await assert.rejects(
    repository.transaction((tx) =>
      tx.saveAttendance(attendance.id, BigInt(0), {
        conversation: { id: conversation.jidHash, sessionId: conversation.sessionId },
        state: "HUMAN_ACTIVE",
        assignedUserId: `missing-user-${runId}`,
        version: 1,
      }),
    ),
    (error: unknown) =>
      error instanceof AttendancePersistenceError &&
      error.code === "FOREIGN_KEY_CONFLICT",
  );
  const unchanged = await client!.conversationAttendance.findUnique({
    where: { id: attendance.id },
  });
  assert.equal(unchanged?.state, "AUTOMATED");
  assert.equal(unchanged?.version, BigInt(0));
});

test("denies canHandle=false, unassigned sending, and API-key mutations", async () => {
  const deniedConversation = newConversation();
  const denied = await service.transition(
    {
      principal: { userId: fixture.reader.id, authMethod: "session" },
      sessionExternalId: fixture.session.sessionId,
      remoteJid: deniedConversation.remoteJid,
      command: assumeCommand(deniedConversation, fixture.reader.id),
    },
    now(),
  );
  assert.deepEqual(denied, { ok: false, error: "FORBIDDEN" });
  const deniedRead = await service.getAttendance(
    { userId: fixture.reader.id, authMethod: "session" },
    fixture.session.sessionId,
    deniedConversation.remoteJid,
  );
  assert.deepEqual(deniedRead, { ok: false, error: "FORBIDDEN" });

  const apiKeyConversation = newConversation();
  const apiKeyDenied = await service.transition(
    {
      principal: { userId: fixture.owner.id, authMethod: "apiKey" },
      sessionExternalId: fixture.session.sessionId,
      remoteJid: apiKeyConversation.remoteJid,
      command: assumeCommand(apiKeyConversation, fixture.owner.id),
    },
    now(),
  );
  assert.deepEqual(apiKeyDenied, { ok: false, error: "FORBIDDEN" });

  const ownerConversation = newConversation();
  const ownerAssumed = await service.transition(
    {
      principal: { userId: fixture.owner.id, authMethod: "session" },
      sessionExternalId: fixture.session.sessionId,
      remoteJid: ownerConversation.remoteJid,
      command: assumeCommand(ownerConversation, fixture.owner.id),
    },
    now(),
  );
  assert.equal(ownerAssumed.ok, true);
  if (!ownerAssumed.ok) return;
  const unassignedTransition = await service.transition(
    {
      principal: { userId: fixture.handlerA.id, authMethod: "session" },
      sessionExternalId: fixture.session.sessionId,
      remoteJid: ownerConversation.remoteJid,
      command: {
        type: "release",
        conversation: {
          id: ownerConversation.jidHash,
          sessionId: ownerConversation.sessionId,
        },
        actorId: fixture.handlerA.id,
        expectedVersion: 1,
        idempotencyKey: `b3p9-${randomUUID()}`,
      },
    },
    now(),
  );
  assert.deepEqual(unassignedTransition, {
    ok: false,
    error: "FORBIDDEN",
  });
  const unassignedSend = await service.authorizeDashboardSend(
    { userId: fixture.handlerA.id, authMethod: "session" },
    fixture.session.sessionId,
    ownerConversation.remoteJid,
  );
  assert.deepEqual(unassignedSend, { ok: true, value: { allowed: false } });

  const absent = await client!.conversationAttendance.count({
    where: {
      sessionId: fixture.session.id,
      jidHash: Buffer.from(deniedConversation.jidHash, "hex"),
    },
  });
  assert.equal(absent, 0);
});

test("stores only the HMAC conversation snapshot in audit history", async () => {
  const conversation = newConversation();
  const result = await service.recordExternalIntervention({
    sessionExternalId: fixture.session.sessionId,
    remoteJid: conversation.remoteJid,
    source: "WHATSAPP_FROM_ME",
    sourceId: `b3p9-${randomUUID()}`,
    occurredAt: now(),
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const row = await client!.conversationEvent.findFirst({
    where: { attendanceId: result.value.event.attendanceIdSnapshot },
  });
  assert.ok(row);
  assert.equal(row.conversationHash.byteLength, 32);
  assert.equal(row.conversationHashKeyVersion, historyKeyVersion);
  assert.deepEqual(
    row.conversationHash,
    createConversationHmac({
      sessionId: fixture.session.id,
      remoteJid: conversation.remoteJid,
      key: getAttendanceHistoryKey(process.env, row.conversationHashKeyVersion).key,
      keyVersion: row.conversationHashKeyVersion,
    }),
  );
  const serializedRow = JSON.stringify(row, (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  );
  assert.equal(serializedRow.includes(conversation.remoteJid), false);
  assert.equal(serializedRow.includes("clinical-sentinel"), false);
});

test("persists assume, transfer, release, idempotency, and role-based reads", async () => {
  const conversation = newConversation();
  const principal = (userId: string) => ({
    userId,
    authMethod: "session" as const,
  });
  const input = (actorId: string, command: AttendanceCommand) => ({
    principal: principal(actorId),
    sessionExternalId: fixture.session.sessionId,
    remoteJid: conversation.remoteJid,
    command,
  });
  const assumed = await service.transition(
    input(fixture.handlerA.id, assumeCommand(conversation, fixture.handlerA.id)),
    now(),
  );
  assert.equal(assumed.ok, true);
  if (!assumed.ok) return;
  assert.equal(assumed.value.attendance.version, 1);
  assert.equal(assumed.value.attendance.assignedUserId, fixture.handlerA.id);

  const adminRead = await service.getAttendance(
    principal(fixture.admin.id),
    fixture.session.sessionId,
    conversation.remoteJid,
  );
  assert.equal(adminRead.ok, true);
  if (adminRead.ok) assert.equal(adminRead.value.state, "HUMAN_ACTIVE");

  const transferCommand = {
    type: "transfer" as const,
    conversation: { id: conversation.jidHash, sessionId: conversation.sessionId },
    actorId: fixture.handlerA.id,
    targetUserId: fixture.handlerB.id,
    expectedVersion: 1,
    idempotencyKey: `b3p9-${randomUUID()}`,
  };
  const transferred = await service.transition(
    input(fixture.handlerA.id, transferCommand),
    now(),
  );
  assert.equal(transferred.ok, true);
  if (!transferred.ok) return;
  assert.equal(transferred.value.attendance.version, 2);
  assert.equal(transferred.value.attendance.assignedUserId, fixture.handlerB.id);

  const formerHandlerRead = await service.getAttendance(
    principal(fixture.handlerA.id),
    fixture.session.sessionId,
    conversation.remoteJid,
  );
  assert.deepEqual(formerHandlerRead, { ok: false, error: "FORBIDDEN" });

  const releaseCommand = {
    type: "release" as const,
    conversation: { id: conversation.jidHash, sessionId: conversation.sessionId },
    actorId: fixture.handlerB.id,
    expectedVersion: 2,
    idempotencyKey: `b3p9-${randomUUID()}`,
  };
  const releaseInput = input(fixture.handlerB.id, releaseCommand);
  const released = await service.transition(releaseInput, now());
  assert.equal(released.ok, true);
  if (!released.ok) return;
  assert.equal(released.value.attendance.state, "AUTOMATED");
  assert.equal(released.value.attendance.assignedUserId, null);
  assert.equal(released.value.attendance.version, 3);

  const replay = await service.transition(releaseInput, now());
  assert.equal(replay.ok, true);
  if (replay.ok) assert.equal(replay.value.duplicate, true);

  const persisted = await client!.conversationAttendance.findUnique({
    where: {
      sessionId_jidHash: {
        sessionId: fixture.session.id,
        jidHash: Buffer.from(conversation.jidHash, "hex"),
      },
    },
  });
  assert.equal(persisted?.state, "AUTOMATED");
  assert.equal(persisted?.assignedUserId, null);
  assert.equal(persisted?.version, BigInt(3));
  const events = await client!.conversationEvent.findMany({
    where: { attendanceId: persisted!.id },
  });
  assert.deepEqual(
    events.map((event) => event.type).sort(),
    ["ASSUMED", "RELEASED", "TRANSFERRED"],
  );
  assert.ok(
    events.every(
      (event) =>
        event.conversationHashKeyVersion === historyKeyVersion &&
        Buffer.from(event.conversationHash).equals(
          createConversationHmac({
            sessionId: fixture.session.id,
            remoteJid: conversation.remoteJid,
            key: getAttendanceHistoryKey(
              process.env,
              event.conversationHashKeyVersion,
            ).key,
            keyVersion: event.conversationHashKeyVersion,
          }),
        ),
    ),
  );
});

test("handlers can read only assigned attendance without implicit writes", async () => {
  const isolated = await createFixture(`read-${runId}`);
  const isolatedService = createService();
  const handlerAPrincipal = {
    userId: isolated.handlerA.id,
    authMethod: "session" as const,
  };
  const handlerBPrincipal = {
    userId: isolated.handlerB.id,
    authMethod: "session" as const,
  };
  const conversation = newConversation(isolated.session.id);
  const assumed = await isolatedService.transition(
    {
      principal: handlerAPrincipal,
      sessionExternalId: isolated.session.sessionId,
      remoteJid: conversation.remoteJid,
      command: assumeCommand(conversation, isolated.handlerA.id),
    },
    now(),
  );
  assert.equal(assumed.ok, true);
  if (!assumed.ok) return;

  const assignedRead = await isolatedService.getAttendance(
    handlerAPrincipal,
    isolated.session.sessionId,
    conversation.remoteJid,
  );
  assert.equal(assignedRead.ok, true);
  if (assignedRead.ok) {
    assert.equal(assignedRead.value.state, "HUMAN_ACTIVE");
    assert.equal(assignedRead.value.assignedUserId, isolated.handlerA.id);
  }

  const attendanceId = assumed.value.event.attendanceIdSnapshot;
  assert.equal(
    await client!.conversationAttendance.count({
      where: { id: attendanceId },
    }),
    1,
  );
  assert.equal(
    await client!.conversationEvent.count({
      where: { attendanceId },
    }),
    1,
  );

  const unassignedRead = await isolatedService.getAttendance(
    handlerBPrincipal,
    isolated.session.sessionId,
    conversation.remoteJid,
  );
  assert.deepEqual(unassignedRead, { ok: false, error: "FORBIDDEN" });

  const revoked = await client!.sessionAccess.updateMany({
    where: {
      sessionId: isolated.session.id,
      userId: isolated.handlerA.id,
    },
    data: { canHandle: false },
  });
  assert.equal(revoked.count, 1);
  isolated.accessCanHandle.handlerA = false;
  const revokedRead = await isolatedService.getAttendance(
    handlerAPrincipal,
    isolated.session.sessionId,
    conversation.remoteJid,
  );
  assert.deepEqual(revokedRead, { ok: false, error: "FORBIDDEN" });
  const revokedTransition = await isolatedService.transition(
    {
      principal: handlerAPrincipal,
      sessionExternalId: isolated.session.sessionId,
      remoteJid: conversation.remoteJid,
      command: {
        type: "release",
        conversation: {
          id: conversation.jidHash,
          sessionId: conversation.sessionId,
        },
        actorId: isolated.handlerA.id,
        expectedVersion: 1,
        idempotencyKey: `b3p9-${randomUUID()}`,
      },
    },
    now(),
  );
  assert.deepEqual(revokedTransition, { ok: false, error: "FORBIDDEN" });
  const revokedSend = await isolatedService.authorizeDashboardSend(
    handlerAPrincipal,
    isolated.session.sessionId,
    conversation.remoteJid,
  );
  assert.deepEqual(revokedSend, { ok: false, error: "FORBIDDEN" });

  const absentConversation = newConversation(isolated.session.id);
  const attendanceCountBeforeAbsentRead =
    await client!.conversationAttendance.count({
      where: { sessionId: isolated.session.id },
    });
  const eventCountBeforeAbsentRead = await client!.conversationEvent.count({
    where: { sessionIdSnapshot: isolated.session.id },
  });
  const absentRead = await isolatedService.getAttendance(
    handlerBPrincipal,
    isolated.session.sessionId,
    absentConversation.remoteJid,
  );
  assert.deepEqual(absentRead, { ok: false, error: "FORBIDDEN" });
  assert.equal(
    await client!.conversationAttendance.count({
      where: {
        sessionId: isolated.session.id,
        jidHash: Buffer.from(absentConversation.jidHash, "hex"),
      },
    }),
    0,
  );
  assert.equal(
    await client!.conversationAttendance.count({
      where: { sessionId: isolated.session.id },
    }),
    attendanceCountBeforeAbsentRead,
  );
  assert.equal(
    await client!.conversationEvent.count({
      where: { sessionIdSnapshot: isolated.session.id },
    }),
    eventCountBeforeAbsentRead,
  );
  assert.equal(
    await client!.conversationEvent.count({
      where: { attendanceId },
    }),
    1,
  );
});

test(
  "deletes only a synthetic Session and retains its detached history",
  {
    skip:
      process.env.WA_AKG_ALLOW_LAB_SESSION_DELETE_TESTS === "true"
        ? false
        : "Requires separate approval for the destructive Session-deletion scenario.",
  },
  async () => {
    const isolated = await createFixture(`delete-${runId}`);
    const deleteService = createService();
    const conversation = newConversation(isolated.session.id);
    const intervention = await deleteService.recordExternalIntervention({
      sessionExternalId: isolated.session.sessionId,
      remoteJid: conversation.remoteJid,
      source: "WHATSAPP_FROM_ME",
      sourceId: `b3p9-delete-${randomUUID()}`,
      occurredAt: now(),
    });
    assert.equal(intervention.ok, true);
    const started = await deleteService.beginSessionDeletion(
      { userId: isolated.owner.id, authMethod: "session" },
      isolated.session.sessionId,
    );
    assert.equal(started.ok, true);
    const deleted = await deleteService.finalizeSessionDeletion(
      { userId: isolated.owner.id, authMethod: "session" },
      isolated.session.sessionId,
      now(),
    );
    assert.deepEqual(deleted, { ok: true, value: { deleted: true } });
    const history = await deleteService.getHistoricalEvents(
      { userId: isolated.owner.id, authMethod: "session" },
      isolated.session.id,
    );
    assert.equal(history.ok, true);
    if (history.ok) {
      assert.ok(history.value.events.some((event) => event.type === "SESSION_DELETED"));
    }
    assert.equal(
      await client!.session.findUnique({ where: { id: isolated.session.id } }),
      null,
    );
  },
);

test.todo("interrupted connections need a controlled MySQL fault injector");
test.todo("transaction timeout needs a deterministic lock-timeout fixture");
test.todo("unknown commit outcome needs a post-commit connection fault injector");
