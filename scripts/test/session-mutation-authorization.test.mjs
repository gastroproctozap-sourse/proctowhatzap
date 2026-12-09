import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as crypto from "node:crypto";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);

// Evaluate the real TypeScript with only explicitly supplied dependencies.
function load(path, dependencies) {
  const url = new URL(`../../${path}`, import.meta.url);
  const source = readFileSync(url, "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const moduleObject = { exports: {} };
  vm.runInNewContext(js, {
    module: moduleObject, exports: moduleObject.exports, Buffer,
    require: name => {
      if (!Object.hasOwn(dependencies, name)) throw new Error(`Unexpected dependency: ${name}`);
      return dependencies[name];
    },
    console: { error() { throw new Error("Unexpected route error"); } },
  }, { filename: url.pathname });
  return moduleObject.exports;
}

const mutations = [
  ["groups/[sessionId]/create", "POST", "groupCreate"],
  ["groups/[sessionId]/invite/accept", "POST", "groupAcceptInvite"],
  ["groups/[sessionId]/[jid]/description", "PUT", "groupUpdateDescription"],
  ["groups/[sessionId]/[jid]/ephemeral", "PUT", "groupToggleEphemeral"],
  ["groups/[sessionId]/[jid]/invite", "PUT", "groupRevokeInvite"],
  ["groups/[sessionId]/[jid]/leave", "POST", "groupLeave"],
  ["groups/[sessionId]/[jid]/picture", "PUT", "updateProfilePicture"],
  ["groups/[sessionId]/[jid]/picture", "DELETE", "removeProfilePicture"],
  ["groups/[sessionId]/[jid]/settings", "PUT", "groupSettingUpdate"],
  ["groups/[sessionId]/[jid]/subject", "PUT", "groupUpdateSubject"],
  ["contacts/[sessionId]/[jid]/block", "POST", "updateBlockStatus"],
  ["contacts/[sessionId]/[jid]/unblock", "POST", "updateBlockStatus"],
  ["profile/[sessionId]/name", "PUT", "updateProfileName"],
  ["profile/[sessionId]/status", "PUT", "updateProfileStatus"],
  ["profile/[sessionId]/picture", "PUT", "updateProfilePicture"],
  ["profile/[sessionId]/picture", "DELETE", "removeProfilePicture"],
];
const chatActions = ["archive", "mute", "pin"];
const domain = load("src/modules/whatsapp/ai/attendance-domain.ts", { "node:crypto": crypto });
const { AttendanceService } = load("src/modules/whatsapp/ai/attendance-service.ts", {
  "node:crypto": crypto, "./attendance-domain": domain,
});
const validations = load("src/lib/validations.ts", { zod: require("zod") });

function fixture(user, options = {}) {
  const calls = [];
  const shared = options.shared ?? ["reader", "handler"].includes(user?.id);
  const prisma = {
    session: {
      findFirst: async ({ where }) => where.OR.some(item =>
        (item.id === "internal" || item.sessionId === "external") &&
        (!item.userId || item.userId === "owner")) ? { id: "internal" } : null,
    },
    sessionAccess: { findUnique: async () => shared ? { userId: user.id } : null },
  };
  const auth = load("src/lib/api-auth.ts", {
    "./prisma": { prisma }, "./auth": {}, "./logger": {},
    "./session-deletion": {}, "./session-privacy": {}, crypto,
  });
  const tx = {
    lockUsers: async () => user ? [{ id: user.id, role: user.role }] : [],
    lockSessionByExternalId: async id => id === "external" ?
      { id: "internal", ownerId: "owner", status: "CONNECTED" } : null,
    lockSessionAccess: async () => shared ? { canHandle: user.id === "handler" } : null,
    findAttendanceByConversation: async ({ remoteJid, jidHash }) =>
      remoteJid === "assigned@s.whatsapp.net" ? {
        remoteJid, jidHash, sessionId: "internal", state: "HUMAN_ACTIVE",
        assignedUserId: "handler", version: 1n,
      } : null,
  };
  const attendanceService = new AttendanceService({
    repository: { transaction: async fn => fn(tx) }, historyKeyForSession: () => { throw new Error("Unexpected history"); },
  });
  const socket = new Proxy({ user: { id: "self@s.whatsapp.net" } }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return async (...args) => { calls.push({ method: prop, args }); return "fixture"; };
    },
  });
  const deps = {
    "next/server": { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
    "@/lib/api-auth": { ...auth, getAuthenticatedUser: async () => user },
    "@/modules/whatsapp/manager": { waManager: { getInstance: () => { calls.push({ method: "getInstance" }); return { socket }; } } },
    "@/modules/whatsapp/ai/attendance-runtime-service": { attendanceService },
    "@/lib/validations": validations,
  };
  const body = {
    subject: "Example", participants: ["123@s.whatsapp.net"], inviteCode: "example",
    description: "Example", expiration: 0, setting: "locked",
    name: "Example", status: "Example", archive: true, mute: true, pin: true,
  };
  const image = { arrayBuffer: async () => new Uint8Array([1, 2]).buffer };
  const request = { json: async () => body, formData: async () => ({ get: () => image }) };
  const invoke = (path, method, jid = "assigned%40s.whatsapp.net", requestBody = body) =>
    load(`src/app/api/${path}/route.ts`, deps)[method]({ ...request, json: async () => requestBody }, {
      params: Promise.resolve({ sessionId: "external", jid }),
    });
  return { calls, auth, invoke };
}

