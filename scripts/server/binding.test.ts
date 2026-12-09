import { test } from "node:test";
import assert from "node:assert/strict";
import { getServerBinding } from "../../src/server/binding";

test("uses an explicitly configured loopback address", () => {
  assert.deepEqual(
    getServerBinding({ HOSTNAME: "127.0.0.1", PORT: "3030" }),
    { hostname: "127.0.0.1", port: 3030 },
  );
});

test("preserves an explicitly configured container bind address", () => {
  assert.deepEqual(
    getServerBinding({ HOSTNAME: "0.0.0.0", PORT: "3000" }),
    { hostname: "0.0.0.0", port: 3000 },
  );
});

test("defaults to loopback when no hostname is configured", () => {
  assert.deepEqual(
    getServerBinding({ HOSTNAME: undefined, PORT: undefined }),
    { hostname: "localhost", port: 3030 },
  );
});

test("uses a configured port", () => {
  assert.deepEqual(
    getServerBinding({ HOSTNAME: "127.0.0.1", PORT: "4321" }),
    { hostname: "127.0.0.1", port: 4321 },
  );
});

test("preserves container binding in production configuration", () => {
  const productionEnv = {
    NODE_ENV: "production",
    HOSTNAME: "0.0.0.0",
    PORT: "3000",
  };

  assert.deepEqual(getServerBinding(productionEnv), {
    hostname: "0.0.0.0",
    port: 3000,
  });
});
