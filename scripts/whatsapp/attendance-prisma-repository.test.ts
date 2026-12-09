import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createAttendanceJidHash } from "../../src/modules/whatsapp/ai/attendance-domain";
import { AttendanceService } from "../../src/modules/whatsapp/ai/attendance-service";
import {
  AttendanceCommitOutcomeUnknownError,
  AttendancePersistenceError,
  AttendancePersistenceUnsupportedError,
  PrismaAttendanceRepository,
} from "../../src/modules/whatsapp/ai/prisma-attendance-repository";
import type {
  HistoricalAttendanceEvent,
} from "../../src/modules/whatsapp/ai/attendance-domain";

type FakeUser = { id: string; role: string };
type FakeSession = {
  id: string;
  sessionId: string;
  userId: string;
  status: string;
};
type FakeAttendance = {
  id: string;
  sessionId: string;
  remoteJid: string;
  jidHash: Buffer;
  state: string;
  assignedUserId: string | null;
  version: bigint;
};
type FakeEvent = Omit<
  HistoricalAttendanceEvent,
  "conversationHash" | "occurredAt"
> & {
  conversationHash: Buffer;
  occurredAt: Date;
  id: string;
  attendanceId: string;
};

type FakeState = {
  users: Map<string, FakeUser>;
  sessions: Map<string, FakeSession>;
  accesses: Map<string, { sessionId: string; userId: string; canHandle: boolean }>;
  attendances: Map<string, FakeAttendance>;
  events: Map<string, FakeEvent>;
  nextAttendanceId: number;
  nextEventId: number;
};

type FakeControl = {
  failEventCreate: boolean;
  attendanceUpsertError: unknown | null;
  failAfterCommit: boolean;
  transactionCount: number;
  upsertCount: number;
  operations: string[];
};

const remoteJid = "12025550123@s.whatsapp.net";
const jidHash = createAttendanceJidHash(remoteJid).toString("hex");
const internalSessionId = "session-internal-1";
const externalSessionId = "session-public-1";
const ownerId = "owner-1";
const timestamp = "2026-11-12T12:00:00.000Z";

function freshState(): FakeState {
  return {
    users: new Map([[ownerId, { id: ownerId, role: "OWNER" }]]),
    sessions: new Map([
      [
        internalSessionId,
        {
          id: internalSessionId,
          sessionId: externalSessionId,
          userId: ownerId,
          status: "CONNECTED",
        },
      ],
    ]),
    accesses: new Map(),
    attendances: new Map(),
    events: new Map(),
    nextAttendanceId: 1,
    nextEventId: 1,
  };
}

function cloneState(state: FakeState): FakeState {
  return {
    users: new Map([...state.users].map(([key, value]) => [key, { ...value }])),
    sessions: new Map(
      [...state.sessions].map(([key, value]) => [key, { ...value }]),
    ),
    accesses: new Map(
      [...state.accesses].map(([key, value]) => [key, { ...value }]),
    ),
    attendances: new Map(
      [...state.attendances].map(([key, value]) => [
        key,
        { ...value, jidHash: Buffer.from(value.jidHash) },
      ]),
    ),
    events: new Map(
      [...state.events].map(([key, value]) => [
        key,
        {
          ...value,
          conversationHash: Buffer.from(value.conversationHash),
          occurredAt: new Date(value.occurredAt),
        },
      ]),
    ),
    nextAttendanceId: state.nextAttendanceId,
    nextEventId: state.nextEventId,
  };
}

function attendanceKey(sessionId: string, hash: Uint8Array): string {
  return `${sessionId}:${Buffer.from(hash).toString("hex")}`;
}

function eventKey(attendanceId: string, key: string): string {
  return `${attendanceId}:${key}`;
}

