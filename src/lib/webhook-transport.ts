import { Resolver } from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import { isIP } from "node:net";

type Address = { address: string; family: 4 | 6 };
type WebhookResponse = {
    status: number;
    statusText: string;
    headers: http.IncomingHttpHeaders;
    body: string;
    ok: boolean;
};
type RequestOptions = {
    url: URL;
    address: Address;
    method: "POST" | "GET";
    headers: Record<string, string>;
    body?: string;
    signal: AbortSignal;
};
type Dependencies = {
    resolve: (hostname: string, signal: AbortSignal) => Promise<Address[]>;
    request: (options: RequestOptions) => Promise<WebhookResponse>;
};

// Deliberately conservative: addresses with special-purpose or ambiguous routing
// are rejected, even where an individual assignment might be globally reachable.
function publicIPv4(address: string): boolean {
    const [a, b, c] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 0 && (c === 0 || c === 2)) ||
        (a === 192 && b === 88 && c === 99) ||
        (a === 192 && b === 168) ||
        (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
        (a === 203 && b === 0 && c === 113));
}

function publicAddress(address: string): boolean {
    const family = isIP(address);
    if (family === 4) return publicIPv4(address);
    if (family !== 6) return false;

    // URL canonicalization expands embedded dotted IPv4 into hexadecimal.
    const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
    const parts = canonical.split("::");
    const left = parts[0] ? parts[0].split(":") : [];
    const right = parts[1] ? parts[1].split(":") : [];
    const words = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right]
        .map(part => parseInt(part, 16));

    // Only globally routed unicast, excluding special-purpose allocations,
    // documentation, deprecated 6to4 and 6bone. Mapped IPv4 is excluded too.
    return (words[0] & 0xe000) === 0x2000 &&
        !(words[0] === 0x2001 && words[1] < 0x200) &&
        !(words[0] === 0x2001 && words[1] === 0xdb8) &&
        words[0] !== 0x2002 && words[0] !== 0x3ffe &&
        !(words[0] === 0x3fff && words[1] < 0x1000);
}

function parseTarget(input: string): URL {
    try {
        if (/[\s\u0000-\u001f\u007f]/.test(input)) throw new Error();
        const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#\\]*)/i.exec(input);
        if (!authority || authority[1].includes("@")) throw new Error();
        const url = new URL(input);
        if (!["http:", "https:"].includes(url.protocol) || !url.hostname ||
            url.username || url.password) throw new Error();
        return url;
    } catch {
        throw new Error("Invalid webhook URL");
    }
}

/** Never persist userinfo, query or fragment, including for rejected URLs. */
export function redactWebhookUrl(input: string): string {
    try {
        const url = new URL(input);
        if (!["http:", "https:"].includes(url.protocol) || !url.host) return "[invalid webhook URL]";
        return `${url.protocol}//${url.host}${url.pathname}`;
    } catch {
        return "[invalid webhook URL]";
    }
}

export function redactWebhookRequestHeaders(headers: unknown): Record<string, string> {
    if (!headers || typeof headers !== "object" || Array.isArray(headers)) return {};
    const safeHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) {
        if (typeof value !== "string") continue;
        switch (name.toLowerCase()) {
            case "content-type":
                safeHeaders["Content-Type"] = value;
                break;
            case "user-agent":
                safeHeaders["User-Agent"] = value;
                break;
        }
    }
    return safeHeaders;
}

async function resolveAddresses(hostname: string, signal: AbortSignal): Promise<Address[]> {
    const resolver = new Resolver();
    const cancel = () => resolver.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
        if (signal.aborted) throw new Error();
        const lookup = async (family: 4 | 6): Promise<Address[]> => {
            try {
                const addresses = family === 4
                    ? await resolver.resolve4(hostname)
                    : await resolver.resolve6(hostname);
                return addresses.map(address => ({ address, family }));
            } catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (code === "ENODATA") return [];
                throw error;
            }
        };
        const results = await Promise.all([lookup(4), lookup(6)]);
        return results.flat();
    } finally {
        signal.removeEventListener("abort", cancel);
    }
}

