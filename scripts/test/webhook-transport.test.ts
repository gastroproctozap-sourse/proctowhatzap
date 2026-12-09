import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { redactWebhookRequestHeaders, redactWebhookUrl, requestWebhook } from "../../src/lib/webhook-transport";

type Dependencies = NonNullable<Parameters<typeof requestWebhook>[4]>;
type Dial = NonNullable<Dependencies["request"]>;
type Options = Parameters<Dial>[0];

const ok = { status: 200, statusText: "OK", headers: {}, body: "ok", ok: true };
const headers = { "Content-Type": "application/json", "X-Webhook-Signature": "signature", "User-Agent": "test" };

function fake(addresses = [{ address: "8.8.8.8", family: 4 as const }]) {
    const calls: Options[] = [];
    const deps: Dependencies = {
        resolve: async () => addresses,
        request: async options => { calls.push(options); return ok; },
    };
    return { deps, calls };
}

test("public addresses are resolved once and pinned in the transport", async () => {
    const { deps, calls } = fake();
    let lookups = 0;
    deps.resolve = async () => {
        lookups++;
        return lookups === 1 ? [{ address: "8.8.8.8", family: 4 }] : [{ address: "127.0.0.1", family: 4 }];
    };
    assert.equal((await requestWebhook("https://example.com/hook?x=1", "{}", headers, 1000, deps)).ok, true);
    assert.equal(lookups, 1);
    assert.equal(calls[0].address.address, "8.8.8.8");
    assert.equal(calls[0].url.hostname, "example.com");
    assert.equal(calls[0].url.search, "?x=1");
    const v6 = fake();
    v6.deps.resolve = async () => [{ address: "2606:4700:4700::1111", family: 6 }];
    await requestWebhook("https://example.com/", "{}", headers, 1000, v6.deps);
    assert.equal(v6.calls[0].address.family, 6);
});

test("private, special, mapped, and mixed DNS addresses fail closed", async () => {
    const blocked = [
        "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.1.1",
        "172.16.0.1", "192.168.1.1", "192.0.2.1", "198.18.0.1",
        "224.0.0.1", "240.0.0.1", "::", "::1", "fc00::1", "fe80::1",
        "ff02::1", "2001:db8::1", "2002:0808:0808::1",
        "::ffff:127.0.0.1", "::ffff:8.8.8.8",
    ];
    for (const address of blocked) {
        const { deps, calls } = fake();
        const host = address.includes(":") ? `[${address}]` : address;
        await assert.rejects(requestWebhook(`http://${host}/`, "{}", headers, 1000, deps), /not permitted/, address);
        assert.equal(calls.length, 0, address);
    }
    const { deps, calls } = fake();
    deps.resolve = async () => [{ address: "8.8.8.8", family: 4 }, { address: "::1", family: 6 }];
    await assert.rejects(requestWebhook("https://example.com/", "{}", headers, 1000, deps), /not permitted/);
    assert.equal(calls.length, 0);
    deps.resolve = async () => [];
    await assert.rejects(requestWebhook("https://example.com/", "{}", headers, 1000, deps), /not permitted/);
});

test("invalid URL and credentials are rejected before resolution", async () => {
    const { deps, calls } = fake();
    deps.resolve = async () => { throw new Error("should not resolve"); };
    for (const url of ["not a url", "file:///etc/passwd", "http://user:pass@example.com/", "http://@example.com/", "http://bad host/"]) {
        await assert.rejects(requestWebhook(url, "{}", headers, 1000, deps), /Invalid webhook URL/);
    }
    assert.equal(calls.length, 0);
});

test("redirects revalidate each address and never forward signatures across origins", async () => {
    const { deps, calls } = fake();
    deps.resolve = async hostname => hostname === "internal.example"
        ? [{ address: "10.0.0.1", family: 4 }] : [{ address: "8.8.8.8", family: 4 }];
    deps.request = async options => {
        calls.push(options);
        return { ...ok, status: 307, headers: { location: "http://internal.example/" } };
    };
    await assert.rejects(requestWebhook("https://example.com/", "{}", headers, 1000, deps), /not permitted/);
    assert.equal(calls.length, 1);

    calls.length = 0;
    deps.request = async options => {
        calls.push(options);
        return calls.length === 1
            ? { ...ok, status: 307, headers: { location: "https://other.example/hook" } }
            : ok;
    };
    await requestWebhook("https://example.com/", "{}", headers, 1000, deps);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].headers["X-Webhook-Signature"], undefined);
    assert.equal(calls[1].body, "{}");
});

