import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { pathToFileURL } from "node:url";

function loadProxy(env, auth) {
  const filename = pathToFileURL(`${process.cwd()}/src/proxy.ts`);
  const source = readFileSync(filename, "utf8");
  const javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const moduleObject = { exports: {} };
  const nextResponse = {
    next: () => ({ kind: "next" }),
    json: (body, options) => ({ kind: "json", body, status: options?.status }),
    redirect: url => ({ kind: "redirect", url: String(url) }),
  };
  const dependencies = {
    "@/lib/auth": { auth },
    "@/lib/api-auth": { validateApiKey: async () => null },
    "@/auth.config": {
      createCanonicalLoginUrl(callbackUrl, fallbackOrigin) {
        const configuredUrl = env.AUTH_URL?.trim() || env.NEXTAUTH_URL?.trim();
        const origin = configuredUrl ? new URL(configuredUrl).origin : new URL(fallbackOrigin).origin;
        const loginUrl = new URL("/auth/login", origin);
        loginUrl.searchParams.set("callbackUrl", callbackUrl);
        return loginUrl;
      },
      getCanonicalOrigin(fallbackOrigin) {
        const configuredUrl = env.AUTH_URL?.trim() || env.NEXTAUTH_URL?.trim();
        return configuredUrl ? new URL(configuredUrl).origin : new URL(fallbackOrigin).origin;
      },
    },
    "next/server": { NextResponse: nextResponse },
  };
  const require = name => {
    if (!Object.hasOwn(dependencies, name)) throw new Error(`Unexpected import: ${name}`);
    return dependencies[name];
  };
  vm.runInNewContext(javascript, {
    module: moduleObject,
    exports: moduleObject.exports,
    require,
    process: { env },
    URL,
    console,
  }, { filename: filename.pathname });
  return moduleObject.exports.proxy;
}

function request(pathname, cookie = "") {
  const url = new URL(`http://127.0.0.1${pathname}`);
  return { url: String(url), nextUrl: url, headers: new Headers({ cookie }) };
}

test("src uses the proxy convention without a conflicting src middleware", () => {
  const extensions = ["js", "jsx", "ts", "tsx"];
  for (const extension of extensions) {
    assert.equal(existsSync(`src/middleware.${extension}`), false);
    if (extension !== "ts") assert.equal(existsSync(`src/proxy.${extension}`), false);
  }
  assert.equal(existsSync("src/proxy.ts"), true);
});

test("browser fixtures remain restricted to explicit local test mode", async () => {
  let authCalls = 0;
  const auth = async () => {
    authCalls++;
    return null;
  };
  const proxy = loadProxy({
    WA_AKG_TEST_MODE: "true",
    WA_AKG_BROWSER_TEST_MODE: "true",
  }, auth);
  const allowed = await proxy(request(
    "/dashboard/chat",
    "wa-akg-browser-user=handler-a",
  ));
  assert.equal(allowed.kind, "next");
  assert.equal(authCalls, 0);

  const denied = await proxy(request("/dashboard/chat"));
  assert.equal(denied.kind, "redirect");
  assert.equal(authCalls, 1);
});

test("browser fixture cookie is not an authentication bypass in normal mode", async () => {
  const proxy = loadProxy({}, async () => null);
  const response = await proxy(request(
    "/dashboard/chat",
    "wa-akg-browser-user=owner",
  ));
  assert.equal(response.kind, "redirect");
});

test("proxy redirects use the canonical origin and preserve the callback query", async () => {
  const proxy = loadProxy({
    NEXTAUTH_URL: "http://127.0.0.1:3030",
  }, async () => null);
  const response = await proxy(request("/dashboard/chat?filter=unread"));
  const redirectUrl = new URL(response.url);

  assert.equal(response.kind, "redirect");
  assert.equal(redirectUrl.origin, "http://127.0.0.1:3030");
  assert.equal(
    redirectUrl.searchParams.get("callbackUrl"),
    "/dashboard/chat?filter=unread",
  );
});
