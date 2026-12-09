import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

// Load the real modules with only explicitly simulated dependencies.
function loadModule(path, dependencies) {
  const filename = new URL(`../../${path}`, import.meta.url);
  const source = readFileSync(filename, "utf8");
  const javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const moduleObject = { exports: {} };
  const require = name => {
    if (!Object.hasOwn(dependencies, name)) throw new Error(`Unexpected import: ${name}`);
    return dependencies[name];
  };
  vm.runInNewContext(javascript, { module: moduleObject, exports: moduleObject.exports, require, URL, process: { env: {} }, console }, { filename: filename.pathname });
  return moduleObject.exports;
}

function fixture() {
  let session = null;
  let specCalls = 0;
  const user = { id: "user-1", role: "STAFF" };
  const prisma = { user: { findUnique: async ({ where }) =>
    where.apiKey === "valid-key" || where.id === user.id ? user : null,
  } };
  const auth = async () => session;
  const apiAuth = loadModule("src/lib/api-auth.ts", {
    "./prisma": { prisma }, "./auth": { auth }, "./logger": { logger: { error() {} } },
    "./session-deletion": {}, "./session-privacy": {}, crypto: {},
  });
  const NextResponse = {
    json: (body, options = {}) => ({ body, status: options.status ?? 200, headers: options.headers }),
    next: () => ({ status: 200 }),
    redirect: url => ({ status: 307, url: String(url) }),
  };
  const docs = loadModule("src/app/api/docs/route.ts", {
    "next/server": { NextResponse }, "@/lib/api-auth": apiAuth,
    "@/lib/swagger": { getApiDocs: () => { specCalls++; return { openapi: "3.0.0" }; } },
  });
  const proxy = loadModule("src/proxy.ts", {
    "next/server": { NextResponse }, "@/lib/auth": { auth }, "@/lib/api-auth": apiAuth,
    "@/auth.config": {
      createCanonicalLoginUrl(callbackUrl, fallbackOrigin) {
        const loginUrl = new URL("/auth/login", fallbackOrigin);
        loginUrl.searchParams.set("callbackUrl", callbackUrl);
        return loginUrl;
      },
      getCanonicalOrigin: fallbackOrigin => new URL(fallbackOrigin).origin,
    },
  });
  const client = () => null;
  const page = loadModule("src/app/swagger/page.tsx", {
    "next/navigation": { redirect: url => { throw new Error(`redirect:${url}`); } },
    "@/lib/api-auth": apiAuth,
    "./swagger-client": { default: client, __esModule: true },
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }) },
  });
  const request = (path, key) => {
    const url = new URL(`http://localhost${path}`);
    return { url: String(url), nextUrl: url, headers: new Headers(key ? { "x-api-key": key } : {}) };
  };
  return {
    setSession: value => { session = value; }, user, docs, proxy, page, request,
    specCalls: () => specCalls, client,
  };
}

test("spec denies absent or invalid keys, and accepts a validated key or live session", async () => {
  const f = fixture();
  for (const key of [undefined, "invalid-key"]) {
    const response = await f.docs.GET(f.request("/api/docs", key));
    assert.equal(response.status, 401);
    assert.equal(response.headers["Cache-Control"], "private, no-store");
    assert.equal(f.specCalls(), 0);
  }
  const keyResponse = await f.docs.GET(f.request("/api/docs", "valid-key"));
  assert.equal(keyResponse.status, 200);
  assert.equal(keyResponse.body.openapi, "3.0.0");
  assert.equal(keyResponse.headers["Cache-Control"], "private, no-store");
  f.setSession({ user: { id: f.user.id } });
  assert.equal((await f.docs.GET(f.request("/api/docs", "invalid-key"))).status, 200);
  assert.equal((await f.docs.GET(f.request("/api/docs"))).status, 200);
  f.setSession({ user: { id: "deleted-user" } });
  assert.equal((await f.docs.GET(f.request("/api/docs"))).status, 401);
});

test("proxy validates keys before passing API requests and retains session fallback", async () => {
  const f = fixture();
  for (const path of ["/api/docs", "/api/sessions"]) {
    for (const key of [undefined, "invalid-key"]) {
      assert.equal((await f.proxy.proxy(f.request(path, key))).status, 401);
    }
    assert.equal((await f.proxy.proxy(f.request(path, "valid-key"))).status, 200);
    f.setSession({ user: { id: f.user.id } });
    assert.equal((await f.proxy.proxy(f.request(path, "invalid-key"))).status, 200);
    f.setSession(null);
  }
  assert.equal((await f.proxy.proxy(f.request("/api/auth/session"))).status, 200);
});

test("Swagger page checks the server-side user before rendering", async () => {
  const f = fixture();
  await assert.rejects(f.page.default(), /redirect:\/auth\/login\?callbackUrl=%2Fswagger/);
  f.setSession({ user: { id: "deleted-user" } });
  await assert.rejects(f.page.default(), /redirect:/);
  f.setSession({ user: { id: f.user.id } });
  assert.equal((await f.page.default()).type, f.client);
});