test("redirect limit and invalid redirects fail closed", async () => {
    const { deps, calls } = fake();
    deps.request = async options => {
        calls.push(options);
        return { ...ok, status: 302, headers: { location: "/next" } };
    };
    await assert.rejects(requestWebhook("https://example.com/", "{}", headers, 1000, deps), /redirect limit/);
    assert.equal(calls.length, 4);
    assert.equal(calls[1].method, "GET");
    deps.request = async () => ({ ...ok, status: 307, headers: { location: "//user:pass@example.com/" } });
    await assert.rejects(requestWebhook("https://example.com/", "{}", headers, 1000, deps), /Invalid webhook redirect/);
});

test("log URLs and network errors do not disclose URL credentials or query", async () => {
    const url = "https://user:password@example.com/path?token=secret#fragment";
    assert.equal(redactWebhookUrl(url), "https://example.com/path");
    assert.equal(redactWebhookUrl("not-a-url?token=secret"), "[invalid webhook URL]");
    const { deps } = fake();
    deps.resolve = async () => { throw new Error(url); };
    await assert.rejects(requestWebhook("https://example.com/?token=secret", "{}", headers, 1000, deps),
        error => error instanceof Error && error.message === "Webhook request failed");
    deps.resolve = async () => [{ address: "8.8.8.8", family: 4 }];
    deps.request = async () => { throw new Error(url); };
    await assert.rejects(requestWebhook("https://example.com/?token=secret", "{}", headers, 1000, deps),
        error => error instanceof Error && error.message === "Webhook request failed");
    const source = readFileSync("src/lib/webhook.ts", "utf8");
    assert.match(source, /requestUrl: redactWebhookUrl\(data\.requestUrl\)/);
    assert.equal((source.match(/await requestWebhook\(url, body, headers,/g) || []).length, 2);
});

test("webhook log headers omit signatures and are sanitized on persistence and retrieval", () => {
    assert.deepEqual(redactWebhookRequestHeaders({
        "Content-Type": "application/json",
        "User-Agent": "WA-AKG-Webhook/1.0",
        "X-Webhook-Signature": "sha256=synthetic-signature",
        Authorization: "synthetic-credential",
        Cookie: "synthetic-cookie",
    }), {
        "Content-Type": "application/json",
        "User-Agent": "WA-AKG-Webhook/1.0",
    });

    const webhookSource = readFileSync("src/lib/webhook.ts", "utf8");
    assert.match(webhookSource, /requestHeaders:\s*redactWebhookRequestHeaders\(data\.requestHeaders\)/);
    const logsRoute = readFileSync("src/app/api/webhooks/[sessionId]/[id]/logs/route.ts", "utf8");
    assert.match(logsRoute, /logs\.map\(\(log\)\s*=>\s*\(\{\s*\.\.\.log,\s*requestHeaders:\s*redactWebhookRequestHeaders\(log\.requestHeaders\)/);
});

test("Node HTTPS dialer keeps hostname and TLS defaults while lookup pins the address", async () => {
    const original = https.request;
    let observed = false;
    // Replace the dialer itself; the process-wide network blocker remains in place.
    https.request = ((url: URL, options: { lookup: (...args: unknown[]) => void; family: number; agent: unknown; rejectUnauthorized?: boolean }, callback: (response: EventEmitter) => void) => {
        observed = true;
        assert.equal(url.hostname, "example.com");
        assert.equal(options.family, 4);
        assert.equal(options.agent, false);
        assert.notEqual(options.rejectUnauthorized, false);
        options.lookup("example.com", {}, (error: Error | null, address: string, family: number) => {
            assert.equal(error, null);
            assert.equal(address, "8.8.8.8");
            assert.equal(family, 4);
        });
        const request = new EventEmitter() as EventEmitter & { end: () => void };
        request.end = () => {
            const response = Object.assign(new EventEmitter(), { statusCode: 200, statusMessage: "OK", headers: {} });
            callback(response);
            response.emit("end");
        };
        return request;
    }) as typeof https.request;
    syncBuiltinESMExports();
    try {
        const response = await requestWebhook("https://example.com/hook", "{}", headers, 1000, {
            resolve: async () => [{ address: "8.8.8.8", family: 4 }],
        });
        assert.equal(response.status, 200);
        assert.equal(observed, true);
    } finally {
        https.request = original;
        syncBuiltinESMExports();
    }
});