const users = {
  reader: { id: "reader", role: "STAFF", authMethod: "session" },
  handler: { id: "handler", role: "STAFF", authMethod: "session" },
  owner: { id: "owner", role: "OWNER", authMethod: "session" },
  ownerStaff: { id: "owner", role: "STAFF", authMethod: "apiKey" },
  admin: { id: "admin", role: "SUPERADMIN", authMethod: "apiKey" },
};

for (const [path, method, socketMethod] of mutations) {
  test(`${method} ${path}: only owner or superadmin mutates`, async () => {
    for (const name of ["reader", "handler", "owner", "ownerStaff", "admin"]) {
      const { calls, auth, invoke } = fixture(users[name]);
      assert.equal(await auth.canAccessSession(users[name].id, users[name].role, "external"), true);
      const permitted = !["reader", "handler"].includes(name);
      assert.equal((await invoke(path, method)).status, permitted ? 200 : 403, name);
      assert.deepEqual(calls.map(call => call.method), permitted ? ["getInstance", socketMethod] : [], name);
    }
    const anonymous = fixture(null);
    assert.equal((await anonymous.invoke(path, method)).status, 401);
    assert.deepEqual(anonymous.calls, []);
    const outsider = fixture({ id: "other", role: "OWNER", authMethod: "session" });
    assert.equal((await outsider.invoke(path, method)).status, 403);
    assert.deepEqual(outsider.calls, []);
  });
}

test("shared readers retain GET group invite access", async () => {
  const { calls, invoke } = fixture(users.reader);
  assert.equal((await invoke("groups/[sessionId]/[jid]/invite", "GET")).status, 200);
  assert.deepEqual(calls.map(call => call.method), ["getInstance", "groupInviteCode"]);
});

test("label removal is scoped to labels from the requested session", async () => {
  const deletions = [];
  const route = load("src/app/api/labels/[sessionId]/chat/[jid]/labels/route.ts", {
    "next/server": {
      NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) },
    },
    "@/lib/api-auth": {
      getAuthenticatedUser: async () => users.owner,
      canAccessSession: async () => true,
    },
    "@/lib/prisma": {
      prisma: {
        chatLabel: {
          deleteMany: async ({ where }) => { deletions.push(where); return { count: 0 }; },
          findMany: async () => [],
        },
      },
    },
    "@/modules/whatsapp/ai/attendance-runtime-service": {
      attendanceService: { getAttendance: async () => ({ ok: true }) },
    },
    "@/lib/controlled-label-guard": { isControlledTf02LabelBlocked: async () => false },
  });
  const response = await route.PUT(
    { json: async () => ({ labelIds: ["foreign-label"], action: "remove" }) },
    { params: Promise.resolve({ sessionId: "internal", jid: "assigned%40s.whatsapp.net" }) },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(deletions)), [{
    labelId: { in: ["foreign-label"] },
    chatJid: "assigned@s.whatsapp.net",
    label: { sessionId: "internal" },
  }]);
});

for (const action of chatActions) {
  test(`chat ${action}: conversation authorization precedes WhatsApp`, async () => {
    const path = `chat/[sessionId]/[jid]/${action}`;
    for (const [name, jid, shared, expected] of [
      ["reader", undefined, true, 403],
      ["handler", undefined, true, 200],
      ["handler", "other%40s.whatsapp.net", true, 403],
      ["handler", undefined, false, 403],
      ["owner", undefined, false, 200],
      ["ownerStaff", undefined, false, 200],
      ["admin", undefined, false, 200],
    ]) {
      const { calls, invoke } = fixture(users[name], { shared });
      assert.equal((await invoke(path, "PUT", jid)).status, expected, `${name} ${jid}`);
      assert.deepEqual(calls.map(call => call.method), expected === 200 ? ["getInstance", "chatModify"] : []);
      if (expected === 200) assert.equal(calls[1].args[1], "assigned@s.whatsapp.net");
    }

    test("presence uses session ownership for global state and attendance for chat state", async () => {
      const path = "chat/[sessionId]/[jid]/presence";
      for (const presence of ["available", "unavailable", "composing", "recording", "paused"]) {
        const global = ["available", "unavailable"].includes(presence);
        for (const [name, jid, shared, expected] of [
          ["reader", undefined, true, 403],
          ["handler", undefined, true, global ? 403 : 200],
          ["handler", "other%40s.whatsapp.net", true, 403],
          ["handler", undefined, false, 403],
          ["owner", undefined, false, 200],
          ["ownerStaff", undefined, false, 200],
          ["admin", undefined, false, 200],
        ]) {
          const { calls, invoke } = fixture(users[name], { shared });
          assert.equal((await invoke(path, "POST", jid, { presence })).status, expected, `${presence} ${name} ${jid}`);
          assert.deepEqual(calls.map(call => call.method), expected === 200 ? ["getInstance", "sendPresenceUpdate"] : []);
          if (expected === 200) assert.deepEqual(calls[1].args, [presence, "assigned@s.whatsapp.net"]);
        }
        const apiHandler = fixture({ ...users.handler, authMethod: "apiKey" });
        assert.equal((await apiHandler.invoke(path, "POST", undefined, { presence })).status, 403);
        assert.deepEqual(apiHandler.calls, []);
      }
    });
    const apiHandler = fixture({ ...users.handler, authMethod: "apiKey" });
    assert.equal((await apiHandler.invoke(path, "PUT")).status, 403);
    assert.deepEqual(apiHandler.calls, []);
  });
}