function nodeRequest(options: RequestOptions): Promise<WebhookResponse> {
    return new Promise((resolve, reject) => {
        const { url, address, method, headers, body, signal } = options;
        const request = (url.protocol === "https:" ? https : http).request(url, {
            method,
            headers,
            signal,
            agent: false,
            family: address.family,
            // Keep the original URL hostname for Host, TLS SNI and certificate
            // verification, but connect only to the previously checked address.
            lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
        }, response => {
            const chunks: Buffer[] = [];
            let size = 0;
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                const status = response.statusCode || 0;
                resolve({
                    status,
                    statusText: response.statusMessage || "",
                    headers: response.headers,
                    body: Buffer.concat(chunks).toString("utf8").substring(0, 1024),
                    ok: status >= 200 && status < 300,
                });
            };
            response.on("data", (chunk: Buffer) => {
                const remaining = 4096 - size;
                chunks.push(chunk.subarray(0, remaining));
                size += chunk.length;
                if (size >= 4096) {
                    finish();
                    response.destroy();
                }
            });
            response.on("end", finish);
            response.on("error", reject);
            response.on("aborted", () => reject(new Error("Webhook response interrupted")));
        });
        request.on("error", reject);
        request.end(body);
    });
}

const defaults: Dependencies = { resolve: resolveAddresses, request: nodeRequest };
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

export async function requestWebhook(
    input: string,
    body: string,
    headers: Record<string, string>,
    timeoutMs: number,
    dependencies: Partial<Dependencies> = {},
): Promise<WebhookResponse> {
    const signal = AbortSignal.timeout(timeoutMs);
    const resolve = dependencies.resolve ?? defaults.resolve;
    const request = dependencies.request ?? defaults.request;
    let url = parseTarget(input);
    let method: "POST" | "GET" = "POST";
    let currentHeaders = { ...headers };
    try {
        for (let redirects = 0; ; redirects++) {
            const hostname = url.hostname.replace(/^\[|\]$/g, "");
            const family = isIP(hostname);
            const addresses: Address[] = family
                ? [{ address: hostname, family: family as 4 | 6 }]
                : await resolve(hostname, signal);
            if (signal.aborted) throw new Error("Webhook request timed out");
            if (!addresses.length || addresses.some(item =>
                isIP(item.address) !== item.family || !publicAddress(item.address))) {
                throw new Error("Webhook destination is not permitted");
            }
            const response = await request({
                url, address: addresses[0], method, headers: currentHeaders,
                body: method === "POST" ? body : undefined, signal,
            });
            if (!redirectStatuses.has(response.status)) return response;
            if (redirects >= 3) throw new Error("Webhook redirect limit exceeded");
            const location = response.headers.location;
            if (!location) return response;
            let next: URL;
            try {
                if (/[\s\u0000-\u001f\u007f\\]/.test(location)) throw new Error();
                next = parseTarget(new URL(location, url).href);
                // URL normalizes empty userinfo, so also check the raw Location.
                if (/^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/?#\\]*@/i.test(location)) throw new Error();
            } catch {
                throw new Error("Invalid webhook redirect");
            }
            if (next.origin !== url.origin) {
                currentHeaders = Object.fromEntries(Object.entries(currentHeaders).filter(([name]) =>
                    ["content-type", "user-agent"].includes(name.toLowerCase())));
            }
            if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
                method = "GET";
                currentHeaders = Object.fromEntries(Object.entries(currentHeaders).filter(([name]) =>
                    name.toLowerCase() !== "content-type"));
            }
            url = next;
        }
    } catch (error) {
        // DNS, TLS and redirect errors can embed attacker-controlled URLs.
        if (error instanceof Error && [
            "Webhook destination is not permitted", "Webhook redirect limit exceeded",
            "Invalid webhook redirect", "Webhook request timed out",
        ].includes(error.message)) throw error;
        throw new Error(signal.aborted ? "Webhook request timed out" : "Webhook request failed");
    }
}
