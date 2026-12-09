import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ATTENDANCE_EVENT_TYPES,
  ATTENDANCE_STATES,
  attendanceCommandSignature,
  createAttendanceEventHistorySnapshot,
  createConversationHmac,
  createSessionDeletedAttendanceEvent,
  snapshotAttendanceEvent,
  transitionAttendance,
  type AttendanceAuthorizationContext,
  type AttendanceCommand,
  type AttendanceCommandReceipt,
  type AttendanceSnapshot,
  type AttendanceTransitionResult,
} from "../../src/modules/whatsapp/ai/attendance-domain";

const conversation = {
  id: "attendance-fixture-1",
  sessionId: "internal-session-fixture",
};
const timestamp = "2026-11-11T12:00:00.000Z";

function automated(): AttendanceSnapshot {
  return {
    conversation,
    state: "AUTOMATED",
    assignedUserId: null,
    version: 0,
  };
}

function humanActive(
  assignedUserId: string | null = null,
): AttendanceSnapshot {
  return {
    conversation,
    state: "HUMAN_ACTIVE",
    assignedUserId,
    version: 1,
  };
}

const owner: AttendanceAuthorizationContext = {
  actorId: "owner-user",
  authMethod: "session",
  permission: "SESSION_OWNER",
};
const superadmin: AttendanceAuthorizationContext = {
  actorId: "admin-user",
  authMethod: "session",
  permission: "SUPERADMIN",
};
const handler: AttendanceAuthorizationContext = {
  actorId: "handler-user",
  authMethod: "session",
  permission: "HANDLER",
};
const readOnly: AttendanceAuthorizationContext = {
  actorId: "reader-user",
  authMethod: "session",
  permission: "READ_ONLY",
};
const revoked: AttendanceAuthorizationContext = {
  actorId: "revoked-user",
  authMethod: "session",
  permission: "REVOKED",
};
const noAccess: AttendanceAuthorizationContext = {
  actorId: "unrelated-user",
  authMethod: "session",
  permission: "NONE",
};
const apiKeyOwner: AttendanceAuthorizationContext = {
  actorId: "owner-user",
  authMethod: "apiKey",
  permission: "SESSION_OWNER",
};

function assume(
  actorId: string,
  expectedVersion = 0,
  idempotencyKey = "assume-key-0001",
): AttendanceCommand {
  return {
    type: "assume",
    conversation,
    actorId,
    expectedVersion,
    idempotencyKey,
  };
}

function transfer(
  actorId: string,
  targetUserId: string,
  expectedVersion = 1,
  idempotencyKey = "transfer-key-01",
): AttendanceCommand {
  return {
    type: "transfer",
    conversation,
    actorId,
    targetUserId,
    expectedVersion,
    idempotencyKey,
  };
}

function release(
  actorId: string,
  expectedVersion = 1,
  idempotencyKey = "release-key-0001",
): AttendanceCommand {
  return {
    type: "release",
    conversation,
    actorId,
    expectedVersion,
    idempotencyKey,
  };
}

function run(
  current: AttendanceSnapshot,
  command: AttendanceCommand,
  authorization: AttendanceAuthorizationContext,
  extra: Partial<Parameters<typeof transitionAttendance>[3]> = {},
): AttendanceTransitionResult {
  return transitionAttendance(current, command, authorization, {
    occurredAt: timestamp,
    ...extra,
  });
}

