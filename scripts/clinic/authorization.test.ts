import { test } from "node:test";
import assert from "node:assert/strict";
import { authorizeClinicActor, hasClinicAccess, hasValidClinicOrigin } from "../../src/lib/clinic/authorization";

test("clinic API accepts only the configured operator roles", async t => {
  for (const role of ["OWNER", "STAFF", "SUPERADMIN"]) {
    await t.test(`${role} can access clinic operations`, () => {
      assert.equal(hasClinicAccess(role), true);
    });
  }

  for (const role of ["", "UNKNOWN", "PATIENT"]) {
    await t.test(`${JSON.stringify(role)} is denied clinic access`, () => {
      assert.equal(hasClinicAccess(role), false);
    });
  }

  await t.test("missing role is denied clinic access", () => {
    assert.equal(hasClinicAccess(undefined), false);
  });

  await t.test("missing and revoked sessions are rejected", async () => {
    let lookups = 0;
    const lookup = async () => { lookups++; return null; };
    assert.deepEqual(await authorizeClinicActor(undefined, lookup), { allowed: false, status: 401 });
    assert.deepEqual(await authorizeClinicActor("deleted-user", lookup), { allowed: false, status: 401 });
    assert.equal(lookups, 1);
  });

  await t.test("current database role overrides a stale JWT role", async () => {
    const currentUser = { id: "staff-user", role: "PATIENT" };
    assert.deepEqual(
      await authorizeClinicActor("staff-user", async () => currentUser),
      { allowed: false, status: 403 },
    );
  });

  await t.test("user lookup mismatch fails closed", async () => {
    assert.deepEqual(
      await authorizeClinicActor("expected-user", async () => ({ id: "different-user", role: "OWNER" })),
      { allowed: false, status: 401 },
    );
  });

  await t.test("current operator account and role are accepted", async () => {
    assert.deepEqual(
      await authorizeClinicActor("owner-user", async id => ({ id, role: "OWNER" })),
      { allowed: true, user: { id: "owner-user", role: "OWNER" } },
    );
  });

  await t.test("origin must exactly match the configured application origin", () => {
    assert.equal(hasValidClinicOrigin("https://app.example.test", "https://app.example.test/path"), true);
    assert.equal(hasValidClinicOrigin("https://attacker.example", "https://app.example.test"), false);
    assert.equal(hasValidClinicOrigin(null, "https://app.example.test"), false);
    assert.equal(hasValidClinicOrigin("not a url", "https://app.example.test"), false);
  });

  await t.test("loopback aliases of the same app instance are accepted", () => {
    assert.equal(hasValidClinicOrigin("http://localhost:3030", "http://127.0.0.1:3030"), true);
    assert.equal(hasValidClinicOrigin("http://127.0.0.1:3030", "http://localhost:3030"), true);
    assert.equal(hasValidClinicOrigin("http://localhost:3030", "http://localhost:3000"), false);
    assert.equal(hasValidClinicOrigin("https://localhost:3030", "http://127.0.0.1:3030"), false);
    assert.equal(hasValidClinicOrigin("http://localhost:3030", "https://app.example.test"), false);
  });
});
