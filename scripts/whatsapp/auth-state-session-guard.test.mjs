import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { runInNewContext } from "node:vm";

function loadAuthStateModule(defaultDatabase, logger) {
  const source = readFileSync(
    "src/modules/whatsapp/auth/usePrismaAuthState.ts",
    "utf8",
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const moduleObject = { exports: {} };
  runInNewContext(compiled, {
    module: moduleObject,
    exports: moduleObject.exports,
    require(name) {
      if (name === "@/lib/prisma") return { prisma: defaultDatabase };
      if (name === "@/lib/logger") return { logger };
      if (name === "@whiskeysockets/baileys") {
        return {
          BufferJSON: { replacer: (_key, value) => value, reviver: (_key, value) => value },
          initAuthCreds: () => ({ registrationId: 1 }),
        };
      }
      throw new Error(`Unexpected dependency: ${name}`);
    },
  });
  return moduleObject.exports;
}

function databaseWithSession(
  statusAtLoad,
  statusAtWrite = statusAtLoad,
  generationAtWrite = "generation-1",
  generationAtLoad = "generation-1",
) {
  const calls = [];
  let lockCount = 0;
  let writeFailures = 0;
  const tx = {
    $queryRaw: async (strings, ...values) => {
      calls.push({ kind: "lock-session", query: strings.join("?"), values });
      const status = lockCount++ === 0 ? statusAtLoad : statusAtWrite;
      const id = lockCount === 1 ? generationAtLoad : generationAtWrite;
      return status ? [{ id, status }] : [];
    },
    authState: {
      findUnique: async () => {
        calls.push({ kind: "read-auth-state" });
        return null;
      },
      upsert: async ({ where }) => {
        calls.push({ kind: "upsert", where });
        if (writeFailures > 0) {
          writeFailures--;
          throw new Error("AUTH_STATE_WRITE_FAILED");
        }
      },
      deleteMany: async () => {
        calls.push({ kind: "delete-auth-state" });
        return { count: 0 };
      },
    },
    session: {
      update: async ({ where }) => {
        calls.push({ kind: "update-session", where });
      },
    },
  };
  const database = {
    $transaction: async (callback) => {
      calls.push({ kind: "begin" });
      try {
        return await callback(tx);
      } finally {
        calls.push({ kind: "end" });
      }
    },
    session: {
      findUnique: async () => {
        calls.push({ kind: "load-session" });
        return statusAtLoad
          ? { id: "generation-1", status: statusAtLoad }
          : null;
      },
    },
  };
  return {
    database,
    calls,
    failNextAuthWrite: () => { writeFailures++; },
  };
}

test("AuthState writes lock an existing non-deleting Session row in the same transaction", async () => {
  const { database, calls } = databaseWithSession("CONNECTED");
  const logger = { error: () => assert.fail("unexpected auth-state write error") };
  const { createPrismaAuthState } = loadAuthStateModule(database, logger);
  const auth = await createPrismaAuthState("synthetic-session", database);

  await auth.saveCreds();

  assert.deepEqual(calls.map(({ kind }) => kind), [
    "load-session", "begin", "lock-session", "read-auth-state", "end",
    "begin", "lock-session", "upsert", "end",
  ]);
  const lock = calls.find(({ kind }) => kind === "lock-session");
  assert.match(lock.query, /FROM `session`[\s\S]*FOR UPDATE/);
  assert.deepEqual(lock.values, ["synthetic-session"]);
});

for (const status of [null, "DELETING"]) {
  test(`AuthState initialization fails when the Session is ${status ?? "missing"}`, async () => {
    const { database, calls } = databaseWithSession(status);
    const logged = [];
    const { createPrismaAuthState } = loadAuthStateModule(database, {
      error: (...args) => logged.push(args),
    });
    await assert.rejects(
      createPrismaAuthState("synthetic-session", database),
      { message: "AUTH_STATE_SESSION_UNAVAILABLE" },
    );

    assert.deepEqual(calls.map(({ kind }) => kind), ["load-session"]);
  });
}

test("AuthState initialization refuses an unexpected Session generation", async () => {
  const { database, calls } = databaseWithSession("CONNECTED");
  const { createPrismaAuthState } = loadAuthStateModule(database, {
    error: () => undefined,
  });

  await assert.rejects(
    createPrismaAuthState("synthetic-session", database, "replacement-generation"),
    { message: "AUTH_STATE_SESSION_UNAVAILABLE" },
  );
  assert.deepEqual(calls.map(({ kind }) => kind), ["load-session"]);
});

test("logout deletes credentials only after locking the expected Session generation", async () => {
  const { database, calls } = databaseWithSession("CONNECTED");
  const { markSessionLoggedOut } = loadAuthStateModule(database, {});

  await markSessionLoggedOut("synthetic-session", "generation-1", database);

  assert.deepEqual(calls.map(({ kind }) => kind), [
    "begin", "lock-session", "update-session", "delete-auth-state", "end",
  ]);
  assert.equal(
    calls.find(({ kind }) => kind === "update-session").where.id,
    "generation-1",
  );
});

for (const [label, databaseArgs] of [
  ["missing", [null]],
  ["DELETING", ["DELETING"]],
  ["replaced", ["CONNECTED", "CONNECTED", "generation-1", "replacement-generation"]],
]) {
  test(`logout refuses a ${label} Session without deleting AuthState`, async () => {
    const { database, calls } = databaseWithSession(...databaseArgs);
    const { markSessionLoggedOut } = loadAuthStateModule(database, {});

    await assert.rejects(
      markSessionLoggedOut("synthetic-session", "generation-1", database),
      { message: "AUTH_STATE_SESSION_UNAVAILABLE" },
    );
    assert.equal(calls.some(({ kind }) => kind === "update-session"), false);
    assert.equal(calls.some(({ kind }) => kind === "delete-auth-state"), false);
  });
}

test("AuthState writes reject a replaced session generation", async () => {
  const { database, calls } = databaseWithSession(
    "CONNECTED",
    "CONNECTED",
    "replacement-generation",
  );
  const { createPrismaAuthState } = loadAuthStateModule(database, {
    error: () => undefined,
  });
  const auth = await createPrismaAuthState("synthetic-session", database);

  await assert.rejects(
    auth.state.keys.set({ "app-state-sync-key": { key: { value: 1 } } }),
    { message: "AUTH_STATE_SESSION_UNAVAILABLE" },
  );
  assert.deepEqual(calls.map(({ kind }) => kind), [
    "load-session", "begin", "lock-session", "read-auth-state", "end",
    "begin", "lock-session", "end",
  ]);
});

test("AuthState writes refuse a session removed after initialization", async () => {
  const { database, calls } = databaseWithSession("CONNECTED", null);
  const { createPrismaAuthState } = loadAuthStateModule(database, {
    error: () => undefined,
  });
  const auth = await createPrismaAuthState("synthetic-session", database);

  await assert.rejects(
    auth.state.keys.set({ "app-state-sync-key": { key: { value: 1 } } }),
    { message: "AUTH_STATE_SESSION_UNAVAILABLE" },
  );
  assert.deepEqual(calls.map(({ kind }) => kind), [
    "load-session", "begin", "lock-session", "read-auth-state", "end",
    "begin", "lock-session", "end",
  ]);
});

test("AuthState reads refuse a replaced session generation", async () => {
  const { database, calls } = databaseWithSession(
    "CONNECTED",
    "CONNECTED",
    "replacement-generation",
  );
  const { createPrismaAuthState } = loadAuthStateModule(database, {
    error: () => undefined,
  });
  const auth = await createPrismaAuthState("synthetic-session", database);

  await assert.rejects(
    auth.state.keys.get("app-state-sync-key", ["key"]),
    { message: "AUTH_STATE_SESSION_UNAVAILABLE" },
  );
  assert.deepEqual(calls.map(({ kind }) => kind), [
    "load-session", "begin", "lock-session", "read-auth-state", "end",
    "begin", "lock-session", "end",
  ]);
});

test("saveCreds rejects failed persistence and a later retry can recover", async () => {
  const { database, calls, failNextAuthWrite } = databaseWithSession("CONNECTED");
  const logged = [];
  const { createPrismaAuthState } = loadAuthStateModule(database, {
    error: (...args) => logged.push(args),
  });
  const auth = await createPrismaAuthState("synthetic-session", database);

  failNextAuthWrite();
  await assert.rejects(auth.saveCreds(), { message: "AUTH_STATE_WRITE_FAILED" });
  assert.equal(calls.filter(({ kind }) => kind === "upsert").length, 1);
  await assert.doesNotReject(auth.saveCreds());

  assert.equal(logged.length, 1);
  assert.equal(calls.filter(({ kind }) => kind === "upsert").length, 2);
  assert.deepEqual(calls.map(({ kind }) => kind), [
    "load-session", "begin", "lock-session", "read-auth-state", "end",
    "begin", "lock-session", "upsert", "end",
    "begin", "lock-session", "upsert", "end",
  ]);
});

test("credentials update observer reports rejected persistence without an unhandled rejection", async () => {
  const expectedError = new Error("AUTH_STATE_WRITE_FAILED");
  const observed = [];
  const { observeCredentialsUpdate } = loadAuthStateModule({}, {});
  const handleUpdate = observeCredentialsUpdate(
    () => Promise.reject(expectedError),
    error => observed.push(error),
  );

  assert.doesNotThrow(handleUpdate);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(observed, [expectedError]);
});
