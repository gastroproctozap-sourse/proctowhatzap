// Pure helpers: importing this module does not start a browser or contact a service.
function invalid(code) {
  throw new Error(`BROWSER_LAB_BLOCKED:${code}`);
}

// Fail closed until the runner, seed and application can be bound to the same
// independently verified synthetic run. No caller-supplied flag can unlock this.
export function blockBrowserUntilSeedBindingExists() {
  invalid("VERIFIED_SEED_BINDING_UNAVAILABLE");
}

function string(value, code, max = 256) {
  if (typeof value !== "string" || !value || value.length > max || value.trim() !== value) invalid(code);
  return value;
}

export function parseBrowserLabConfig(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid("CONFIG_REQUIRED");
  if (input.confirmTarget !== "wa_akg_homolog") invalid("TARGET_CONFIRMATION_REQUIRED");
  let url;
  try { url = new URL(string(input.baseUrl, "BASE_URL_INVALID")); }
  catch { invalid("BASE_URL_INVALID"); }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    invalid("BASE_URL_INVALID");
  }
  const email = string(input.email, "EMAIL_INVALID");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) invalid("EMAIL_INVALID");
  const password = string(input.password, "PASSWORD_INVALID", 1024);
  if (password.length < 6) invalid("PASSWORD_INVALID");
  const userId = string(input.userId, "USER_ID_INVALID");
  const sessionId = string(input.sessionId, "SESSION_ID_INVALID");
  const phone = string(input.phone, "PHONE_INVALID");
  // The actual route normalizes leading zero and strips non-digits.
  if (!/^[1-9][0-9]{5,19}$/.test(phone)) invalid("PHONE_INVALID");
  const state = input.state;
  if (state !== "AUTOMATED" && state !== "HUMAN_ACTIVE") invalid("STATE_INVALID");
  const assignedUserId = input.assignedUserId;
  if (state === "AUTOMATED" && assignedUserId !== null) invalid("ASSIGNMENT_INVALID");
  if (state === "HUMAN_ACTIVE") string(assignedUserId, "ASSIGNMENT_INVALID");
  if (typeof input.canSend !== "boolean") invalid("CAN_SEND_INVALID");
  const config = { origin: url.origin, email, userId, sessionId, phone, state, assignedUserId, canSend: input.canSend };
  // Avoid accidentally including the password in JSON or ordinary object logging.
  Object.defineProperty(config, "password", { value: password, enumerable: false });
  return Object.freeze(config);
}

// Socket.IO default namespace, Engine.IO text WebSocket EVENT packet only.
export function parseAttendanceFrame(payload) {
  if (typeof payload !== "string" || !payload.startsWith("42[")) return null;
  let packet;
  try { packet = JSON.parse(payload.slice(2)); } catch { return null; }
  if (!Array.isArray(packet) || packet.length !== 2 || packet[0] !== "attendance:update") return null;
  const value = packet[1];
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      typeof value.sessionId !== "string" || !value.sessionId ||
      !["state", "access", "queue"].includes(value.type)) return null;
  if (value.type === "state" && (typeof value.jid !== "string" || !value.jid)) return null;
  return { sessionId: value.sessionId, type: value.type, jid: value.jid };
}

export function matchesAttendanceStateEvent(payload, sessionId, jid) {
  const event = parseAttendanceFrame(payload);
  return event !== null && event.type === "state" && event.sessionId === sessionId && event.jid === jid;
}

export function parseConversationSocketFrame(payload) {
  if (typeof payload !== "string" || !payload.startsWith("42[")) return null;
  let packet;
  try { packet = JSON.parse(payload.slice(2)); } catch { return null; }
  if (!Array.isArray(packet) || packet.length !== 2 || !packet[1] ||
      typeof packet[1] !== "object" || Array.isArray(packet[1])) return null;
  const [event, value] = packet;
  if (typeof value.sessionId !== "string" || !value.sessionId) return null;
  if (event === "join-conversation" && typeof value.remoteJid === "string" && value.remoteJid) {
    return { event, sessionId: value.sessionId, jid: value.remoteJid };
  }
  if (event === "conversation-access-denied") return { event, sessionId: value.sessionId };
  return null;
}
