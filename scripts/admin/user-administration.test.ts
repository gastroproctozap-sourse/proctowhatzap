import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createAdminUserWithStore,
  deleteAdminUserWithStore,
  type AdminUserStore,
  type AdminUserTransaction,
  type LockedUser,
  type UserCreate,
  type UserUpdate,
  updateAdminUserWithStore,
} from "../../src/lib/admin-user-operations";
import { readFile } from "node:fs/promises";

class FakeStore implements AdminUserStore {
  users = new Map<string, LockedUser>();
  activeHandlerAssignments = new Set<string>();
  ownedSessions = new Set<string>();
  apiKeys = new Map<string, string>();
  writes = 0;
  failLock = false;
  failMutation = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(users: LockedUser[]) {
    for (const user of users) this.users.set(user.id, { ...user });
  }

  async transaction<T>(operation: (tx: AdminUserTransaction) => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.queue;
    this.queue = new Promise<void>(resolve => { release = resolve; });
    await previous;
    const before = new Map([...this.users].map(([id, user]) => [id, { ...user }]));
    const tx: AdminUserTransaction = {
      lockSuperAdmins: async () => {
        if (this.failLock) throw new Error("simulated lock query failure");
        return [...this.users.values()].filter(user => user.role === "SUPERADMIN").map(({ id }) => ({ id }));
      },
      lockUser: async id => this.users.get(id) ?? null,
      lockOwnedSessions: async userId => this.ownedSessions.has(userId) ? 1 : 0,
      lockActiveHandlerAssignments: async userId =>
        this.activeHandlerAssignments.has(userId) ? 1 : 0,
      createUser: async data => {
        if (this.failMutation) throw new Error("simulated transaction failure");
        const id = String(data.email);
        this.users.set(id, { id, role: data.role ?? "OWNER" });
        this.writes++;
        return { id };
      },
      updateUser: async (id, data) => {
        const user = this.users.get(id)!;
        const role = data.role === "SUPERADMIN" || data.role === "OWNER" || data.role === "STAFF"
          ? data.role
          : user.role;
        this.users.set(id, { ...user, role });
        if (data.apiKey === null) this.apiKeys.delete(id);
        this.writes++;
        if (this.failMutation) throw new Error("simulated transaction failure");
        return { ...this.users.get(id)! };
      },
      deleteUser: async id => {
        this.users.delete(id);
        this.writes++;
        if (this.failMutation) throw new Error("simulated transaction failure");
      },
    };
    try {
      return await operation(tx);
    } catch (error) {
      this.users = before;
      this.writes = 0;
      throw error;
    } finally {
      release();
    }
  }
}

const userData: UserUpdate = { name: "Updated" };
const newUser: UserCreate = { name: "New user", email: "new@example.test", password: "hashed", role: "OWNER" };

