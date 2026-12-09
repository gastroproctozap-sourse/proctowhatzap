export function isControlledTestMode(): boolean {
  return process.env.WA_AKG_TEST_MODE === "true";
}

export function isIsolatedDevMode(): boolean {
  const value = process.env.WA_AKG_ISOLATED_DEV_MODE;
  return value !== undefined && value !== "false";
}

export function isScheduledSendingEnabled(): boolean {
  return !isControlledTestMode() && !isIsolatedDevMode()
    && process.env.WA_AKG_SCHEDULER_ENABLED === "true";
}

export const TF02_TEST_SESSION_ID = "demo-ai-tf02-whatsapp";
export const TF02_FRESH_TEST_SESSION_ID = "demo-ai-tf02-whatsapp-fresh";
export const TF02_SECOND_FRESH_TEST_SESSION_ID = "demo-ai-tf02-whatsapp-fresh-2";

const tf02TestSessionIds = new Set([
  TF02_TEST_SESSION_ID,
  TF02_FRESH_TEST_SESSION_ID,
  TF02_SECOND_FRESH_TEST_SESSION_ID,
]);

export function isTf02TestSessionId(sessionId: string | undefined) {
  return typeof sessionId === "string" && tf02TestSessionIds.has(sessionId);
}

const controlledWhatsAppOperations = new Set([
  "startWhatsAppSession",
  "stopWhatsAppSession",
  "manual-text-send",
]);

function configuredPhone(name: string) {
  const value = process.env[name]?.replace(/\D/g, "") || "";
  return /^\d{10,15}$/.test(value) ? value : null;
}

