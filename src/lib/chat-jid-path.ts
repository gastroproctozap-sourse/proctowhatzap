// Pure helpers (no server/DB imports) mapping chat JIDs to dashboard URL segments and back.
const BASE = "/dashboard/chat";
const USER_SERVER = "s.whatsapp.net";
const GROUP_SERVER = "g.us";
const LID_SERVER = "lid";

function normalizeLegacyNumber(raw: string): string | null {
    // Legacy numeric links: only phone-like characters are tolerated.
    if (!/^\+?[\d\s().-]+$/.test(raw)) return null;
    let digits = raw.replace(/\D/g, "");
    if (!digits) return null;
    if (digits.startsWith("0")) digits = "62" + digits.substring(1);
    return `${digits}@${USER_SERVER}`;
}

/** Parses a full JID or legacy numeric segment into a validated canonical JID, or null. */
export function parseChatJidSegment(segment: string | null | undefined): string | null {
    if (!segment) return null;
    let raw: string;
    try {
        raw = decodeURIComponent(segment).trim();
    } catch {
        return null;
    }
    if (!raw) return null;
    if (!raw.includes("@")) return normalizeLegacyNumber(raw);

    const parts = raw.split("@");
    if (parts.length !== 2) return null;
    const [user, domainRaw] = parts;
    const domain = domainRaw.toLowerCase() === "c.us" ? USER_SERVER : domainRaw.toLowerCase();
    if (domain === USER_SERVER || domain === LID_SERVER) {
        return /^\d+$/.test(user) ? `${user}@${domain}` : null;
    }
    if (domain === GROUP_SERVER) {
        return /^\d+(-\d+)*$/.test(user) ? `${user}@${domain}` : null;
    }
    return null;
}

/** Builds the URL segment: contacts keep the legacy numeric form; groups/LIDs keep the full JID. */
export function chatJidToPathSegment(jid: string): string | null {
    const canonical = parseChatJidSegment(jid);
    if (!canonical) return null;
    if (canonical.endsWith(`@${USER_SERVER}`)) return canonical.split("@")[0];
    return encodeURIComponent(canonical);
}

export function chatJidToPath(jid: string | null | undefined): string {
    const segment = jid ? chatJidToPathSegment(jid) : null;
    return segment ? `${BASE}/${segment}` : BASE;
}

/** Resolves a location pathname to the selected JID (null = no/invalid selection). */
export function chatJidFromPathname(pathname: string): string | null {
    const prefix = `${BASE}/`;
    if (!pathname.startsWith(prefix)) return null;
    const segment = pathname.slice(prefix.length).replace(/\/+$/, "");
    if (segment.includes("/")) return null;
    return parseChatJidSegment(segment);
}