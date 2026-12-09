import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { canDeleteSession } from "../../src/lib/session-deletion";

test("permanent session deletion requires ownership or SUPERADMIN", async t => {
  await t.test("owner can delete their own session", () => {
    assert.equal(canDeleteSession("owner-1", "OWNER", "owner-1"), true);
  });

  await t.test("SUPERADMIN can perform the existing administrative delete", () => {
    assert.equal(canDeleteSession("admin-1", "SUPERADMIN", "owner-1"), true);
  });

  await t.test("shared access alone does not grant deletion", () => {
    assert.equal(canDeleteSession("shared-1", "STAFF", "owner-1"), false);
  });

  await t.test("users without access or ownership cannot delete", () => {
    assert.equal(canDeleteSession("unrelated-1", "OWNER", "owner-1"), false);
  });

  await t.test("deletion route resolves the canonical session and authorizes before manager deletion", async () => {
    const route = await readFile(new URL("../../src/app/api/sessions/[sessionId]/settings/route.ts", import.meta.url), "utf8");
    const handler = route.match(/export async function DELETE\([\s\S]*$/)?.[0] || "";
    const lookupIndex = handler.indexOf("prisma.session.findUnique");
    const authorizationIndex = handler.indexOf("canDeleteSession");
    const deletionIndex = handler.indexOf("waManager.deleteSession");
    assert.ok(lookupIndex >= 0);
    assert.ok(authorizationIndex > lookupIndex);
    assert.ok(deletionIndex > authorizationIndex);
    assert.match(handler, /where:\s*\{\s*sessionId\s*\}/);
    assert.match(handler, /await waManager\.deleteSession\(session\.sessionId\)/);
    assert.match(handler, /getAuthenticatedUser\(request\)/);
  });
});
