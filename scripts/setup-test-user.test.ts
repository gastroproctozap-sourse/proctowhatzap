import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import {
  createTestUserAndSession,
  parseSetupArguments,
  parseTestTargetArguments,
  validateConnectedDatabaseIdentity,
  validateDatabaseUrlTarget,
} from "./setup-test-user";

type TestUser = {
  id: string;
  email: string;
  password: string;
  name: string | null;
  apiKey: string | null;
  role?: string;
};

type TestSession = {
  sessionId: string;
  name: string;
  userId: string;
  status?: string;
};

const databaseConfirmation = {
  host: "db.example.invalid",
  port: 3307,
  database: "test_db",
  user: "test_runner",
};
const databaseUrl = "mysql://test_runner@db.example.invalid:3307/test_db";
const connectedIdentity = {
  serverHostname: "mysql-primary.internal",
  databasePort: 3306,
  databaseName: databaseConfirmation.database,
  databaseUser: databaseConfirmation.user,
};

function credentials(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    DATABASE_URL: databaseUrl,
    TEST_USER_PASSWORD: randomBytes(24).toString("hex"),
    TEST_USER_API_KEY: randomBytes(32).toString("hex"),
  };
}

function target() {
  return {
    email: `test-${randomBytes(8).toString("hex")}@example.invalid`,
    sessionId: `test-session-${randomBytes(8).toString("hex")}`,
  };
}

function setupArgs(
  confirmedTarget = target(),
  database = databaseConfirmation,
): string[] {
  return [
    "--confirm-db-host", database.host,
    "--confirm-db-port", String(database.port),
    "--confirm-db-name", database.database,
    "--confirm-db-user", database.user,
    "--confirm-db-server-hostname", connectedIdentity.serverHostname,
    "--confirm-db-server-port", String(connectedIdentity.databasePort),
    "--confirm-test-target", confirmedTarget.email,
    "--confirm-test-session", confirmedTarget.sessionId,
  ];
}

function createMockStore(
  initial: {
    users?: TestUser[];
    sessions?: TestSession[];
    authStates?: Array<{ sessionId: string }>;
  } = {},
  identity: typeof connectedIdentity | undefined = connectedIdentity,
) {
  const state = {
    users: structuredClone(initial.users ?? []),
    sessions: structuredClone(initial.sessions ?? []),
    authStates: structuredClone(initial.authStates ?? []),
    calls: [] as string[],
  };
  const lockQueries: string[] = [];

  const tx = {
    authState: {
      count: async ({ where }: { where: { sessionId: string } }) => {
        state.calls.push("authState.count");
        return state.authStates.filter(
          (authState) => authState.sessionId === where.sessionId,
        ).length;
      },
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      if (query.includes("FROM `session`")) {
        state.calls.push("session.lock");
        lockQueries.push(query);
        const sessionId = values[0];
        return state.sessions.some((session) => session.sessionId === sessionId)
          ? [{ id: "existing-session" }]
          : [];
      }
      state.calls.push("tx.$queryRaw");
      return identity ? [identity] : [];
    },
    user: {
      create: async ({ data }: { data: Omit<TestUser, "id"> }) => {
        state.calls.push("user.create");
        if (state.users.some((user) => user.email === data.email)) {
          throw new Error("unique conflict");
        }
        const user = { ...data, id: "created-user" };
        state.users.push(user);
        return user;
      },
    },
    session: {
      create: async ({ data }: { data: TestSession }) => {
        state.calls.push("session.create");
        if (state.sessions.some((session) => session.sessionId === data.sessionId)) {
          throw new Error("unique conflict");
        }
        state.sessions.push(data);
        return data;
      },
    },
  };

  const client = {
    $connect: async () => { state.calls.push("$connect"); },
    $transaction: async (
      callback: (transaction: Prisma.TransactionClient) => Promise<unknown>,
    ) => {
      state.calls.push("$transaction");
      const usersBefore = structuredClone(state.users);
      const sessionsBefore = structuredClone(state.sessions);
      const authStatesBefore = structuredClone(state.authStates);
      try {
        return await callback(tx as unknown as Prisma.TransactionClient);
      } catch (error) {
        state.users.splice(0, state.users.length, ...usersBefore);
        state.sessions.splice(0, state.sessions.length, ...sessionsBefore);
        state.authStates.splice(0, state.authStates.length, ...authStatesBefore);
        throw error;
      }
    },
    $disconnect: async () => { state.calls.push("$disconnect"); },
  };
  const dependencies = {
    createPrisma: () => {
      state.calls.push("createPrisma");
      return client as unknown as Pick<
        PrismaClient,
        "$connect" | "$transaction" | "$disconnect"
      >;
    },
    hashPassword: async (password: string) => {
      state.calls.push("hashPassword");
      return `hash:${password}`;
    },
  };

  return { dependencies, state, lockQueries };
}

