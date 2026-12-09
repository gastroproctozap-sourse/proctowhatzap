import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { canSendWithOwnership } from "../../src/lib/api-auth";
import { ResponseJournal, type ChatState } from "../../src/modules/whatsapp/ai/journal";
import { ManualSendError, sendManuallyOnce } from "../../src/modules/whatsapp/ai/manual-send";
import { TF02_TEST_SESSION_ID } from "../../src/lib/runtime-mode";

const inheritedTestMode = process.env.WA_AKG_TEST_MODE;
test.before(() => { delete process.env.WA_AKG_TEST_MODE; });
test.after(() => {
  if (inheritedTestMode === undefined) delete process.env.WA_AKG_TEST_MODE;
  else process.env.WA_AKG_TEST_MODE = inheritedTestMode;
});

async function createJournal(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "whatzap-manual-send-"));
  t.after(async () => fs.rm(root, { recursive: true, force: true }));
  return new ResponseJournal(root, "manual-send-test-secret");
}

const request = {
  sessionId: "session-fixture",
  jid: "5511000000001@s.whatsapp.net",
  idempotencyKey: "fixture-key-0001",
  fingerprint: "payload-fingerprint"
};

test("manual send journal protects outbound actions", async t => {
  await t.test("human takeover is durable before dispatch", async t => {
    const journal = await createJournal(t);
    let humanStateAtDispatch = false;
    await sendManuallyOnce({
      ...request,
      journal,
      send: async () => {
        humanStateAtDispatch = (await journal.read<ChatState>(JSON.stringify([request.sessionId, request.jid])))?.human === true;
        return "accepted";
      }
    });
    assert.equal(humanStateAtDispatch, true);
  });

  await t.test("denied pre-send authorization leaves no state or receipt and allows retry", async t => {
    const journal = await createJournal(t);
    let dispatchCount = 0;
    await assert.rejects(sendManuallyOnce({
      ...request,
      journal,
      beforeSend: async () => { throw new Error("forbidden"); },
      send: async () => { dispatchCount++; return "unexpected"; }
    }), /forbidden/);
    assert.equal(await journal.read(JSON.stringify([request.sessionId, request.jid])), null);
    assert.equal(await journal.read(JSON.stringify(["manual_send", request.sessionId, request.idempotencyKey])), null);
    assert.equal(dispatchCount, 0);
    assert.deepEqual(await sendManuallyOnce({
      ...request,
      journal,
      beforeSend: async () => {},
      send: async () => { dispatchCount++; return "accepted"; }
    }), { duplicate: false, result: "accepted" });
    assert.equal(dispatchCount, 1);
  });

  await t.test("pre-send authorization holds all recipient locks before state or transport", async t => {
    const journal = await createJournal(t);
    const other = "5511000000002@s.whatsapp.net";
    let unlock!: () => void;
    let entered!: () => void;
    const held = new Promise<void>(resolve => { unlock = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const send = sendManuallyOnce({
      ...request,
      additionalJids: [other],
      journal,
      beforeSend: async () => { entered(); await held; },
      send: async () => "accepted"
    });
    await started;
    let otherLockAcquired = false;
    const competing = journal.locked(JSON.stringify([request.sessionId, other]), async () => {
      otherLockAcquired = true;
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(await journal.read(JSON.stringify([request.sessionId, request.jid])), null);
    assert.equal(otherLockAcquired, false);
    unlock();
    await send;
    await competing;
    assert.equal(otherLockAcquired, true);
  });

  await t.test("completed duplicate does not re-run pre-send authorization", async t => {
    const journal = await createJournal(t);
    await sendManuallyOnce({ ...request, journal, send: async () => "accepted" });
    let checks = 0;
    const result = await sendManuallyOnce({
      ...request,
      journal,
      beforeSend: async () => { checks++; },
      send: async () => "unexpected"
    });
    assert.deepEqual(result, { duplicate: true });
    assert.equal(checks, 0);
  });

  await t.test("multi-recipient requests persist takeover for every chat before dispatch", async t => {
    const journal = await createJournal(t);
    const recipients = ["5511000000002@s.whatsapp.net", "5511000000003@s.whatsapp.net"];
    let allHumanStatesPersisted = false;
    await sendManuallyOnce({
      ...request,
      additionalJids: recipients,
      journal,
      send: async () => {
        const states = await Promise.all([request.jid, ...recipients].map(jid =>
          journal.read<ChatState>(JSON.stringify([request.sessionId, jid]))
        ));
        allHumanStatesPersisted = states.every(state => state?.human === true);
        return "accepted";
      }
    });
    assert.equal(allHumanStatesPersisted, true);
  });

  await t.test("concurrent duplicate requests dispatch once and completed retries are deduplicated", async t => {
    const journal = await createJournal(t);
    let dispatchCount = 0;
    let releaseTransport!: (value: string) => void;
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const transport = new Promise<string>(resolve => { releaseTransport = resolve; });
    const first = sendManuallyOnce({
      ...request,
      journal,
      send: () => {
        dispatchCount++;
        markStarted();
        return transport;
      }
    });
    await started;
    await assert.rejects(
      sendManuallyOnce({ ...request, journal, send: async () => { dispatchCount++; return "duplicate"; } }),
      (error: unknown) => error instanceof ManualSendError && error.code === "SEND_RESULT_UNKNOWN"
    );
    releaseTransport("accepted");
    assert.deepEqual(await first, { duplicate: false, result: "accepted" });
    assert.deepEqual(await sendManuallyOnce({ ...request, journal, send: async () => { dispatchCount++; return "duplicate"; } }), { duplicate: true });
    assert.equal(dispatchCount, 1);
  });

  await t.test("reusing a key for another payload conflicts without dispatch", async t => {
    const journal = await createJournal(t);
    await sendManuallyOnce({ ...request, journal, send: async () => "accepted" });
    let dispatchCount = 0;
    await assert.rejects(
      sendManuallyOnce({ ...request, fingerprint: "different-payload", journal, send: async () => { dispatchCount++; return "unexpected"; } }),
      (error: unknown) => error instanceof ManualSendError && error.code === "IDEMPOTENCY_CONFLICT"
    );
    assert.equal(dispatchCount, 0);
  });

  await t.test("transport failure remains uncertain and is never retried", async t => {
    const journal = await createJournal(t);
    let dispatchCount = 0;
    const send = async () => {
      dispatchCount++;
      throw new Error("transport timeout");
    };
    await assert.rejects(
      sendManuallyOnce({ ...request, journal, send }),
      (error: unknown) => error instanceof ManualSendError && error.code === "SEND_RESULT_UNKNOWN"
    );
    await assert.rejects(
      sendManuallyOnce({ ...request, journal, send }),
      (error: unknown) => error instanceof ManualSendError && error.code === "SEND_RESULT_UNKNOWN"
    );
    assert.equal(dispatchCount, 1);
  });

  await t.test("human-state persistence failure aborts before transport", async t => {
    const journal = await createJournal(t);
    const scope = JSON.stringify([request.sessionId, request.jid]);
    const write = journal.write.bind(journal);
    journal.write = async (key, value) => {
      if (key === scope) throw new Error("human state persistence failed");
      await write(key, value);
    };
    let dispatchCount = 0;
    await assert.rejects(sendManuallyOnce({
      ...request,
      journal,
      send: async () => { dispatchCount++; return "unexpected"; }
    }), /human state persistence failed/);
    assert.equal(dispatchCount, 0);
  });

  await t.test("missing idempotency key is rejected before transport", async t => {
    const journal = await createJournal(t);
    let dispatchCount = 0;
    await assert.rejects(sendManuallyOnce({
      ...request,
      idempotencyKey: "",
      journal,
      send: async () => { dispatchCount++; return "unexpected"; }
    }), (error: unknown) => error instanceof ManualSendError && error.code === "INVALID_IDEMPOTENCY_KEY");
    assert.equal(dispatchCount, 0);
  });

  await t.test("controlled mode rejects before journal writes or transport", async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "whatzap-controlled-send-"));
    t.after(async () => fs.rm(root, { recursive: true, force: true }));
    const journal = new ResponseJournal(root, "manual-send-test-secret");
    const previous = process.env.WA_AKG_TEST_MODE;
    process.env.WA_AKG_TEST_MODE = "true";
    let dispatchCount = 0;
    try {
      await assert.rejects(
        sendManuallyOnce({
          ...request,
          journal,
          send: async () => { dispatchCount++; return "unexpected"; },
        }),
        (error: unknown) =>
          error instanceof ManualSendError && error.code === "CONTROLLED_TEST_MODE",
      );
      assert.deepEqual(await fs.readdir(root), []);
      assert.equal(dispatchCount, 0);
    } finally {
      if (previous === undefined) delete process.env.WA_AKG_TEST_MODE;
      else process.env.WA_AKG_TEST_MODE = previous;
    }
  });

  await t.test("TF-02 manual sends require the explicit text scope and approved recipient", async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "whatzap-tf02-controlled-send-"));
    t.after(async () => fs.rm(root, { recursive: true, force: true }));
    const journal = new ResponseJournal(root, "manual-send-test-secret");
    const keys = [
      "WA_AKG_TEST_MODE",
      "WA_AKG_TF02_WHATSAPP_ENABLED",
      "WA_AKG_TF02_ACCOUNT_PHONE",
      "WA_AKG_TF02_CONTACT_PHONE",
    ];
    const previous = new Map(keys.map(key => [key, process.env[key]]));
    Object.assign(process.env, {
      WA_AKG_TEST_MODE: "true",
      WA_AKG_TF02_WHATSAPP_ENABLED: "true",
      WA_AKG_TF02_ACCOUNT_PHONE: "5511000000001",
      WA_AKG_TF02_CONTACT_PHONE: "5511000000002",
    });
    let dispatchCount = 0;
    try {
      await assert.rejects(sendManuallyOnce({
        ...request,
        sessionId: TF02_TEST_SESSION_ID,
        jid: "5511000000002@s.whatsapp.net",
        journal,
        send: async () => { dispatchCount++; return "unexpected"; },
      }), (error: unknown) =>
        error instanceof ManualSendError && error.code === "CONTROLLED_TEST_MODE");
      await assert.rejects(sendManuallyOnce({
        ...request,
        sessionId: TF02_TEST_SESSION_ID,
        jid: "5511000000002@s.whatsapp.net",
        controlledTestMessageType: "text",
        send: async () => { dispatchCount++; return "unexpected"; },
      }), (error: unknown) =>
        error instanceof ManualSendError && error.code === "CONTROLLED_TEST_MODE");
      await assert.rejects(sendManuallyOnce({
        ...request,
        sessionId: TF02_TEST_SESSION_ID,
        jid: "5511000000003@s.whatsapp.net",
        controlledTestMessageType: "text",
        journal,
        send: async () => { dispatchCount++; return "unexpected"; },
      }), (error: unknown) =>
        error instanceof ManualSendError && error.code === "CONTROLLED_TEST_MODE");
      assert.deepEqual(await fs.readdir(root), []);
      assert.equal(dispatchCount, 0);
    } finally {
      for (const key of keys) {
        const value = previous.get(key);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

test("send authorization enforces owner/SUPERADMIN policy on session and API-key routes", async t => {
  await t.test("owner and SUPERADMIN are allowed; shared access and no ownership are denied", () => {
    assert.equal(canSendWithOwnership("owner", "OWNER", true), true);
    assert.equal(canSendWithOwnership("admin", "SUPERADMIN", false), true);
    assert.equal(canSendWithOwnership("shared-user", "STAFF", false), false);
    assert.equal(canSendWithOwnership("unrelated-user", "OWNER", false), false);
  });

  await t.test("API-key-capable authentication and permission checks precede send side effects", async () => {
    const apiAuth = await readFile(new URL("../../src/lib/api-auth.ts", import.meta.url), "utf8");
    const route = await readFile(new URL("../../src/app/api/messages/[sessionId]/[jid]/send/route.ts", import.meta.url), "utf8");
    const post = route.match(/export async function POST\([\s\S]*$/)?.[0] || "";
    assert.match(apiAuth, /const apiKeyUser = await validateApiKey\(request\)/);
    assert.ok(post.indexOf("getAuthenticatedUser(request)") >= 0);
    assert.ok(post.indexOf("canAccessSession(user.id, user.role, sessionId)") > post.indexOf("getAuthenticatedUser(request)"));
    assert.ok(post.indexOf("guardAttendanceSend(") < post.indexOf("ChatService.sendTextMessage"));
  });
});

test("specialized outbound message routes use idempotency receipts", async t => {
  const routes = [
    "../../src/app/api/messages/[sessionId]/[jid]/contact/route.ts",
    "../../src/app/api/messages/[sessionId]/[jid]/location/route.ts",
    "../../src/app/api/messages/[sessionId]/[jid]/list/route.ts",
    "../../src/app/api/messages/[sessionId]/[jid]/poll/route.ts",
    "../../src/app/api/messages/[sessionId]/[jid]/sticker/route.ts",
    "../../src/app/api/messages/[sessionId]/[jid]/reply/route.ts",
    "../../src/app/api/messages/[sessionId]/[jid]/[messageId]/reply/route.ts",
    "../../src/app/api/messages/[sessionId]/forward/route.ts",
    "../../src/app/api/messages/[sessionId]/broadcast/route.ts",
    "../../src/app/api/messages/[sessionId]/[jid]/spam/route.ts",
    "../../src/app/api/messages/[sessionId]/[jid]/media/route.ts",
    "../../src/app/api/messages/[sessionId]/[jid]/send/route.ts",
    "../../src/app/api/messages/[sessionId]/[jid]/[messageId]/react/route.ts",
    "../../src/app/api/messages/[sessionId]/[jid]/[messageId]/route.ts"
  ];

  for (const routePath of routes) {
    await t.test(routePath, async () => {
      const source = await readFile(new URL(routePath, import.meta.url), "utf8");
      assert.match(source, /sendManuallyOnce/);
      assert.match(source, /Idempotency-Key/);
      assert.match(source, /beforeSend:\s*\(\)\s*=>\s*guardAttendanceSend/);
    });

  }
});

test("broadcast and forward preflight all recipients and broadcast rechecks before dispatch", async () => {
  const broadcast = await readFile(new URL("../../src/app/api/messages/[sessionId]/broadcast/route.ts", import.meta.url), "utf8");
  const forward = await readFile(new URL("../../src/app/api/messages/[sessionId]/forward/route.ts", import.meta.url), "utf8");
  assert.match(broadcast, /beforeSend:[^\n]*sessionId, recipients/);
  assert.match(forward, /beforeSend:[^\n]*sessionId, toJids/);
  const loop = broadcast.slice(broadcast.indexOf("for (let i = 0; i < recipients.length"));
  assert.ok(loop.indexOf("guardAttendanceSend(") >= 0);
  assert.ok(loop.indexOf("guardAttendanceSend(") < loop.indexOf("sendMessage("));
});
