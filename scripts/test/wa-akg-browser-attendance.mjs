import { parseBrowserLabConfig, matchesAttendanceStateEvent, parseConversationSocketFrame, blockBrowserUntilSeedBindingExists } from "./wa-akg-browser-helpers.mjs";
import { assertDeclaredLabConditions, assertTransitionEvidence } from "./wa-akg-browser-evidence.mjs";
import { assertAttendanceView } from "./wa-akg-browser-steps.mjs";

// `verify` is supplied by the future lab harness; it must inspect the real server
// and the real lab database, without exposing passwords or patient data.
function failed(code) { throw new Error(`BROWSER_LAB_FAILED:${code}`); }

async function guarded(code, fn) {
  try { return await fn(); } catch { failed(code); }
}

async function preflight(verify, config) {
  if (!verify || typeof verify.preflight !== "function" || typeof verify.readAttendance !== "function") failed("VERIFIER_REQUIRED");
  assertDeclaredLabConditions(await verify.preflight(), config);
}

async function assertPageIdentity(page, config) {
  if (new URL(page.url()).origin !== config.origin) failed("ORIGIN");
  const identity = await page.evaluate(async () => {
    const response = await fetch("/api/auth/session", { cache: "no-store" });
    return response.ok ? response.json() : null;
  });
  if (identity?.user?.id !== config.userId) failed("IDENTITY");
  const cookies = await page.context().cookies(config.origin);
  if (!cookies.some(cookie => cookie.name === "sessionId" && cookie.value === config.sessionId)) failed("SESSION");
}

function assertConversation(snapshot, config) {
  if (snapshot?.sessionId !== config.sessionId || snapshot?.jid !== `${config.phone}@s.whatsapp.net`) failed("CONVERSATION");
}

// Each action has a fresh safety check, DB before/after, UI precondition and
// visible postcondition. It cannot itself establish the verifier's provenance.
export async function changeAttendanceViaUi(page, rawConfig, verify, { type, targetUserId, canSendAfter } = {}) {
  blockBrowserUntilSeedBindingExists();
  const config = parseBrowserLabConfig(rawConfig);
  return guarded("CHANGE_ATTENDANCE", async () => {
    if (!["assume", "transfer", "release"].includes(type)) failed("TYPE");
    if (type === "transfer" && (typeof targetUserId !== "string" || !targetUserId.trim())) failed("TARGET");
    if (typeof canSendAfter !== "boolean") failed("SEND_EXPECTATION");
    await preflight(verify, config);
    await assertPageIdentity(page, config);
    const before = await verify.readAttendance(config.sessionId, `${config.phone}@s.whatsapp.net`);
    assertConversation(before, config);
    if (before.state !== config.state || before.assignedUserId !== config.assignedUserId) failed("PRECONDITION");
    await assertAttendanceView(page, rawConfig);
    if (type === "transfer") {
      const target = page.getByLabel("Transfer to eligible handler", { exact: true });
      await target.selectOption(targetUserId);
      if (await target.inputValue() !== targetUserId) failed("TARGET");
    }
    const label = { assume: "Assume", transfer: "Transfer", release: "Release" }[type];
    const button = page.getByRole("button", { name: label, exact: true });
    if (!(await button.isEnabled())) failed("ACTION_DISABLED");
    await button.click();
    const nextState = type === "release" ? "AUTOMATED" : "HUMAN_ACTIVE";
    const nextAssignee = type === "release" ? null : type === "assume" ? config.userId : targetUserId;
    await assertAttendanceView(page, { ...rawConfig, state: nextState, assignedUserId: nextAssignee, canSend: canSendAfter });
    await preflight(verify, config);
    const after = await verify.readAttendance(config.sessionId, `${config.phone}@s.whatsapp.net`);
    assertConversation(after, config);
    assertTransitionEvidence(before, after, { type, actorId: config.userId, targetUserId });
    return { name: `ui-${type}`, status: "observed" };
  });
}