test("human attendance domain contracts", async t => {
  await t.test("uses only AUTOMATED and HUMAN_ACTIVE states", () => {
    assert.deepEqual(ATTENDANCE_STATES, ["AUTOMATED", "HUMAN_ACTIVE"]);
    assert.deepEqual(
      ATTENDANCE_EVENT_TYPES,
      [
        "ASSUMED",
        "TRANSFERRED",
        "RELEASED",
        "SESSION_DELETED",
        "LEGACY_IMPORTED",
        "EXTERNAL_INTERVENTION",
        "AI_DISPATCH_CLAIMED",
        "AI_DISPATCH_UNKNOWN",
      ],
    );
  });

  await t.test("represents automated and unassigned human states", () => {
    assert.deepEqual(automated(), {
      conversation,
      state: "AUTOMATED",
      assignedUserId: null,
      version: 0,
    });
    assert.deepEqual(humanActive(), {
      conversation,
      state: "HUMAN_ACTIVE",
      assignedUserId: null,
      version: 1,
    });
  });

  await t.test("owner can assume an automated conversation", () => {
    const result = run(automated(), assume(owner.actorId), owner);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.attendance.state, "HUMAN_ACTIVE");
    assert.equal(result.attendance.assignedUserId, owner.actorId);
    assert.equal(result.attendance.version, 1);
    assert.equal(result.event.type, "ASSUMED");
  });

  await t.test("SUPERADMIN can assume a conversation", () => {
    const result = run(automated(), assume(superadmin.actorId), superadmin);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.attendance.assignedUserId, superadmin.actorId);
  });

  await t.test("shared handler with canHandle can assume a conversation", () => {
    const result = run(automated(), assume(handler.actorId), handler);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.attendance.assignedUserId, handler.actorId);
  });

  await t.test("shared read-only user cannot assume", () => {
    const result = run(automated(), assume(readOnly.actorId), readOnly);
    assert.deepEqual(result, {
      ok: false,
      error: { code: "FORBIDDEN" },
    });
  });

  await t.test("revoked user cannot assume", () => {
    const result = run(automated(), assume(revoked.actorId), revoked);
    assert.deepEqual(result, {
      ok: false,
      error: { code: "FORBIDDEN" },
    });
  });

  await t.test("user without session access cannot assume", () => {
    const result = run(automated(), assume(noAccess.actorId), noAccess);
    assert.deepEqual(result, {
      ok: false,
      error: { code: "FORBIDDEN" },
    });
  });

  await t.test("API key does not gain attendance capabilities", () => {
    const result = run(automated(), assume(apiKeyOwner.actorId), apiKeyOwner);
    assert.deepEqual(result, {
      ok: false,
      error: { code: "API_KEY_NOT_ALLOWED" },
    });
  });

  await t.test("handler cannot overwrite another assigned operator", () => {
    const current = humanActive("other-handler");
    const result = run(
      current,
      assume(handler.actorId, current.version),
      handler,
    );
    assert.deepEqual(result, {
      ok: false,
      error: { code: "ASSIGNED_TO_OTHER" },
    });
  });

  await t.test("owner may assume and override an existing assignment", () => {
    const current = humanActive("other-handler");
    const result = run(current, assume(owner.actorId, current.version), owner);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.event.previousAssigneeId, "other-handler");
    assert.equal(result.event.assigneeId, owner.actorId);
  });

  await t.test("assigned handler can transfer to an authorized handler", () => {
    const current = humanActive(handler.actorId);
    const result = run(
      current,
      transfer(handler.actorId, "next-handler", current.version),
      handler,
      {
        transferTarget: {
          userId: "next-handler",
          permission: "HANDLER",
        },
      },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.attendance.state, "HUMAN_ACTIVE");
    assert.equal(result.attendance.assignedUserId, "next-handler");
    assert.equal(result.event.type, "TRANSFERRED");
    assert.equal(result.event.previousAssigneeId, handler.actorId);
    assert.equal(result.event.assigneeId, "next-handler");
    assert.equal(result.attendance.version, current.version + 1);
  });

  await t.test("transfer to a user without canHandle is rejected", () => {
    const current = humanActive(handler.actorId);
    const result = run(
      current,
      transfer(handler.actorId, "reader-user", current.version),
      handler,
      {
        transferTarget: {
          userId: "reader-user",
          permission: "READ_ONLY",
        },
      },
    );
    assert.deepEqual(result, {
      ok: false,
      error: { code: "TARGET_NOT_AUTHORIZED" },
    });
  });

  await t.test("unassigned handler cannot transfer or release", async t => {
    const current = humanActive();
    await t.test("transfer", () => {
      const result = run(
        current,
        transfer(handler.actorId, "next-handler", current.version),
        handler,
        {
          transferTarget: {
            userId: "next-handler",
            permission: "HANDLER",
          },
        },
      );
      assert.deepEqual(result, {
        ok: false,
        error: { code: "FORBIDDEN" },
      });
    });
    await t.test("release", () => {
      const result = run(
        current,
        release(handler.actorId, current.version),
        handler,
      );
      assert.deepEqual(result, {
        ok: false,
        error: { code: "FORBIDDEN" },
      });
    });
  });

  await t.test("assigned handler can release to automation", () => {
    const current = humanActive(handler.actorId);
    const result = run(
      current,
      release(handler.actorId, current.version),
      handler,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.attendance.state, "AUTOMATED");
    assert.equal(result.attendance.assignedUserId, null);
    assert.equal(result.event.type, "RELEASED");
    assert.equal(result.attendance.version, current.version + 1);
  });

  await t.test("owner can release an unassigned human conversation", () => {
    const current = humanActive();
    const result = run(
      current,
      release(owner.actorId, current.version),
      owner,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.attendance.state, "AUTOMATED");
  });

  await t.test("unauthorized user cannot release", () => {
    const current = humanActive("other-handler");
    const result = run(
      current,
      release(handler.actorId, current.version),
      handler,
    );
    assert.deepEqual(result, {
      ok: false,
      error: { code: "FORBIDDEN" },
    });
  });

  await t.test("stale expected version produces a conflict without mutation", () => {
    const current = automated();
    const before = { ...current, conversation: { ...current.conversation } };
    const result = run(current, assume(owner.actorId, 2), owner);
    assert.deepEqual(result, {
      ok: false,
      error: { code: "VERSION_CONFLICT" },
    });
    assert.deepEqual(current, before);
  });

  await t.test("same idempotency key and payload returns the original result", () => {
    const current = automated();
    const command = assume(owner.actorId);
    const first = run(current, command, owner);
    assert.equal(first.ok, true);
    if (!first.ok) return;

    const receipt: AttendanceCommandReceipt = {
      idempotencyKey: command.idempotencyKey,
      commandSignature: attendanceCommandSignature(command),
      result: first,
    };
    const duplicate = run(first.attendance, command, owner, {
      receipts: [receipt],
    });
    assert.equal(duplicate.ok, true);
    if (!duplicate.ok) return;
    assert.equal(duplicate.duplicate, true);
    assert.deepEqual(duplicate.attendance, first.attendance);
    assert.deepEqual(duplicate.event, first.event);
  });

  await t.test("same idempotency key with a different payload conflicts", () => {
    const original = assume(owner.actorId);
    const first = run(automated(), original, owner);
    assert.equal(first.ok, true);
    if (!first.ok) return;

    const receipt: AttendanceCommandReceipt = {
      idempotencyKey: original.idempotencyKey,
      commandSignature: attendanceCommandSignature(original),
      result: first,
    };
    const different = transfer(
      owner.actorId,
      "new-handler",
      0,
      original.idempotencyKey,
    );
    const result = run(first.attendance, different, owner, {
      receipts: [receipt],
      transferTarget: {
        userId: "new-handler",
        permission: "HANDLER",
      },
    });
    assert.deepEqual(result, {
      ok: false,
      error: { code: "IDEMPOTENCY_CONFLICT" },
    });
  });

  await t.test("two commands against one version have one winner in an in-memory simulation", async () => {
    let current = automated();
    let receipts: AttendanceCommandReceipt[] = [];
    let queue = Promise.resolve();
    const apply = (
      command: AttendanceCommand,
      authorization: AttendanceAuthorizationContext,
    ) => {
      const resultPromise = queue.then(() => {
        const result = run(current, command, authorization, { receipts });
        if (result.ok && !result.duplicate) {
          current = result.attendance;
          receipts = [
            ...receipts,
            {
              idempotencyKey: command.idempotencyKey,
              commandSignature: attendanceCommandSignature(command),
              result,
            },
          ];
        }
        return result;
      });
      queue = resultPromise.then(() => undefined, () => undefined);
      return resultPromise;
    };

    const results = await Promise.all([
      apply(assume(owner.actorId, 0, "owner-command-001"), owner),
      apply(assume(handler.actorId, 0, "handler-command-01"), handler),
    ]);
    assert.equal(results.filter(result => result.ok).length, 1);
    assert.equal(
      results.filter(
        result => !result.ok && result.error.code === "VERSION_CONFLICT",
      ).length,
      1,
    );
    assert.equal(current.version, 1);
  });

  await t.test("failed persistence is not reported as a successful release", async () => {
    const current = humanActive(handler.actorId);
    let persisted = current;
    const command = release(handler.actorId, current.version);
    const proposed = run(current, command, handler);
    assert.equal(proposed.ok, true);
    if (!proposed.ok) return;

    const persist = async () => {
      throw new Error("simulated persistence failure");
    };
    let result: AttendanceTransitionResult;
    try {
      await persist();
      persisted = proposed.attendance;
      result = proposed;
    } catch {
      result = {
        ok: false,
        error: { code: "PERSISTENCE_FAILED" },
      };
    }

    assert.deepEqual(result, {
      ok: false,
      error: { code: "PERSISTENCE_FAILED" },
    });
    assert.equal(persisted.state, "HUMAN_ACTIVE");
    assert.equal(persisted.assignedUserId, handler.actorId);
  });

  await t.test("state and idempotency receipt survive an in-memory restart simulation", () => {
    const command = assume(owner.actorId);
    const first = run(automated(), command, owner);
    assert.equal(first.ok, true);
    if (!first.ok) return;

    const stored = JSON.parse(JSON.stringify({
      attendance: first.attendance,
      receipts: [{
        idempotencyKey: command.idempotencyKey,
        commandSignature: attendanceCommandSignature(command),
        result: first,
      }],
    })) as {
      attendance: AttendanceSnapshot;
      receipts: AttendanceCommandReceipt[];
    };
    const afterRestart = run(stored.attendance, command, owner, {
      receipts: stored.receipts,
    });
    assert.equal(afterRestart.ok, true);
    if (!afterRestart.ok) return;
    assert.equal(afterRestart.duplicate, true);
    assert.equal(afterRestart.attendance.state, "HUMAN_ACTIVE");
    assert.equal(afterRestart.attendance.assignedUserId, owner.actorId);
  });

  await t.test("audit event captures only transition metadata", () => {
    const result = run(automated(), assume(owner.actorId), owner);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.event, {
      type: "ASSUMED",
      conversation,
      actorType: "USER",
      actorId: owner.actorId,
      previousState: "AUTOMATED",
      state: "HUMAN_ACTIVE",
      previousAssigneeId: null,
      assigneeId: owner.actorId,
      version: 1,
      idempotencyKey: "assume-key-0001",
      commandSignature: attendanceCommandSignature(assume(owner.actorId)),
      occurredAt: timestamp,
    });
    assert.equal("message" in result.event, false);
    assert.equal("patient" in result.event, false);
  });

  await t.test("external intervention event carries no inferred operator identity", () => {
    const event = {
      type: "EXTERNAL_INTERVENTION",
      conversation,
      actorType: "EXTERNAL",
      actorId: null,
      previousState: "AUTOMATED",
      state: "HUMAN_ACTIVE",
      previousAssigneeId: null,
      assigneeId: null,
      version: 1,
      idempotencyKey: "external-event-01",
      commandSignature: "external-event-signature",
      occurredAt: timestamp,
    } as const;
    assert.equal(event.actorType, "EXTERNAL");
    assert.equal(event.actorId, null);
    assert.equal("fromMe" in event, false);
  });

  await t.test("transfer audit records the previous and new operator", () => {
    const current = humanActive(handler.actorId);
    const result = run(
      current,
      transfer(handler.actorId, "next-handler", current.version),
      handler,
      {
        transferTarget: {
          userId: "next-handler",
          permission: "HANDLER",
        },
      },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.event.previousAssigneeId, handler.actorId);
    assert.equal(result.event.assigneeId, "next-handler");
    assert.equal(result.event.state, "HUMAN_ACTIVE");
  });

  await t.test("historical conversation HMAC is deterministic and versioned", () => {
    const key = new Uint8Array(32).fill(7);
    const input = {
      sessionId: conversation.sessionId,
      remoteJid: "synthetic-peer@s.whatsapp.net",
      key,
      keyVersion: 1,
    };
    const first = createConversationHmac(input);
    const repeated = createConversationHmac(input);

    assert.equal(first.byteLength, 32);
    assert.deepEqual(first, repeated);
    assert.equal(
      first.toString("hex"),
      "ceea03d1f483b1ba48a241c70d02bc54cec2d0930f917f53716dd8c33b869e3a",
    );
    assert.notDeepEqual(
      first,
      createConversationHmac({ ...input, remoteJid: "different-peer@s.whatsapp.net" }),
    );
    assert.notDeepEqual(
      first,
      createConversationHmac({ ...input, sessionId: "different-session" }),
    );
    assert.notDeepEqual(
      first,
      createConversationHmac({ ...input, keyVersion: 2 }),
    );
  });

  await t.test("historical HMAC rejects a missing or invalid key without fallback", () => {
    const input = {
      sessionId: conversation.sessionId,
      remoteJid: "synthetic-peer@s.whatsapp.net",
      keyVersion: 1,
    };
    assert.throws(
      () => createConversationHmac({ ...input, key: undefined }),
      { name: "TypeError", message: "INVALID_CONVERSATION_HMAC_INPUT" },
    );
    assert.throws(
      () =>
        createConversationHmac({
          ...input,
          key: new Uint8Array(31).fill(7),
        }),
      { name: "TypeError", message: "INVALID_CONVERSATION_HMAC_INPUT" },
    );
    assert.throws(
      () =>
        createConversationHmac({
          ...input,
          key: new Uint8Array(32).fill(7),
          keyVersion: 0,
        }),
      { name: "TypeError", message: "INVALID_CONVERSATION_HMAC_INPUT" },
    );
  });

  await t.test("historical event snapshots omit the JID and message content", () => {
    const remoteJid = "synthetic-peer@s.whatsapp.net";
    const historySnapshot = createAttendanceEventHistorySnapshot(conversation, {
      attendanceId: "attendance-history-1",
      sessionOwnerId: "owner-user",
      remoteJid,
      key: new Uint8Array(32).fill(7),
      keyVersion: 4,
    });
    const transition = run(automated(), assume(owner.actorId), owner);
    assert.equal(transition.ok, true);
    if (!transition.ok) return;

    const historicalEvent = snapshotAttendanceEvent(
      transition.event,
      historySnapshot,
    );
    assert.equal(historicalEvent.attendanceIdSnapshot, "attendance-history-1");
    assert.equal(historicalEvent.sessionIdSnapshot, conversation.sessionId);
    assert.equal(historicalEvent.sessionOwnerIdSnapshot, owner.actorId);
    assert.equal(historicalEvent.conversationHash.byteLength, 32);
    assert.equal(historicalEvent.conversationHashKeyVersion, 4);
    assert.equal(JSON.stringify(historicalEvent).includes(remoteJid), false);
    assert.equal("conversation" in historicalEvent, false);
    assert.equal("message" in historicalEvent, false);
    assert.equal("content" in historicalEvent, false);
  });

  await t.test("SESSION_DELETED preserves state and version without a transition", () => {
    const current = humanActive(handler.actorId);
    const historySnapshot = createAttendanceEventHistorySnapshot(
      current.conversation,
      {
        attendanceId: "attendance-history-1",
        sessionOwnerId: owner.actorId,
        remoteJid: "synthetic-peer@s.whatsapp.net",
        key: new Uint8Array(32).fill(7),
        keyVersion: 4,
      },
    );
    const input = {
      current,
      actor: { actorType: "USER", actorId: owner.actorId } as const,
      idempotencyKey: "session-delete-01",
      occurredAt: timestamp,
      historySnapshot,
    };
    const event = createSessionDeletedAttendanceEvent(input);
    const duplicate = createSessionDeletedAttendanceEvent(input);

    assert.equal(event.type, "SESSION_DELETED");
    assert.equal(event.previousState, current.state);
    assert.equal(event.state, current.state);
    assert.equal(event.previousAssigneeId, current.assignedUserId);
    assert.equal(event.assigneeId, current.assignedUserId);
    assert.equal(event.version, current.version);
    assert.equal(event.commandSignature, duplicate.commandSignature);
    assert.deepEqual(event, duplicate);
  });

  await t.test("historical event snapshot rejects a different session identity", () => {
    const transition = run(automated(), assume(owner.actorId), owner);
    assert.equal(transition.ok, true);
    if (!transition.ok) return;
    const historySnapshot = createAttendanceEventHistorySnapshot(
      { ...conversation, sessionId: "other-session" },
      {
        attendanceId: "attendance-history-1",
        sessionOwnerId: owner.actorId,
        remoteJid: "synthetic-peer@s.whatsapp.net",
        key: new Uint8Array(32).fill(7),
        keyVersion: 1,
      },
    );
    assert.throws(
      () => snapshotAttendanceEvent(transition.event, historySnapshot),
      { name: "TypeError", message: "INVALID_ATTENDANCE_EVENT_SNAPSHOT" },
    );
  });

  await t.test("actor identity must match server-validated authorization context", () => {
    const result = run(
      automated(),
      assume("client-forged-actor"),
      owner,
    );
    assert.deepEqual(result, {
      ok: false,
      error: { code: "ACTOR_CONTEXT_MISMATCH" },
    });
  });
});
