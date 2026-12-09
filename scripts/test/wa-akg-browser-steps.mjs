import { parseBrowserLabConfig, blockBrowserUntilSeedBindingExists } from "./wa-akg-browser-helpers.mjs";

// These steps accept an already-created Playwright Page in a fresh context.
// They intentionally do not launch anything, install dependencies or read secrets.
function fail(code) { throw new Error(`BROWSER_LAB_FAILED:${code}`); }

async function attempt(code, operation) {
  try { return await operation(); } catch { fail(code); }
}

export async function loginWithCredentials(page, rawConfig) {
  blockBrowserUntilSeedBindingExists();
  const config = parseBrowserLabConfig(rawConfig);
  return attempt("CREDENTIALS_LOGIN", async () => {
    if ((await page.context().cookies()).length !== 0) fail("CONTEXT_NOT_EMPTY");
    const response = await page.goto(`${config.origin}/auth/login`, { waitUntil: "domcontentloaded" });
    if (!response || !response.ok() || new URL(page.url()).origin !== config.origin) fail("LOGIN_PAGE");
    await page.locator('input[name="email"]').fill(config.email);
    await page.locator('input[name="password"]').fill(config.password);
    const [callbackResponse] = await Promise.all([
      page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === config.origin && url.pathname === "/api/auth/callback/credentials" &&
          response.request().method() === "POST";
      }),
      page.getByRole("button", { name: "Sign In", exact: true }).click(),
    ]);
    if (!callbackResponse.ok()) fail("CALLBACK");
    await page.waitForURL(url => url.origin === config.origin && url.pathname === "/dashboard");
    // This is a read through the logged-in page, not a forged cookie or token.
    const session = await page.evaluate(async () => {
      const response = await fetch("/api/auth/session", { cache: "no-store" });
      if (!response.ok) return null;
      return response.json();
    });
    if (session?.user?.id !== config.userId) fail("IDENTITY");
    if (rawConfig.role !== undefined && session.user.role !== rawConfig.role) fail("ROLE");
    return { name: "credentials-login", status: "observed" };
  });
}

export async function openSyntheticConversation(page, rawConfig) {
  blockBrowserUntilSeedBindingExists();
  const config = parseBrowserLabConfig(rawConfig);
  return attempt("OPEN_CONVERSATION", async () => {
    if (new URL(page.url()).origin !== config.origin) fail("WRONG_ORIGIN");
    // Radix options expose sessionId as part of the visible option label.
    const selector = page.getByRole("combobox").first();
    await selector.click();
    const sessionIdPattern = config.sessionId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    await page.getByRole("option").filter({ hasText: new RegExp(`(?:^|\\s)${sessionIdPattern}$`) }).click();
    // Verify the actual application cookie, rather than setting it ourselves.
    const cookies = await page.context().cookies(config.origin);
    if (!cookies.some(cookie => cookie.name === "sessionId" && cookie.value === config.sessionId)) fail("SESSION_NOT_SELECTED");
    const response = await page.goto(`${config.origin}/dashboard/chat/${config.phone}`, { waitUntil: "domcontentloaded" });
    if (!response || !response.ok() || new URL(page.url()).origin !== config.origin) fail("CHAT_PAGE");
    if (await page.getByText("Choose a synthetic identity at /browser-test/login.", { exact: true }).count()) fail("FIXTURE_MODE");
    const status = page.locator('[role="status"]').filter({ hasText: /^(AUTOMATED|HUMAN_ACTIVE)/ });
    await status.waitFor({ state: "visible" });
    return { name: "open-conversation", status: "observed" };
  });
}

export async function assertAttendanceView(page, rawConfig) {
  blockBrowserUntilSeedBindingExists();
  const config = parseBrowserLabConfig(rawConfig);
  return attempt("ATTENDANCE_VIEW", async () => {
    if (new URL(page.url()).origin !== config.origin) fail("WRONG_ORIGIN");
    const expected = config.assignedUserId ? `${config.state} · ${config.assignedUserId}` : config.state;
    const status = page.getByRole("status").filter({ hasText: /^(AUTOMATED|HUMAN_ACTIVE)/ });
    await status.waitFor({ state: "visible" });
    await page.waitForFunction(({ expected }) => {
      const statuses = [...document.querySelectorAll('[role="status"]')]
        .filter(element => /^(AUTOMATED|HUMAN_ACTIVE)/.test(element.textContent?.trim() ?? ""));
      return statuses.length === 1 && statuses[0].textContent.trim() === expected;
    }, { expected });
    const input = page.getByPlaceholder("Type a message...", { exact: true });
    if (!(await input.isVisible()) || (await input.isEnabled()) !== config.canSend) fail("SEND_PERMISSION");
    const assume = page.getByRole("button", { name: "Assume", exact: true });
    const release = page.getByRole("button", { name: "Release", exact: true });
    if ((await assume.isEnabled()) !== (config.state === "AUTOMATED") ||
        (await release.isEnabled()) !== (config.state === "HUMAN_ACTIVE")) fail("CONTROLS");
    return { name: "attendance-view", status: "observed" };
  });
}