export async function assertHumanRequestInList(page, rawConfig, { displayName } = {}) {
  blockBrowserUntilSeedBindingExists();
  const config = parseBrowserLabConfig(rawConfig);
  return guarded("HUMAN_REQUEST_LIST", async () => {
    await assertPageIdentity(page, config);
    if (typeof displayName !== "string" || !displayName.trim()) failed("DISPLAY_NAME");
    const heading = page.getByRole("heading", { name: displayName, exact: false })
      .filter({ has: page.getByText("Reception", { exact: true }) });
    if (await heading.count() !== 1 || !(await heading.isVisible())) failed("REFERRAL");
    return { name: "ui-human-request", status: "observed" };
  });
}

export async function assertRevokedView(page, rawConfig, { previouslyVisibleText } = {}) {
  blockBrowserUntilSeedBindingExists();
  const config = parseBrowserLabConfig(rawConfig);
  return guarded("REVOKED_VIEW", async () => {
    await assertPageIdentity(page, config);
    const error = page.getByText("Unable to load this conversation. Access may have changed.", { exact: true });
    await error.waitFor({ state: "visible" });
    const input = page.getByPlaceholder("Type a message...", { exact: true });
    if (!(await input.isVisible()) || await input.isEnabled()) failed("SEND_NOT_BLOCKED");
    if (typeof previouslyVisibleText !== "string" || !previouslyVisibleText.trim() ||
        await page.getByText(previouslyVisibleText, { exact: true }).count() !== 0) failed("MESSAGE_NOT_CLEARED");
    return { name: "ui-revoked-view", status: "observed" };
  });
}

// Do not use unless the real server's transport is independently proven fake
// and all real outbound transport is blocked by the lab harness.
export async function sendSyntheticMessageViaUi(page, rawConfig, verify, { message } = {}) {
  blockBrowserUntilSeedBindingExists();
  const config = parseBrowserLabConfig(rawConfig);
  return guarded("SYNTHETIC_SEND", async () => {
    if (!/^WA-AKG-LAB-[A-Za-z0-9-]{16,80}$/.test(message)) failed("MESSAGE");
    if (typeof verify?.readSendEvidence !== "function") failed("VERIFIER_REQUIRED");
    await preflight(verify, config);
    await assertPageIdentity(page, config);
    await assertAttendanceView(page, rawConfig);
    if (!config.canSend || await page.getByText(message, { exact: true }).count() !== 0) failed("SEND_PRECONDITION");
    const before = await verify.readSendEvidence(config.sessionId, `${config.phone}@s.whatsapp.net`, message);
    if (!Number.isSafeInteger(before?.realSendCount) || before.realSendCount !== 0 ||
        before.fakeSendCount !== 0 || before.persistedMessageCount !== 0) failed("SEND_BASELINE");
    const input = page.getByPlaceholder("Type a message...", { exact: true });
    await input.fill(message);
    await input.press("Enter");
    await page.getByText(message, { exact: true }).waitFor({ state: "visible" });
    await preflight(verify, config);
    const after = await verify.readSendEvidence(config.sessionId, `${config.phone}@s.whatsapp.net`, message);
    if (after?.realSendCount !== 0 || after.fakeSendCount !== 1 || after.persistedMessageCount !== 1 ||
        typeof after.fakeMessageId !== "string" || !after.fakeMessageId ||
        after.fakeMessageId !== after.persistedMessageId) failed("SEND_EVIDENCE");
    return { name: "ui-synthetic-send", status: "observed" };
  });
}

export async function reloadAndAssert(page, rawConfig) {
  blockBrowserUntilSeedBindingExists();
  const config = parseBrowserLabConfig(rawConfig);
  return guarded("RELOAD", async () => {
    await assertPageIdentity(page, config);
    const response = await page.reload({ waitUntil: "domcontentloaded" });
    if (!response || !response.ok()) failed("RELOAD_RESPONSE");
    await assertPageIdentity(page, config);
    await assertAttendanceView(page, rawConfig);
    return { name: "ui-reload", status: "observed" };
  });
}

