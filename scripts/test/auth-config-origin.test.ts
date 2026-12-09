import { test } from "node:test";
import assert from "node:assert/strict";
import { authConfig, createCanonicalLoginUrl } from "../../src/auth.config";

const canonicalOrigin = "http://127.0.0.1:3030";
const redirect = authConfig.callbacks?.redirect;
const authorized = authConfig.callbacks?.authorized;
assert.ok(redirect, "auth config must define a redirect callback");
assert.ok(authorized, "auth config must define an authorized callback");

function restoreEnvironment(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test("redirect callback canonicalizes localhost URLs to the configured auth origin", async () => {
  const previousAuthUrl = process.env.AUTH_URL;
  const previousNextAuthUrl = process.env.NEXTAUTH_URL;
  delete process.env.AUTH_URL;
  process.env.NEXTAUTH_URL = canonicalOrigin;

  try {
    assert.equal(
      await redirect({
        url: "http://localhost:3030/dashboard?tab=chat",
        baseUrl: "http://localhost:3030",
      }),
      `${canonicalOrigin}/dashboard?tab=chat`,
    );
    assert.equal(
      await redirect({ url: "/dashboard", baseUrl: "http://localhost:3030" }),
      `${canonicalOrigin}/dashboard`,
    );
  } finally {
    restoreEnvironment("AUTH_URL", previousAuthUrl);
    restoreEnvironment("NEXTAUTH_URL", previousNextAuthUrl);
  }
});

test("redirect callback rejects external and protocol-relative redirect targets", async () => {
  const previousAuthUrl = process.env.AUTH_URL;
  const previousNextAuthUrl = process.env.NEXTAUTH_URL;
  delete process.env.AUTH_URL;
  process.env.NEXTAUTH_URL = canonicalOrigin;

  try {
    assert.equal(
      await redirect({
        url: "https://outside.example/path",
        baseUrl: "http://localhost:3030",
      }),
      canonicalOrigin,
    );
    assert.equal(
      await redirect({ url: "//outside.example/path", baseUrl: "http://localhost:3030" }),
      canonicalOrigin,
    );
  } finally {
    restoreEnvironment("AUTH_URL", previousAuthUrl);
    restoreEnvironment("NEXTAUTH_URL", previousNextAuthUrl);
  }
});

test("canonical login URL keeps the callback query and prefers AUTH_URL", () => {
  const previousAuthUrl = process.env.AUTH_URL;
  const previousNextAuthUrl = process.env.NEXTAUTH_URL;
  process.env.AUTH_URL = canonicalOrigin;
  process.env.NEXTAUTH_URL = "http://localhost:3030";

  try {
    const loginUrl = createCanonicalLoginUrl(
      "/dashboard?tab=chat",
      "http://localhost:3030",
    );
    assert.equal(loginUrl.origin, canonicalOrigin);
    assert.equal(loginUrl.searchParams.get("callbackUrl"), "/dashboard?tab=chat");
  } finally {
    restoreEnvironment("AUTH_URL", previousAuthUrl);
    restoreEnvironment("NEXTAUTH_URL", previousNextAuthUrl);
  }
});

test("dashboard authorization redirects to the canonical origin with its callback query", async () => {
  const previousAuthUrl = process.env.AUTH_URL;
  const previousNextAuthUrl = process.env.NEXTAUTH_URL;
  delete process.env.AUTH_URL;
  process.env.NEXTAUTH_URL = canonicalOrigin;

  try {
    const response = await authorized({
      auth: null,
      request: {
        nextUrl: new URL("http://localhost:3030/dashboard?tab=chat"),
        headers: new Headers(),
      } as unknown as Parameters<typeof authorized>[0]["request"],
    });
    assert.ok(response instanceof Response);
    const location = response.headers.get("location");
    assert.ok(location);
    const loginUrl = new URL(location);
    assert.equal(loginUrl.origin, canonicalOrigin);
    assert.equal(
      loginUrl.searchParams.get("callbackUrl"),
      "/dashboard?tab=chat",
    );
  } finally {
    restoreEnvironment("AUTH_URL", previousAuthUrl);
    restoreEnvironment("NEXTAUTH_URL", previousNextAuthUrl);
  }
});
