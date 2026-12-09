import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

// Evaluate the actual modules with an explicit dependency allowlist: no auth,
// Prisma, configuration, or other application modules are imported.
function loadModule(relativePath, dependencies) {
  const filename = new URL(`../../${relativePath}`, import.meta.url);
  const source = readFileSync(filename, "utf8");
  const javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const moduleObject = { exports: {} };
  const restrictedRequire = name => {
    if (!Object.hasOwn(dependencies, name)) throw new Error(`Unexpected import: ${name}`);
    return dependencies[name];
  };
  vm.runInNewContext(javascript, { module: moduleObject, exports: moduleObject.exports, require: restrictedRequire, console }, { filename: filename.pathname });
  return moduleObject.exports;
}

function fixture({ user = { id: "shared", role: "STAFF" }, shared = false, owner = "owner", message = { session: { sessionId: "session-1" }, status: "PENDING" }, deleted = 1 } = {}) {
  const calls = { findMessage: 0, deleteMessage: 0, deleteArgs: null };
  const prisma = {
    session: {
      findFirst: async ({ where }) => {
        const ownerQuery = where.OR.some(item => item.userId !== undefined);
        if (ownerQuery) return where.OR.some(item => item.userId === owner && (item.id === "session-1" || item.sessionId === "session-1")) ? { id: "db-session" } : null;
        return where.OR.some(item => item.id === "session-1" || item.sessionId === "session-1") ? { id: "db-session" } : null;
      },
    },
    sessionAccess: { findUnique: async () => shared ? { sessionId: "db-session", userId: user.id } : null },
    scheduledMessage: {
      findUnique: async () => { calls.findMessage++; return message; },
      deleteMany: async args => { calls.deleteMessage++; calls.deleteArgs = args; return { count: deleted }; },
    },
  };
  const auth = loadModule("src/lib/api-auth.ts", {
    "./prisma": { prisma },
    "./auth": {},
    "./logger": {},
    "./session-deletion": {},
    "./session-privacy": {},
    crypto: {},
  });
  const route = loadModule("src/app/api/scheduler/[sessionId]/[scheduleId]/route.ts", {
    "next/server": { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
    "@/lib/prisma": { prisma },
    "@/lib/api-auth": { ...auth, getAuthenticatedUser: async () => user },
    "@/lib/scheduler-timezone": { resolveSchedulerTimezone: () => "Asia/Jakarta" },
    "@/lib/runtime-mode": { isControlledTestMode: () => false, isIsolatedDevMode: () => false },
    "moment-timezone": {},
  });
  const remove = () => route.DELETE({}, { params: Promise.resolve({ sessionId: "session-1", scheduleId: "schedule-1" }) });
  return { auth, calls, remove };
}

test("shared read-only access cannot delete a scheduled message", async () => {
  const { auth, calls, remove } = fixture({ shared: true });
  assert.equal(await auth.canAccessSession("shared", "STAFF", "session-1"), true);
  assert.equal(await auth.canSendSession("shared", "STAFF", "session-1"), false);
  const response = await remove();
  assert.equal(response.status, 403);
  assert.equal(calls.findMessage, 0);
  assert.equal(calls.deleteMessage, 0);
});

for (const user of [
  { id: "owner", role: "OWNER" },
  { id: "owner", role: "STAFF" },
  { id: "admin", role: "SUPERADMIN" },
]) {
  test(`${user.role} with existing write permission can delete`, async () => {
    const { calls, remove } = fixture({ user });
    const response = await remove();
    assert.equal(response.status, 200);
    assert.equal(response.body.status, true);
    assert.equal(calls.deleteMessage, 1);
    assert.equal(calls.deleteArgs.where.id, "schedule-1");
    assert.equal(calls.deleteArgs.where.status.not, "PROCESSING");
  });
}

test("unrelated and unauthenticated users cannot delete", async () => {
  for (const user of [{ id: "other", role: "OWNER" }, null]) {
    const { calls, remove } = fixture({ user });
    assert.equal((await remove()).status, user ? 403 : 401);
    assert.equal(calls.findMessage, 0);
    assert.equal(calls.deleteMessage, 0);
  }
});

test("authorized deletion retains session and processing checks", async () => {
  for (const [message, deleted, expectedStatus, expectedDeletes] of [
    [null, 1, 404, 0],
    [{ session: { sessionId: "other-session" }, status: "PENDING" }, 1, 404, 0],
    [{ session: { sessionId: "session-1" }, status: "PROCESSING" }, 1, 409, 0],
    [{ session: { sessionId: "session-1" }, status: "PENDING" }, 0, 409, 1],
  ]) {
    const { calls, remove } = fixture({ user: { id: "owner", role: "OWNER" }, message, deleted });
    assert.equal((await remove()).status, expectedStatus);
    assert.equal(calls.deleteMessage, expectedDeletes);
  }
});

test("isolated mode rejects creation and editing before accessing the request or database", async () => {
  const deps = {
    "next/server": { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
    "@/lib/prisma": { prisma: {} },
    "@/lib/api-auth": {},
    "@/lib/scheduler-timezone": {},
    "@/lib/runtime-mode": { isControlledTestMode: () => false, isIsolatedDevMode: () => true },
    "moment-timezone": {},
  };
  const collection = loadModule("src/app/api/scheduler/[sessionId]/route.ts", deps);
  const item = loadModule("src/app/api/scheduler/[sessionId]/[scheduleId]/route.ts", deps);
  for (const action of [collection.POST, item.PUT]) {
    const result = await action({}, {});
    assert.equal(result.status, 503);
    assert.equal(result.body.error, "SCHEDULER_DISABLED");
  }
});

test("creation and editing recheck isolation after asynchronous authorization", async () => {
  for (const method of ["POST", "PUT"]) {
    let isolated = false;
    let writes = 0;
    const prisma = {
      session: { findUnique: async () => ({ id: "db-session" }) },
      systemConfig: { findUnique: async () => ({ timezone: "UTC" }) },
      scheduledMessage: {
        findUnique: async () => {
          isolated = true;
          return { session: { sessionId: "session-1" }, status: "PENDING" };
        },
        create: async () => { writes++; },
        updateMany: async () => { writes++; return { count: 1 }; },
      },
    };
    const deps = {
      "next/server": { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
      "@/lib/prisma": { prisma },
      "@/lib/api-auth": {
        getAuthenticatedUser: async () => ({ id: "owner", role: "OWNER" }),
        canSendSession: async () => { if (method === "POST") isolated = true; return true; },
      },
      "@/lib/scheduler-timezone": { resolveSchedulerTimezone: () => "UTC" },
      "@/lib/runtime-mode": { isControlledTestMode: () => false, isIsolatedDevMode: () => isolated },
      "moment-timezone": { default: { tz: () => ({ toDate: () => new Date("2030-01-01T00:00:00Z") }) } },
    };
    const path = method === "POST" ? "src/app/api/scheduler/[sessionId]/route.ts" : "src/app/api/scheduler/[sessionId]/[scheduleId]/route.ts";
    const route = loadModule(path, deps);
    const request = { json: async () => ({ jid: "synthetic", content: "test", sendAt: "2030-01-01" }) };
    const result = await route[method](request, { params: Promise.resolve({ sessionId: "session-1", scheduleId: "schedule-1" }) });
    assert.equal(result.status, 503);
    assert.equal(result.body.error, "SCHEDULER_DISABLED");
    assert.equal(writes, 0);
  }
});