test("requires explicit database and test-target confirmations", () => {
  const confirmedTarget = target();
  assert.deepEqual(parseTestTargetArguments([
    "--confirm-test-target",
    confirmedTarget.email,
    "--confirm-test-session",
    confirmedTarget.sessionId,
  ]), confirmedTarget);
  assert.deepEqual(parseSetupArguments(setupArgs(confirmedTarget)), {
    ...confirmedTarget,
    database: databaseConfirmation,
    serverHostname: connectedIdentity.serverHostname,
    serverPort: connectedIdentity.databasePort,
  });
  assert.throws(() => parseSetupArguments([]));
  assert.throws(() => parseSetupArguments([
    ...setupArgs(confirmedTarget),
    "--confirm-db-user",
    "another-user",
  ]));
});

test("matches all four explicit confirmations to DATABASE_URL without exposing it", () => {
  assert.deepEqual(
    validateDatabaseUrlTarget(databaseConfirmation, databaseUrl),
    databaseConfirmation,
  );
  for (const change of [
    { ...databaseConfirmation, host: "other.example.invalid" },
    { ...databaseConfirmation, port: 3308 },
    { ...databaseConfirmation, database: "other_db" },
    { ...databaseConfirmation, user: "other_user" },
  ]) {
    assert.throws(() => validateDatabaseUrlTarget(change, databaseUrl));
  }
  assert.throws(() => validateDatabaseUrlTarget(databaseConfirmation, undefined));
});

test("validates server hostname separately from the DATABASE_URL connection host", () => {
  assert.doesNotThrow(() =>
    validateConnectedDatabaseIdentity(
      {
        ...databaseConfirmation,
        serverHostname: connectedIdentity.serverHostname,
        serverPort: connectedIdentity.databasePort,
      },
      connectedIdentity,
    ),
  );
  for (const change of [
    { ...connectedIdentity, serverHostname: "other.internal" },
    { ...connectedIdentity, databasePort: 3308 },
    { ...connectedIdentity, databaseName: "other_db" },
    { ...connectedIdentity, databaseUser: "other_user" },
  ]) {
    assert.throws(() => validateConnectedDatabaseIdentity(
      {
        ...databaseConfirmation,
        serverHostname: connectedIdentity.serverHostname,
        serverPort: connectedIdentity.databasePort,
      },
      change,
    ));
  }
});

test("creates an OWNER user and session only after both database checks pass", async () => {
  const confirmedTarget = target();
  const env = credentials();
  const { dependencies, state, lockQueries } = createMockStore();

  await createTestUserAndSession(setupArgs(confirmedTarget), env, dependencies);

  assert.equal(state.users.length, 1);
  assert.equal(state.sessions.length, 1);
  assert.equal(state.users[0].email, confirmedTarget.email);
  assert.equal(state.users[0].password, `hash:${env.TEST_USER_PASSWORD}`);
  assert.equal(state.users[0].apiKey, env.TEST_USER_API_KEY);
  assert.equal(state.users[0].role, "OWNER");
  assert.equal(state.sessions[0].sessionId, confirmedTarget.sessionId);
  assert.equal(state.sessions[0].userId, state.users[0].id);
  assert.deepEqual(state.calls, [
    "hashPassword",
    "createPrisma",
    "$connect",
    "$transaction",
    "session.lock",
    "authState.count",
    "tx.$queryRaw",
    "user.create",
    "session.create",
    "$disconnect",
  ]);
  assert.match(lockQueries[0], /FOR UPDATE/);
});