// Attach before opening the chat so existing WebSockets cannot be missed.
// Only default namespace Engine.IO WebSocket text frames are supported.
export function observeAttendanceWebSocket(page, rawConfig) {
  blockBrowserUntilSeedBindingExists();
  const config = parseBrowserLabConfig(rawConfig);
  const frames = [];
  const reauthorization = [];
  let socketSequence = 0;
  let navigation = 0;
  const sockets = new Set();
  const onNavigation = frame => { if (frame === page.mainFrame()) navigation += 1; };
  const onSocket = socket => {
    let url;
    try { url = new URL(socket.url()); } catch { return; }
    if (url.protocol !== "ws:" || url.host !== new URL(config.origin).host ||
        url.pathname !== "/api/socket/io") return;
    const socketId = ++socketSequence;
    const onFrame = frame => {
      if (matchesAttendanceStateEvent(frame.payload, config.sessionId, `${config.phone}@s.whatsapp.net`)) {
        frames.push({ navigation });
      }
      const event = parseConversationSocketFrame(frame.payload);
      if (event?.event === "conversation-access-denied" && event.sessionId === config.sessionId) {
        reauthorization.push({ socketId, event: event.event });
      }
    };
    const onSent = frame => {
      const event = parseConversationSocketFrame(frame.payload);
      if (event?.event === "join-conversation" && event.sessionId === config.sessionId) {
        reauthorization.push({ socketId, event: event.event, jid: event.jid });
      }
    };
    const onClose = () => { reauthorization.push({ socketId, event: "close" }); };
    socket.on("framereceived", onFrame);
    socket.on("framesent", onSent);
    socket.on("close", onClose);
    sockets.add({ socket, onFrame, onSent, onClose });
  };
  page.on("websocket", onSocket);
  page.on("framenavigated", onNavigation);
  return {
    mark() { return { index: frames.length, navigation, socketSequence, reauthorizationIndex: reauthorization.length }; },
    async waitForState(mark, timeout = 10000) {
      if (!mark || !Number.isSafeInteger(mark.index) || mark.index < 0 ||
          mark.index > frames.length || !Number.isSafeInteger(mark.navigation) ||
          !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 60000) failed("SOCKET_MARK");
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if (navigation !== mark.navigation) failed("SOCKET_NAVIGATION");
        if (frames.slice(mark.index).some(frame => frame.navigation === mark.navigation)) {
          return { name: "socket-state-frame", status: "observed" };
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      failed("SOCKET_TIMEOUT");
    },
    async waitForDeniedRejoin(mark, timeout = 10000) {
      if (!mark || !Number.isSafeInteger(mark.socketSequence) || !Number.isSafeInteger(mark.reauthorizationIndex) ||
          mark.reauthorizationIndex < 0 || mark.reauthorizationIndex > reauthorization.length ||
          !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 60000) failed("SOCKET_MARK");
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if (navigation !== mark.navigation) failed("SOCKET_NAVIGATION");
        const oldJoins = reauthorization.slice(0, mark.reauthorizationIndex).filter(event =>
          event.event === "join-conversation" && event.jid === `${config.phone}@s.whatsapp.net`);
        const events = reauthorization.slice(mark.reauthorizationIndex);
        const oldClosed = events.some(event => event.event === "close" && oldJoins.some(join => join.socketId === event.socketId));
        if (oldClosed) {
          for (let i = 0; i < events.length; i++) {
            const join = events[i];
            if (join.socketId <= mark.socketSequence || join.event !== "join-conversation" ||
                join.jid !== `${config.phone}@s.whatsapp.net`) continue;
            const next = events.slice(i + 1).find(event =>
              event.socketId === join.socketId && (event.event === "join-conversation" || event.event === "conversation-access-denied"));
            if (next?.event === "conversation-access-denied") {
              return { name: "socket-denied-rejoin", status: "observed" };
            }
          }
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      failed("SOCKET_REAUTH_TIMEOUT");
    },
    dispose() {
      page.off("websocket", onSocket);
      page.off("framenavigated", onNavigation);
      for (const { socket, onFrame, onSent, onClose } of sockets) {
        socket.off("framereceived", onFrame);
        socket.off("framesent", onSent);
        socket.off("close", onClose);
      }
      sockets.clear();
    },
  };
}
