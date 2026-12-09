import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSyntheticTransport } from "./wa-akg-synthetic-transport";
import { ResponseJournal } from "../../src/modules/whatsapp/ai/journal";
import { manualSendFingerprint, sendManuallyOnce } from "../../src/modules/whatsapp/ai/manual-send";

test("fake transport only persists and emits its own synthetic text", async () => {
  const runId = "00000000000000000000000000000001";
  const records: unknown[] = [];
  const emissions: unknown[] = [];
  const transport = createSyntheticTransport(runId, {
    async persist(message) { records.push(message); },
    async emit(session, message) { emissions.push({ session, message }); },
  });

  const session = `waakg-${runId}-wa-a`;
  const jid = "9990000000000001@s.whatsapp.net";
  const result = await transport.send(session, jid, { text: "sintetico" });
  assert.equal(result.key.remoteJid, jid);
  assert.equal(records.length, 1);
  assert.equal(emissions.length, 1);
  assert.match(result.key.id ?? "", new RegExp(`^waakg-${runId}-out-`));
  await assert.rejects(transport.send("other", jid, { text: "x" }), /TARGET_DENIED/);
  await assert.rejects(transport.send(session, "other@s.whatsapp.net", { text: "x" }), /TARGET_DENIED/);
  await assert.rejects(transport.send(session, jid, { image: Buffer.from("x") }), /TEXT_ONLY/);
  assert.equal(records.length, 1);
});

test("manual send runs its authorization gate and idempotency before the fake transport", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-akg-transport-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const journal = new ResponseJournal(root, "synthetic-only-secret-32-characters-minimum");
  const runId = "00000000000000000000000000000001";
  const sessionId = `waakg-${runId}-wa-a`;
  const jid = "9990000000000001@s.whatsapp.net";
  let persisted = 0;
  const transport = createSyntheticTransport(runId, {
    async persist() { persisted++; },
    async emit() {},
  });
  let allowed = false;
  const input = {
    sessionId, jid, idempotencyKey: "synthetic-send-key",
    fingerprint: manualSendFingerprint("synthetic message"), journal,
    beforeSend: async () => { if (!allowed) throw new Error("FORBIDDEN"); },
    send: () => transport.send(sessionId, jid, { text: "synthetic message" }),
  };
  await assert.rejects(sendManuallyOnce(input), /FORBIDDEN/);
  assert.equal(persisted, 0);
  allowed = true;
  assert.equal((await sendManuallyOnce(input)).duplicate, false);
  assert.equal((await sendManuallyOnce(input)).duplicate, true);
  assert.equal(persisted, 1);
});

test("persistence failures cannot produce a success or a live event", async () => {
  const runId = "00000000000000000000000000000001";
  let emitted = false;
  const transport = createSyntheticTransport(runId, {
    async persist() { throw new Error("synthetic persistence failure"); },
    async emit() { emitted = true; },
  });
  await assert.rejects(
    transport.send(`waakg-${runId}-wa-a`, "9990000000000001@s.whatsapp.net", { text: "x" }),
    /synthetic persistence failure/,
  );
  assert.equal(emitted, false);
  assert.throws(() => createSyntheticTransport("not-a-run", {
    async persist() {}, async emit() {},
  }), /INVALID_RUN/);
});
