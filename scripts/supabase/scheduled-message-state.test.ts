import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createScheduledMessageStateStore,
  type ScheduledMessageClaim,
} from "../../src/lib/supabase/scheduled-message-state";

test("scheduler state store scopes atomic claims to the configured clinic", async () => {
  const calls: Array<{ name: string; body: Record<string, unknown> }> = [];
  const store = createScheduledMessageStateStore(async <T>(name: string, body: Record<string, unknown>) => {
    calls.push({ name, body });
    return { status: "PROCESSING", claimed: true, attempt_count: 1 } as T;
  }, () => "fictional-demo");

  const result = await store.claim("schedule-1", true);

  assert.deepEqual(result, { status: "PROCESSING", claimed: true, attempt_count: 1 });
  assert.deepEqual(calls, [{
    name: "wa_claim_scheduled_message",
    body: { p_clinic: "fictional-demo", p_schedule_id: "schedule-1", p_allow_new: true },
  }]);
});

test("scheduler state store can reconcile a pre-existing claim without creating a sendable row", async () => {
  let body: Record<string, unknown> | undefined;
  const store = createScheduledMessageStateStore(async <T>(_name: string, request: Record<string, unknown>) => {
    body = request;
    return { status: "UNTRACKED_REVIEW", claimed: false, attempt_count: 0 } as T;
  }, () => "fictional-demo");

  const result: ScheduledMessageClaim = await store.claim("legacy-processing", false);

  assert.equal(result.status, "UNTRACKED_REVIEW");
  assert.equal(result.claimed, false);
  assert.equal(body?.p_allow_new, false);
});

test("scheduler state store records only an outcome code and scoped job identity", async () => {
  let captured: { name: string; body: Record<string, unknown> } | undefined;
  const store = createScheduledMessageStateStore(async <T>(name: string, body: Record<string, unknown>) => {
    captured = { name, body };
    return true as T;
  }, () => "fictional-demo");

  assert.equal(await store.finish("schedule-2", 3, "UNKNOWN_REVIEW", "SEND_OUTCOME_UNKNOWN"), true);
  assert.deepEqual(captured, {
    name: "wa_finish_scheduled_message",
    body: {
      p_clinic: "fictional-demo",
      p_schedule_id: "schedule-2",
      p_attempt_count: 3,
      p_outcome: "UNKNOWN_REVIEW",
      p_error_code: "SEND_OUTCOME_UNKNOWN",
    },
  });
  assert.equal(JSON.stringify(captured).includes("patient"), false);
});

test("scheduler state store rejects empty IDs before contacting Supabase", async () => {
  let called = false;
  const store = createScheduledMessageStateStore(async () => {
    called = true;
    throw new Error("Unexpected RPC call");
  }, () => "fictional-demo");

  await assert.rejects(store.claim("  ", true), /SCHEDULE_ID_REQUIRED/);
  await assert.rejects(store.finish("", 1, "FAILED"), /SCHEDULE_ID_REQUIRED/);
  await assert.rejects(store.finish("schedule", 0, "FAILED"), /ATTEMPT_COUNT_REQUIRED/);
  assert.equal(called, false);
});

test("scheduler state store propagates persistence failures instead of claiming success", async () => {
  const store = createScheduledMessageStateStore(async () => {
    throw new Error("SUPABASE_UNAVAILABLE");
  }, () => "fictional-demo");

  await assert.rejects(store.claim("schedule-3", true), /SUPABASE_UNAVAILABLE/);
});

test("simulated Supabase claim prevents concurrent duplicate processing", async () => {
  const rows = new Map<string, { status: string; attempts: number; leaseExpiresAt: number }>();
  const store = createScheduledMessageStateStore(async <T>(name: string, body: Record<string, unknown>) => {
    const id = String(body.p_schedule_id);
    if (name === "wa_claim_scheduled_message") {
      let row = rows.get(id);
      if (!row && body.p_allow_new) {
        row = { status: "PENDING", attempts: 0, leaseExpiresAt: 0 };
        rows.set(id, row);
      }
      if (!row) return { status: "UNTRACKED_REVIEW", claimed: false, attempt_count: 0 } as T;
      if (row.status === "PROCESSING") return { status: row.status, claimed: false, attempt_count: row.attempts } as T;
      if (row.status !== "PENDING") return { status: row.status, claimed: false, attempt_count: row.attempts } as T;
      row.status = "PROCESSING";
      row.attempts++;
      row.leaseExpiresAt = Date.now() + 15 * 60 * 1000;
      return { status: row.status, claimed: true, attempt_count: row.attempts } as T;
    }
    return false as T;
  }, () => "fictional-demo");

  const [first, concurrent] = await Promise.all([
    store.claim("schedule-concurrent", true),
    store.claim("schedule-concurrent", true),
  ]);
  assert.equal([first, concurrent].filter(result => result.claimed).length, 1);
  assert.equal(rows.get("schedule-concurrent")?.attempts, 1);
});

test("simulated expired claim requires review and cannot be reclaimed", async () => {
  const rows = new Map<string, { status: string; attempts: number; leaseExpiresAt: number }>([
    ["schedule-expired", { status: "PROCESSING", attempts: 1, leaseExpiresAt: Date.now() - 1 }],
  ]);
  const store = createScheduledMessageStateStore(async <T>(name: string, body: Record<string, unknown>) => {
    const row = rows.get(String(body.p_schedule_id));
    if (!row) throw new Error("MISSING_FIXTURE");
    if (name === "wa_claim_scheduled_message" && row.status === "PROCESSING" && row.leaseExpiresAt <= Date.now()) {
      row.status = "UNKNOWN_REVIEW";
      return { status: row.status, claimed: false, attempt_count: row.attempts } as T;
    }
    return { status: row.status, claimed: false, attempt_count: row.attempts } as T;
  }, () => "fictional-demo");

  const recovered = await store.claim("schedule-expired", false);
  const retry = await store.claim("schedule-expired", true);
  assert.equal(recovered.status, "UNKNOWN_REVIEW");
  assert.equal(recovered.claimed, false);
  assert.equal(retry.status, "UNKNOWN_REVIEW");
  assert.equal(retry.claimed, false);
  assert.equal(rows.get("schedule-expired")?.attempts, 1);
});

test("fencing rejects a stale worker finishing a later attempt", async () => {
  const row = { status: "PROCESSING", attempts: 2, leaseExpiresAt: Date.now() + 60_000 };
  let eventCount = 0;
  const store = createScheduledMessageStateStore(async <T>(name: string, body: Record<string, unknown>) => {
    if (name !== "wa_finish_scheduled_message") throw new Error("UNEXPECTED_RPC");
    if (body.p_attempt_count !== row.attempts || row.status !== "PROCESSING") return false as T;
    row.status = String(body.p_outcome);
    row.leaseExpiresAt = 0;
    eventCount++;
    return true as T;
  }, () => "fictional-demo");

  assert.equal(await store.finish("schedule-fenced", 1, "SENT"), false);
  assert.equal(row.status, "PROCESSING");
  assert.equal(eventCount, 0);
  assert.equal(await store.finish("schedule-fenced", 2, "SENT"), true);
  assert.equal(row.status, "SENT");
  assert.equal(eventCount, 1);
});