test("user administration preserves at least one current SUPERADMIN transactionally", async t => {
  await t.test("SUPERADMIN can update an ordinary user", async () => {
    const store = new FakeStore([{ id: "admin", role: "SUPERADMIN" }, { id: "owner", role: "OWNER" }]);
    const result = await updateAdminUserWithStore(store, "owner", { ...userData, role: "STAFF" }, "admin");
    assert.equal(result.ok, true);
    assert.equal(store.users.get("owner")?.role, "STAFF");
  });

  for (const role of ["OWNER", "STAFF"] as const) {
    await t.test(`${role} cannot change user roles`, async () => {
      const store = new FakeStore([{ id: "admin", role: "SUPERADMIN" }, { id: "actor", role }, { id: "target", role: "OWNER" }]);
      const result = await updateAdminUserWithStore(store, "target", { role: "SUPERADMIN" }, "actor");
      assert.deepEqual(result, { ok: false, reason: "forbidden" });
      assert.equal(store.writes, 0);
    });
  }

  await t.test("the only SUPERADMIN cannot demote their own account", async () => {
    const store = new FakeStore([{ id: "admin", role: "SUPERADMIN" }]);
    const result = await updateAdminUserWithStore(store, "admin", { role: "OWNER" }, "admin");
    assert.deepEqual(result, { ok: false, reason: "last_superadmin" });
    assert.equal(store.users.get("admin")?.role, "SUPERADMIN");
    assert.equal(store.writes, 0);
  });

  await t.test("a SUPERADMIN may demote another when one remains", async () => {
    const store = new FakeStore([{ id: "admin-1", role: "SUPERADMIN" }, { id: "admin-2", role: "SUPERADMIN" }]);
    const result = await updateAdminUserWithStore(store, "admin-2", { role: "OWNER" }, "admin-1");
    assert.equal(result.ok, true);
    assert.equal([...store.users.values()].filter(user => user.role === "SUPERADMIN").length, 1);
  });

  await t.test("the last SUPERADMIN cannot be deleted", async () => {
    const store = new FakeStore([{ id: "admin", role: "SUPERADMIN" }, { id: "owner", role: "OWNER" }]);
    const result = await deleteAdminUserWithStore(store, "admin", "admin");
    assert.deepEqual(result, { ok: false, reason: "self_delete" });
    assert.equal(store.users.get("admin")?.role, "SUPERADMIN");
    assert.equal(store.writes, 0);
  });

  await t.test("an administrator can delete a non-unique SUPERADMIN", async () => {
    const store = new FakeStore([{ id: "admin-1", role: "SUPERADMIN" }, { id: "admin-2", role: "SUPERADMIN" }]);
    const result = await deleteAdminUserWithStore(store, "admin-2", "admin-1");
    assert.deepEqual(result, { ok: true, value: undefined });
    assert.equal([...store.users.values()].filter(user => user.role === "SUPERADMIN").length, 1);
  });

  await t.test("a handler with active HUMAN_ACTIVE assignments cannot be deleted", async () => {
    const store = new FakeStore([{ id: "admin", role: "SUPERADMIN" }, { id: "handler", role: "STAFF" }]);
    store.activeHandlerAssignments.add("handler");
    const result = await deleteAdminUserWithStore(store, "handler", "admin");
    assert.deepEqual(result, { ok: false, reason: "active_handler" });
    assert.equal(store.users.has("handler"), true);
    assert.equal(store.writes, 0);
  });

  await t.test("an OWNER with a session cannot be deleted when another handler owns the active attendance", async () => {
    const store = new FakeStore([
      { id: "admin", role: "SUPERADMIN" },
      { id: "owner-with-session", role: "OWNER" },
      { id: "other-handler", role: "STAFF" },
    ]);
    store.ownedSessions.add("owner-with-session");
    store.activeHandlerAssignments.add("other-handler");

    const result = await deleteAdminUserWithStore(store, "owner-with-session", "admin");

    assert.deepEqual(result, { ok: false, reason: "owned_sessions" });
    assert.equal(store.users.has("owner-with-session"), true);
    assert.equal(store.ownedSessions.has("owner-with-session"), true);
    assert.equal(store.activeHandlerAssignments.has("other-handler"), true);
    assert.equal(store.writes, 0);
  });

  await t.test("password updates revoke the prior API key without changing the user response", async () => {
    const store = new FakeStore([{ id: "admin", role: "SUPERADMIN" }, { id: "target", role: "OWNER" }]);
    store.apiKeys.set("target", "synthetic-old-key");
    const result = await updateAdminUserWithStore(
      store,
      "target",
      { password: "synthetic-new-hash", apiKey: null },
      "admin",
    );
    assert.equal(result.ok, true);
    assert.equal(store.apiKeys.has("target"), false);
    assert.deepEqual(result, { ok: true, value: { id: "target", role: "OWNER" } });
  });

  await t.test("concurrent removals serialize and never leave zero administrators", async () => {
    const store = new FakeStore([{ id: "admin-1", role: "SUPERADMIN" }, { id: "admin-2", role: "SUPERADMIN" }]);
    const results = await Promise.all([
      deleteAdminUserWithStore(store, "admin-2", "admin-1"),
      deleteAdminUserWithStore(store, "admin-1", "admin-2"),
    ]);
    assert.equal(results.filter(result => result.ok).length, 1);
    assert.equal([...store.users.values()].filter(user => user.role === "SUPERADMIN").length, 1);
  });

  await t.test("API key actors with insufficient current role are denied without writes", async () => {
    const store = new FakeStore([{ id: "actor", role: "STAFF" }, { id: "target", role: "OWNER" }]);
    const result = await deleteAdminUserWithStore(store, "target", "actor");
    assert.deepEqual(result, { ok: false, reason: "forbidden" });
    assert.equal(store.writes, 0);
  });

  await t.test("removed actors and stale SUPERADMIN claims are rejected using current role", async () => {
    const removed = new FakeStore([{ id: "target", role: "OWNER" }]);
    assert.deepEqual(await deleteAdminUserWithStore(removed, "target", "missing-admin"), { ok: false, reason: "forbidden" });
    const demoted = new FakeStore([{ id: "actor", role: "OWNER" }, { id: "target", role: "OWNER" }]);
    assert.deepEqual(await updateAdminUserWithStore(demoted, "target", { role: "STAFF" }, "actor"), { ok: false, reason: "forbidden" });
    assert.equal(demoted.writes, 0);
  });

  await t.test("authorization lock failures abort before writes", async () => {
    const store = new FakeStore([{ id: "admin", role: "SUPERADMIN" }, { id: "target", role: "OWNER" }]);
    store.failLock = true;
    await assert.rejects(updateAdminUserWithStore(store, "target", { role: "STAFF" }, "admin"));
    assert.equal(store.writes, 0);
  });

  await t.test("transaction failures roll back partial changes", async () => {
    const store = new FakeStore([{ id: "admin", role: "SUPERADMIN" }, { id: "target", role: "OWNER" }]);
    store.failMutation = true;
    await assert.rejects(updateAdminUserWithStore(store, "target", { role: "STAFF" }, "admin"));
    assert.equal(store.users.get("target")?.role, "OWNER");
  });

  await t.test("creation revalidates the actor under the same administrator lock", async () => {
    const store = new FakeStore([{ id: "admin", role: "SUPERADMIN" }]);
    const result = await createAdminUserWithStore(store, newUser, "admin");
    assert.equal(result.ok, true);
    assert.equal(store.users.get("new@example.test")?.role, "OWNER");
  });

  await t.test("production operations use the same locked transaction for route mutations", async () => {
    const [operations, schema, createRoute, updateRoute] = await Promise.all([
      readFile(new URL("../../src/lib/admin-user-operations.ts", import.meta.url), "utf8"),
      readFile(new URL("../../prisma/schema.prisma", import.meta.url), "utf8"),
      readFile(new URL("../../src/app/api/users/route.ts", import.meta.url), "utf8"),
      readFile(new URL("../../src/app/api/users/[id]/route.ts", import.meta.url), "utf8"),
    ]);
    assert.match(schema, /model User \{[\s\S]*?@@map\("user"\)/);
    assert.match(schema, /model Session \{[\s\S]*?@@map\("session"\)/);
    assert.match(schema, /model ConversationAttendance \{[\s\S]*?@@map\("conversationattendance"\)/);
    assert.match(operations, /listAppUsers/);
    assert.match(operations, /findAppUserById/);
    assert.match(operations, /prisma\.session\.count/);
    assert.match(operations, /prisma\.conversationAttendance\.count/);
    assert.match(operations, /createAppUser/);
    assert.match(operations, /updateAppUser/);
    assert.match(operations, /deleteAppUser/);
    assert.match(createRoute, /createAdminUser\([\s\S]*user\.id\)/);
    assert.match(updateRoute, /updateAdminUser\(id, updateData, user\.id\)/);
    assert.match(updateRoute, /deleteAdminUser\(id, user\.id\)/);
    assert.match(updateRoute, /updateData\.apiKey = null/);
    assert.match(updateRoute, /role !== undefined \|\| password !== undefined/);
    assert.match(createRoute, /getAuthenticatedUser\(request\)/);
    assert.match(updateRoute, /getAuthenticatedUser\(request\)/);
  });
});