function isolatedDevPhone(name: string): string | null {
  const value = process.env[name]?.trim();
  if (!value || !/^\+?[\d ()-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, "");
  return /^\d{10,15}$/.test(digits) ? digits : null;
}

// Exact PN JIDs only. An alternate PN attached to a LID is not sufficient
// evidence of the mapping at this boundary.
export function isolatedDevContactJid(): string | null {
  if (process.env.WA_AKG_ISOLATED_DEV_MODE !== "true" || isControlledTestMode() || process.env.NODE_ENV === "production") return null;
  const account = isolatedDevPhone("WA_AKG_TF02_ACCOUNT_PHONE");
  const contact = isolatedDevPhone("WA_AKG_TF02_CONTACT_PHONE");
  return account && contact && account !== contact ? `${contact}@s.whatsapp.net` : null;
}

export function isIsolatedDevAccount(jid: string | undefined): boolean {
  const account = isolatedDevPhone("WA_AKG_TF02_ACCOUNT_PHONE");
  return Boolean(isolatedDevContactJid() && account && jid && new RegExp(`^${account}(?::[0-9]+)?@s\\.whatsapp\\.net$`).test(jid));
}

export function isIsolatedDevDirectKey(key: {
  remoteJid?: string | null; remoteJidAlt?: string | null;
  participant?: string | null; participantAlt?: string | null;
}): boolean {
  const contact = isolatedDevContactJid();
  return Boolean(contact && key.remoteJid === contact
    && (!key.remoteJidAlt || key.remoteJidAlt === contact)
    && !key.participant && !key.participantAlt);
}

export function assertIsolatedDevContent(
  jid: string, content: unknown, options: unknown,
  connected: boolean, accountJid: string | undefined,
): void {
  if (!isIsolatedDevMode()) return;
  if (!connected || !isIsolatedDevAccount(accountJid) || jid !== isolatedDevContactJid()) {
    throw new Error("ISOLATED_DEV_CONTENT_BLOCKED");
  }
  if (!content || typeof content !== "object" || !("text" in content)
    || typeof content.text !== "string" || Object.keys(content).some(key => key !== "text")
    || (options != null && (typeof options !== "object"
      || Object.keys(options).some(key => key !== "messageId")))) {
    throw new Error("ISOLATED_DEV_CONTENT_BLOCKED");
  }
}

/**
 * The application cannot yet verify all recipient identities used internally
 * by Baileys for content delivery. Keep isolated sessions disconnected.
 */
export function assertIsolatedDevWhatsAppStart(): void {
  if (!isIsolatedDevMode()) return;
  if (process.env.NODE_ENV === "production") {
    throw new Error("ISOLATED_DEV_MODE_PRODUCTION_BLOCKED");
  }
  const account = isolatedDevPhone("WA_AKG_TF02_ACCOUNT_PHONE");
  const contact = isolatedDevPhone("WA_AKG_TF02_CONTACT_PHONE");
  if (!account || !contact || account === contact) {
    throw new Error("ISOLATED_DEV_MODE_CONFIGURATION_INVALID");
  }
  throw new Error("ISOLATED_DEV_MODE_TRANSPORT_NOT_CONTAINED");
}

export function isControlledWhatsAppTestMode() {
  return isControlledTestMode()
    && process.env.NODE_ENV !== "production"
    && process.env.WA_AKG_TF02_WHATSAPP_ENABLED === "true"
    && configuredPhone("WA_AKG_TF02_ACCOUNT_PHONE") !== null
    && configuredPhone("WA_AKG_TF02_CONTACT_PHONE") !== null;
}

export function isControlledWhatsAppTestSession(sessionId: string | undefined) {
  return isControlledWhatsAppTestMode() && isTf02TestSessionId(sessionId);
}

export function isControlledWhatsAppTestStartSession(sessionId: string | undefined) {
  return isControlledWhatsAppTestSession(sessionId)
    && sessionId === TF02_SECOND_FRESH_TEST_SESSION_ID;
}

export function controlledWhatsAppTestContactJid(sessionId: string | undefined) {
  if (!isControlledWhatsAppTestSession(sessionId)) return null;
  const phone = configuredPhone("WA_AKG_TF02_CONTACT_PHONE");
  return phone ? `${phone}@s.whatsapp.net` : null;
}

export function controlledWhatsAppTestReadContactJid(sessionId: string | undefined) {
  if (
    !isControlledTestMode() ||
    process.env.NODE_ENV === "production" ||
    sessionId !== TF02_SECOND_FRESH_TEST_SESSION_ID ||
    configuredPhone("WA_AKG_TF02_ACCOUNT_PHONE") === null
  ) return null;
  const phone = configuredPhone("WA_AKG_TF02_CONTACT_PHONE");
  return phone ? `${phone}@s.whatsapp.net` : null;
}

export function isControlledTf02ReadOnly(sessionId: string | undefined) {
  return isControlledTestMode()
    && !isControlledWhatsAppTestMode()
    && sessionId === TF02_SECOND_FRESH_TEST_SESSION_ID;
}

export function isControlledWhatsAppTestAccount(
  sessionId: string | undefined,
  jid: string | undefined,
) {
  if (!isControlledWhatsAppTestSession(sessionId) || !jid) return false;
  const phone = configuredPhone("WA_AKG_TF02_ACCOUNT_PHONE");
  const [user, domain] = jid.split("@");
  return Boolean(phone && domain === "s.whatsapp.net" && user?.split(":")[0] === phone);
}

export function assertControlledWhatsAppTestRecipient(
  sessionId: string,
  jid: string,
) {
  const allowedJid = controlledWhatsAppTestContactJid(sessionId);
  if (!allowedJid || jid !== allowedJid) {
    throw new Error("TF02_TEST_RECIPIENT_BLOCKED");
  }
}

export function assertOperationalMode(operation: string, sessionId?: string): void {
  if (
    operation === "startWhatsAppSession"
    || operation === "restartWhatsAppSession"
    || operation === "loadWhatsAppSessions"
  ) {
    assertIsolatedDevWhatsAppStart();
  }
  if (
    isControlledTestMode()
    && (
      !isControlledWhatsAppTestSession(sessionId)
      || !controlledWhatsAppOperations.has(operation)
      || (operation === "startWhatsAppSession" && !isControlledWhatsAppTestStartSession(sessionId))
    )
  ) {
    throw new Error(`CONTROLLED_TEST_MODE:${operation}`);
  }
}

export async function runOutsideControlledMode<T>(
  testMode: boolean,
  action: () => T | Promise<T>,
): Promise<T | undefined> {
  if (testMode) return undefined;
  return action();
}
