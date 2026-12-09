/**
 * Shared session access is for operational reads, not connection credentials
 * or administrative configuration. Keep response keys stable for clients.
 */
export function redactSharedSession<T extends {
    qr: unknown;
    config: unknown;
    botConfig: unknown;
    webhooks: unknown;
}>(session: T) {
    return { ...session, qr: null, config: null, botConfig: null, webhooks: [] };
}