function createFakeClient() {
  let state = freshState();
  let tail: Promise<void> = Promise.resolve();
  const control: FakeControl = {
    failEventCreate: false,
    attendanceUpsertError: null,
    failAfterCommit: false,
    transactionCount: 0,
    upsertCount: 0,
    operations: [],
  };

  function makeTransaction(draft: FakeState) {
    const rawQuery = async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ): Promise<unknown[]> => {
      const query = strings.join("?").replace(/\s+/g, " ").toLowerCase();
      const id = String(values[0] ?? "");
      if (query.includes("from `user`")) {
        control.operations.push(`lock-user:${id}`);
        const row = draft.users.get(id);
        return row ? [{ id: row.id, role: row.role }] : [];
      }
      if (query.includes("from `session`") && query.includes("sessionid = ?")) {
        control.operations.push(`lock-session-external:${id}`);
        const row = [...draft.sessions.values()].find(
          (session) => session.sessionId === id,
        );
        return row ? [{ ...row }] : [];
      }
      if (query.includes("from `session`") && query.includes("where id = ?")) {
        control.operations.push(`lock-session-internal:${id}`);
        const row = draft.sessions.get(id);
        return row ? [{ ...row }] : [];
      }
      if (query.includes("from `sessionaccess`")) {
        const userId = String(values[1] ?? "");
        control.operations.push(`lock-access:${id}:${userId}`);
        const row = draft.accesses.get(`${id}:${userId}`);
        return row ? [{ ...row }] : [];
      }
      throw new Error(`UNEXPECTED_FAKE_QUERY:${query}`);
    };

    const sessionAccess = {
      deleteMany: async ({
        where,
      }: {
        where: { sessionId: string; userId: string };
      }) => {
        const key = `${where.sessionId}:${where.userId}`;
        return { count: draft.accesses.delete(key) ? 1 : 0 };
      },
    };

    const conversationAttendance = {
      upsert: async ({
        where,
        create,
      }: {
        where: { sessionId_jidHash: { sessionId: string; jidHash: Buffer } };
        create: {
          sessionId: string;
          remoteJid: string;
          jidHash: Buffer;
          state: string;
          assignedUserId: string | null;
          version: bigint;
        };
        update: Record<string, never>;
      }) => {
        control.upsertCount++;
        if (control.attendanceUpsertError !== null) {
          throw control.attendanceUpsertError;
        }
        const key = attendanceKey(
          where.sessionId_jidHash.sessionId,
          where.sessionId_jidHash.jidHash,
        );
        const existing = [...draft.attendances.values()].find(
          (item) =>
            attendanceKey(item.sessionId, item.jidHash) === key,
        );
        if (existing) return { ...existing, jidHash: Buffer.from(existing.jidHash) };
        const row: FakeAttendance = {
          id: `attendance-${draft.nextAttendanceId++}`,
          ...create,
          jidHash: Buffer.from(create.jidHash),
        };
        draft.attendances.set(row.id, row);
        return { ...row, jidHash: Buffer.from(row.jidHash) };
      },
      findUnique: async ({
        where,
      }: {
        where:
          | { id: string }
          | { sessionId_jidHash: { sessionId: string; jidHash: Buffer } };
      }) => {
        const row =
          "id" in where
            ? draft.attendances.get(where.id)
            : [...draft.attendances.values()].find(
                (item) =>
                  attendanceKey(item.sessionId, item.jidHash) ===
                  attendanceKey(
                    where.sessionId_jidHash.sessionId,
                    where.sessionId_jidHash.jidHash,
                  ),
              );
        return row ? { ...row, jidHash: Buffer.from(row.jidHash) } : null;
      },
      findMany: async ({
        where,
      }: {
        where: { sessionId?: string; assignedUserId?: string };
      }) =>
        [...draft.attendances.values()]
          .filter(
            (item) =>
              (where.sessionId === undefined ||
                item.sessionId === where.sessionId) &&
              (where.assignedUserId === undefined ||
                item.assignedUserId === where.assignedUserId),
          )
          .map((item) => ({ ...item, jidHash: Buffer.from(item.jidHash) })),
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string; sessionId: string; version: bigint };
        data: {
          state: string;
          assignedUserId: string | null;
          version: bigint;
        };
      }) => {
        const row = draft.attendances.get(where.id);
        if (
          !row ||
          row.sessionId !== where.sessionId ||
          row.version !== where.version
        ) {
          return { count: 0 };
        }
        draft.attendances.set(where.id, { ...row, ...data });
        return { count: 1 };
      },
      count: async ({ where }: { where: { assignedUserId: string } }) =>
        [...draft.attendances.values()].filter(
          (item) => item.assignedUserId === where.assignedUserId,
        ).length,
    };

    const conversationEvent = {
      create: async ({
        data,
      }: {
        data: Omit<FakeEvent, "id" | "attendanceIdSnapshot">;
      }) => {
        if (control.failEventCreate) {
          control.failEventCreate = false;
          throw new Error("FAKE_EVENT_INSERT_FAILURE");
        }
        const key = eventKey(data.attendanceId, data.idempotencyKey);
        if (draft.events.has(key)) {
          throw Object.assign(new Error("FAKE_DUPLICATE_EVENT"), {
            code: "P2002",
          });
        }
        const row = {
          ...data,
          attendanceIdSnapshot: data.attendanceId,
          id: `event-${draft.nextEventId++}`,
          conversationHash: Buffer.from(data.conversationHash),
          occurredAt: new Date(data.occurredAt),
        } as FakeEvent;
        draft.events.set(key, row);
        return row;
      },
      findUnique: async ({
        where,
      }: {
        where: {
          attendanceId_idempotencyKey: {
            attendanceId: string;
            idempotencyKey: string;
          };
        };
      }) => {
        const key = where.attendanceId_idempotencyKey;
        const row = draft.events.get(
          eventKey(key.attendanceId, key.idempotencyKey),
        );
        return row ? { ...row, conversationHash: Buffer.from(row.conversationHash) } : null;
      },
      findFirst: async ({
        where,
        orderBy,
        select,
      }: {
        where: {
          attendanceId?: string;
          sessionIdSnapshot?: string;
        };
        orderBy?: Array<{ occurredAt: "asc"; id: "asc" }>;
        select?: { sessionOwnerIdSnapshot: true };
      }) => {
        void orderBy;
        const row = [...draft.events.values()].find(
          (item) =>
            (where.attendanceId === undefined ||
              item.attendanceId === where.attendanceId) &&
            (where.sessionIdSnapshot === undefined ||
              item.sessionIdSnapshot === where.sessionIdSnapshot),
        );
        if (!row) return null;
        if (select) {
          return { sessionOwnerIdSnapshot: row.sessionOwnerIdSnapshot };
        }
        return { ...row, conversationHash: Buffer.from(row.conversationHash) };
      },
      findMany: async ({
        where,
      }: {
        where: { sessionIdSnapshot: string };
        orderBy?: Array<{ occurredAt: "asc"; id: "asc" }>;
      }) =>
        [...draft.events.values()]
          .filter((item) => item.sessionIdSnapshot === where.sessionIdSnapshot)
          .map((item) => ({
            ...item,
            conversationHash: Buffer.from(item.conversationHash),
          })),
    };

    const sessionDelegate = {
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { status: string };
      }) => {
        const row = draft.sessions.get(where.id);
        if (!row) return { count: 0 };
        draft.sessions.set(where.id, { ...row, ...data });
        return { count: 1 };
      },
      delete: async ({ where }: { where: { id: string } }) => {
        if (!draft.sessions.delete(where.id)) {
          throw Object.assign(new Error("FAKE_SESSION_NOT_FOUND"), {
            code: "P2025",
          });
        }
        for (const [id, row] of draft.attendances) {
          if (row.sessionId === where.id) draft.attendances.delete(id);
        }
        for (const [key, row] of draft.accesses) {
          if (row.sessionId === where.id) draft.accesses.delete(key);
        }
        return { id: where.id };
      },
      count: async ({ where }: { where: { userId: string } }) =>
        [...draft.sessions.values()].filter(
          (item) => item.userId === where.userId,
        ).length,
    };

    const userDelegate = {
      delete: async ({ where }: { where: { id: string } }) => {
        if (!draft.users.delete(where.id)) {
          throw Object.assign(new Error("FAKE_USER_NOT_FOUND"), {
            code: "P2025",
          });
        }
        return { id: where.id };
      },
    };

    return {
      $queryRaw: rawQuery,
      sessionAccess,
      conversationAttendance,
      conversationEvent,
      session: sessionDelegate,
      user: userDelegate,
    } as unknown as Prisma.TransactionClient;
  }

  const client = {
    $transaction: async <T>(
      work: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => {
      const run = tail.then(async () => {
        control.transactionCount++;
        const draft = cloneState(state);
        const result = await work(makeTransaction(draft));
        state = draft;
        if (control.failAfterCommit) {
          control.failAfterCommit = false;
          throw new Error("FAKE_COMMIT_RESPONSE_LOST");
        }
        return result;
      });
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  } as unknown as PrismaClient;

  return {
    client,
    control,
    snapshot: () => cloneState(state),
    addUser(user: FakeUser) {
      state.users.set(user.id, { ...user });
    },
    addAccess(sessionId: string, userId: string, canHandle: boolean) {
      state.accesses.set(`${sessionId}:${userId}`, {
        sessionId,
        userId,
        canHandle,
      });
    },
  };
}

function createService(repository: PrismaAttendanceRepository) {
  return new AttendanceService({
    repository,
    historyKeyForSession: () => ({
      key: new Uint8Array(32).fill(7),
      keyVersion: 1,
    }),
  });
}

function assumeCommand(key = "assume-command-1") {
  return {
    type: "assume" as const,
    conversation: { id: jidHash, sessionId: internalSessionId },
    actorId: ownerId,
    expectedVersion: 0,
    idempotencyKey: key,
  };
}

test("Prisma attendance adapter contracts", async (t) => {
  await t.test("maps public session identity and locks records in stable order", async () => {
    const fake = createFakeClient();
    fake.addUser({ id: "user-b", role: "STAFF" });
    fake.addUser({ id: "user-a", role: "OWNER" });
    const repository = new PrismaAttendanceRepository(fake.client);

    const result = await repository.transaction(async (tx) => {
      const users = await tx.lockUsers(["user-b", "user-a", "user-b"]);
      const session = await tx.lockSessionByExternalId(externalSessionId);
      return { users, session };
    });

    assert.deepEqual(
      fake.control.operations.slice(0, 3),
      [
        "lock-user:user-a",
        "lock-user:user-b",
        `lock-session-external:${externalSessionId}`,
      ],
    );
    assert.equal(result.session?.id, internalSessionId);
    assert.equal(result.session?.externalId, externalSessionId);
    assert.equal(result.session?.ownerId, ownerId);
    assert.deepEqual(
      result.users.map((user) => user.id),
      ["user-a", "user-b"],
    );
  });

  await t.test("encodes JID hashes as 32 bytes and preserves BigInt versions", async () => {
    const fake = createFakeClient();
    const repository = new PrismaAttendanceRepository(fake.client);
    const record = await repository.transaction((tx) =>
      tx.getOrCreateAttendance({
        sessionId: internalSessionId,
        remoteJid,
        jidHash,
      }),
    );
    const row = [...fake.snapshot().attendances.values()][0];

    assert.equal(record.jidHash, jidHash);
    assert.equal(record.version, BigInt(0));
    assert.equal(row.jidHash.byteLength, 32);
    assert.equal(row.jidHash.toString("hex"), jidHash);
    assert.equal(fake.control.upsertCount, 1);
  });

  await t.test("maps wrapped MySQL 1216 errors to foreign key conflicts", async () => {
    const fake = createFakeClient();
    fake.control.attendanceUpsertError = Object.assign(
      new Error(
        'ConnectorError(Server(MysqlError { code: 1216, message: "FK failure" }))',
      ),
      { code: "UNKNOWN_REQUEST_ERROR" },
    );
    const repository = new PrismaAttendanceRepository(fake.client);

    await assert.rejects(
      repository.transaction((tx) =>
        tx.getOrCreateAttendance({
          sessionId: internalSessionId,
          remoteJid,
          jidHash,
        }),
      ),
      (error: unknown) =>
        error instanceof AttendancePersistenceError &&
        error.code === "FOREIGN_KEY_CONFLICT",
    );
    assert.equal(fake.snapshot().attendances.size, 0);
  });

  await t.test("simulates concurrent creation through the unique attendance key", async () => {
    const fake = createFakeClient();
    const repository = new PrismaAttendanceRepository(fake.client);
    const create = () =>
      repository.transaction((tx) =>
        tx.getOrCreateAttendance({
          sessionId: internalSessionId,
          remoteJid,
          jidHash,
        }),
      );

    const [first, second] = await Promise.all([create(), create()]);

    assert.equal(first.id, second.id);
    assert.equal(fake.snapshot().attendances.size, 1);
    assert.equal(fake.control.upsertCount, 2);
  });

  await t.test("uses compare-and-swap and leaves stale versions unchanged", async () => {
    const fake = createFakeClient();
    const repository = new PrismaAttendanceRepository(fake.client);
    const result = await repository.transaction(async (tx) => {
      const row = await tx.getOrCreateAttendance({
        sessionId: internalSessionId,
        remoteJid,
        jidHash,
      });
      const next = {
        conversation: { id: jidHash, sessionId: internalSessionId },
        state: "HUMAN_ACTIVE" as const,
        assignedUserId: ownerId,
        version: 1,
      };
      const saved = await tx.saveAttendance(row.id, BigInt(0), next);
      const stale = await tx.saveAttendance(row.id, BigInt(0), next);
      return { saved, stale };
    });

    assert.deepEqual(result, { saved: true, stale: false });
    const row = [...fake.snapshot().attendances.values()][0];
    assert.equal(row.state, "HUMAN_ACTIVE");
    assert.equal(row.version, BigInt(1));
  });

  await t.test("reads missing attendance without creating a row", async () => {
    const fake = createFakeClient();
    const repository = new PrismaAttendanceRepository(fake.client);
    const service = createService(repository);

    const read = await service.getAttendance(
      { userId: ownerId, authMethod: "session" },
      externalSessionId,
      remoteJid,
    );

    assert.equal(read.ok, true);
    if (read.ok) {
      assert.equal(read.value.state, "AUTOMATED");
      assert.equal(read.value.assignedUserId, null);
      assert.equal(read.value.version, 0);
      assert.equal(read.value.conversation.sessionId, internalSessionId);
      assert.equal(read.value.conversation.id, jidHash);
    }
    assert.equal(fake.snapshot().attendances.size, 0);
    assert.equal(fake.control.upsertCount, 0);
  });

  await t.test("reconstructs durable receipts from audit events for safe replay", async () => {
    const fake = createFakeClient();
    const repository = new PrismaAttendanceRepository(fake.client);
    const service = createService(repository);
    const principal = { userId: ownerId, authMethod: "session" as const };
    const command = assumeCommand();
    const input = {
      principal,
      sessionExternalId: externalSessionId,
      remoteJid,
      command,
    };

    const first = await service.transition(input, timestamp);
    const replay = await service.transition(input, timestamp);
    const conflictingReplay = await service.transition(
      {
        ...input,
        command: {
          type: "release",
          conversation: command.conversation,
          actorId: ownerId,
          expectedVersion: 1,
          idempotencyKey: command.idempotencyKey,
        },
      },
      timestamp,
    );
    const state = fake.snapshot();

    assert.equal(first.ok, true);
    assert.equal(replay.ok, true);
    if (replay.ok) {
      assert.equal(replay.value.duplicate, true);
      assert.equal(replay.value.event.idempotencyKey, command.idempotencyKey);
    }
    assert.deepEqual(conflictingReplay, {
      ok: false,
      error: "IDEMPOTENCY_CONFLICT",
    });
    assert.equal(state.attendances.size, 1);
    assert.equal(state.events.size, 1);
    const event = [...state.events.values()][0];
    assert.equal(event.attendanceId, event.attendanceIdSnapshot);
    assert.equal(event.conversationHash.byteLength, 32);
    assert.equal(
      JSON.stringify(event, (_key, value: unknown) =>
        typeof value === "bigint" ? value.toString() : value,
      ).includes(remoteJid),
      false,
    );
  });

  await t.test("rolls back attendance when event insertion fails", async () => {
    const fake = createFakeClient();
    fake.control.failEventCreate = true;
    const service = createService(
      new PrismaAttendanceRepository(fake.client),
    );

    await assert.rejects(
      service.transition(
        {
          principal: { userId: ownerId, authMethod: "session" },
          sessionExternalId: externalSessionId,
          remoteJid,
          command: assumeCommand("rollback-event-1"),
        },
        timestamp,
      ),
      /FAKE_EVENT_INSERT_FAILURE/,
    );
    assert.equal(fake.snapshot().attendances.size, 0);
    assert.equal(fake.snapshot().events.size, 0);
  });

  await t.test("maps unique event violations without retrying", async () => {
    const fake = createFakeClient();
    const repository = new PrismaAttendanceRepository(fake.client);
    const service = createService(repository);
    const first = await service.transition(
      {
        principal: { userId: ownerId, authMethod: "session" },
        sessionExternalId: externalSessionId,
        remoteJid,
        command: assumeCommand("unique-event-1"),
      },
      timestamp,
    );
    assert.equal(first.ok, true);
    if (!first.ok) return;

    await assert.rejects(
      repository.transaction(async (tx) => {
        await tx.appendAttendanceEvent({
          attendanceId: first.value.event.attendanceIdSnapshot,
          event: first.value.event,
        });
      }),
      (error: unknown) =>
        error instanceof AttendancePersistenceError &&
        error.code === "UNIQUE_CONFLICT",
    );
    assert.equal(fake.control.transactionCount, 2);
    assert.equal(fake.snapshot().events.size, 1);
  });

  await t.test("reports unknown commit outcome without retrying", async () => {
    const fake = createFakeClient();
    const repository = new PrismaAttendanceRepository(fake.client);
    fake.control.failAfterCommit = true;

    await assert.rejects(
      repository.transaction((tx) =>
        tx.getOrCreateAttendance({
          sessionId: internalSessionId,
          remoteJid,
          jidHash,
        }),
      ),
      (error: unknown) => error instanceof AttendanceCommitOutcomeUnknownError,
    );
    assert.equal(fake.control.transactionCount, 1);
    assert.equal(fake.snapshot().attendances.size, 1);
  });

  await t.test("rejects dispatch and schedule persistence outside this adapter", async () => {
    const repository = new PrismaAttendanceRepository(createFakeClient().client);
    await assert.rejects(
      repository.transaction((tx) => tx.findDispatch("dispatch-1")),
      (error: unknown) =>
        error instanceof AttendancePersistenceUnsupportedError &&
        error.operation === "findDispatch",
    );
  });

  await t.test("rejects API-key and unprivileged handler mutations before creation", async () => {
    const fake = createFakeClient();
    fake.addUser({ id: "handler-1", role: "STAFF" });
    fake.addAccess(internalSessionId, "handler-1", false);
    const service = createService(
      new PrismaAttendanceRepository(fake.client),
    );
    const apiKeyResult = await service.transition(
      {
        principal: { userId: ownerId, authMethod: "apiKey" },
        sessionExternalId: externalSessionId,
        remoteJid,
        command: assumeCommand("api-key-denied-1"),
      },
      timestamp,
    );
    const handlerResult = await service.transition(
      {
        principal: { userId: "handler-1", authMethod: "session" },
        sessionExternalId: externalSessionId,
        remoteJid,
        command: {
          ...assumeCommand("handler-denied-1"),
          actorId: "handler-1",
        },
      },
      timestamp,
    );

    assert.deepEqual(apiKeyResult, { ok: false, error: "FORBIDDEN" });
    assert.deepEqual(handlerResult, { ok: false, error: "FORBIDDEN" });
    assert.equal(fake.snapshot().attendances.size, 0);
    assert.equal(fake.control.upsertCount, 0);
  });
});
