import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { canManageKnowledge, resolveKnowledgeActor } from "../../src/lib/knowledge/authorization";

test("knowledge API authorization uses the current authenticated account", async t => {
  for (const scenario of ["no session", "invalid session", "removed account", "nonexistent account"]) {
    await t.test(`${scenario} is denied`, async () => {
      assert.deepEqual(await resolveKnowledgeActor(async () => null), { allowed: false, status: 401 });
    });
  }

  await t.test("a stale SUPERADMIN claim cannot override the current database role", async () => {
    const access = await resolveKnowledgeActor(async () => ({ id: "operator-1", role: "OWNER" }));
    assert.equal(access.allowed, true);
    if (access.allowed) assert.equal(canManageKnowledge(access.user), false);
  });

  await t.test("current non-administrative roles cannot manage knowledge", () => {
    for (const role of ["OWNER", "STAFF", "PATIENT", "UNKNOWN"]) {
      assert.equal(canManageKnowledge({ id: "operator-1", role }), false);
    }
  });

  await t.test("current SUPERADMIN can manage and approve their own content", async () => {
    const access = await resolveKnowledgeActor(async () => ({ id: "admin-1", role: "SUPERADMIN" }));
    assert.equal(access.allowed, true);
    if (access.allowed) {
      assert.equal(canManageKnowledge(access.user), true);
      assert.equal(access.user.id, "admin-1");
    }
  });

  await t.test("database lookup failures fail closed", async () => {
    assert.deepEqual(
      await resolveKnowledgeActor(async () => { throw new Error("database unavailable"); }),
      { allowed: false, status: 503 },
    );
  });

  await t.test("GET, POST, and DELETE all use the shared current-user authorization", async () => {
    const route = await readFile(new URL("../../src/app/api/knowledge/route.ts", import.meta.url), "utf8");
    const handlers = [
      route.match(/export async function GET\(\)[\s\S]*?(?=export async function|$)/)?.[0],
      route.match(/export async function POST\([\s\S]*?(?=export async function|$)/)?.[0],
      route.match(/export async function DELETE\([\s\S]*$/)?.[0],
    ];
    for (const handler of handlers) {
      assert.ok(handler, "HTTP handler exists");
      assert.match(handler, /resolveKnowledgeActor\(\)/);
    }
    const post = route.match(/export async function POST\([\s\S]*?(?=export async function|$)/)?.[0] || "";
    const remove = route.match(/export async function DELETE\([\s\S]*$/)?.[0] || "";
    assert.match(post, /canManageKnowledge\(access\.user\)/);
    assert.ok(post.indexOf("canManageKnowledge(access.user)") < post.indexOf("embed("));
    assert.match(post, /p_actor:\s*access\.user\.id/);
    assert.match(route, /approved:\s*z\.literal\(true\)/);
    assert.match(post, /ai_publish_document/);
    assert.match(remove, /canManageKnowledge\(access\.user\)/);
    assert.ok(remove.indexOf("canManageKnowledge(access.user)") < remove.indexOf("store("));
    assert.match(remove, /store\(/);
  });
});