test("fails before creating Prisma when DATABASE_URL is absent or mismatched", async () => {
  const { dependencies, state } = createMockStore();
  await assert.rejects(
    createTestUserAndSession(setupArgs(), { NODE_ENV: "test" }, dependencies),
  );
  await assert.rejects(createTestUserAndSession(
    setupArgs(target(), { ...databaseConfirmation, user: "wrong-user" }),
    credentials(),
    dependencies,
  ));
  assert.deepEqual(state.calls, []);
});

test("fails closed inside the write transaction when connected identity differs", async () => {
  const { dependencies, state } = createMockStore({}, {
    ...connectedIdentity,
    serverHostname: "wrong.internal",
  });

  await assert.rejects(createTestUserAndSession(setupArgs(), credentials(), dependencies));

  assert.deepEqual(state.users, []);
  assert.deepEqual(state.sessions, []);
  assert.deepEqual(state.calls, [
    "hashPassword",
    "createPrisma",
    "$connect",
    "$transaction",
    "session.lock",
    "authState.count",
    "tx.$queryRaw",
    "$disconnect",
  ]);
});

test("refuses orphan AuthState records for the session ID before creating anything", async () => {
  const confirmedTarget = target();
  const orphanAuthState = { sessionId: confirmedTarget.sessionId };
  const { dependencies, state } = createMockStore({
    authStates: [orphanAuthState],
  });

  await assert.rejects(
    createTestUserAndSession(setupArgs(confirmedTarget), credentials(), dependencies),
    /AuthState records already exist/,
  );

  assert.deepEqual(state.users, []);
  assert.deepEqual(state.sessions, []);
  assert.deepEqual(state.authStates, [orphanAuthState]);
  assert.deepEqual(state.calls, [
    "hashPassword",
    "createPrisma",
    "$connect",
    "$transaction",
    "session.lock",
    "authState.count",
    "$disconnect",
  ]);
});

test("fails before Prisma creation when fresh credentials are not supplied", async () => {
  const { dependencies, state } = createMockStore();
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", DATABASE_URL: databaseUrl };
  await assert.rejects(createTestUserAndSession(setupArgs(), env, dependencies));
  assert.deepEqual(state.calls, []);
});

test("refuses an existing session target before creating user or session", async () => {
  const confirmedTarget = target();
  const originalSession = {
    sessionId: confirmedTarget.sessionId,
    name: "Existing session",
    userId: "existing-owner",
  };
  const { dependencies, state } = createMockStore({ sessions: [originalSession] });

  await assert.rejects(createTestUserAndSession(
    setupArgs(confirmedTarget), credentials(), dependencies,
  ), /Session records already exist/);

  assert.deepEqual(state.users, []);
  assert.deepEqual(state.sessions, [originalSession]);
  assert.equal(state.calls.includes("user.update"), false);
  assert.equal(state.calls.includes("session.update"), false);
  assert.equal(state.calls.includes("user.create"), false);
  assert.equal(state.calls.includes("session.create"), false);
});

test("refuses an existing user instead of updating it", async () => {
  const confirmedTarget = target();
  const existingUser: TestUser = {
    id: "existing-user",
    email: confirmedTarget.email,
    password: "unchanged-hash",
    name: "Existing user",
    apiKey: "unchanged-api-key",
    role: "SUPERADMIN",
  };
  const { dependencies, state } = createMockStore({ users: [existingUser] });

  await assert.rejects(
    createTestUserAndSession(setupArgs(confirmedTarget), credentials(), dependencies),
  );

  assert.deepEqual(state.users, [existingUser]);
  assert.deepEqual(state.sessions, []);
  assert.equal(state.calls.includes("user.update"), false);
  assert.equal(state.calls.includes("session.update"), false);
});
