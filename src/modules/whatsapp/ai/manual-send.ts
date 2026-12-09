import { createHash } from "node:crypto";
import { createResponseJournal, type ChatState, type ResponseJournal } from "./journal";
import {
  assertControlledWhatsAppTestRecipient,
  isControlledTestMode,
  isControlledWhatsAppTestSession,
  isIsolatedDevMode,
  isolatedDevContactJid,
} from "@/lib/runtime-mode";

type ManualSendReceipt = {
  status: "sending" | "sent" | "unknown";
  fingerprint: string;
};

export class ManualSendError extends Error {
  constructor(
    readonly code: "INVALID_IDEMPOTENCY_KEY" | "IDEMPOTENCY_CONFLICT" | "SEND_RESULT_UNKNOWN" | "ATTENDANCE_FORBIDDEN" | "ATTENDANCE_UNAVAILABLE" | "CONTROLLED_TEST_MODE" | "ISOLATED_DEV_CONTENT_BLOCKED",
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "ManualSendError";
  }
}

export function manualSendFingerprint(...parts: Array<string | Buffer | Uint8Array>) {
  const hash = createHash("sha256");
  for (const part of parts) {
    if (typeof part === "string") {
      hash.update(`string:${Buffer.byteLength(part)}:`);
      hash.update(part);
    } else {
      hash.update(`bytes:${part.byteLength}:`);
      hash.update(part);
    }
  }
  return hash.digest("hex");
}

export async function sendManuallyOnce<T>(input: {
  sessionId: string;
  jid: string;
  idempotencyKey: string | null | undefined;
  fingerprint: string;
  send: () => Promise<T>;
  beforeSend?: () => Promise<void>;
  additionalJids?: string[];
  journal?: ResponseJournal;
  controlledTestMessageType?: "text";
  // false para notificações do sistema (ex.: confirmação de agenda):
  // o envio não caracteriza atendimento humano nem pausa a automação.
  markChatHuman?: boolean;
}): Promise<{ duplicate: boolean; result?: T }> {
  const { sessionId, jid, idempotencyKey, fingerprint, send } = input;
  if (isIsolatedDevMode() && (!isolatedDevContactJid() || jid !== isolatedDevContactJid()
    || (input.additionalJids || []).some(recipient => recipient !== jid))) {
    throw new ManualSendError("ISOLATED_DEV_CONTENT_BLOCKED", "Message sending is disabled for this destination.", 503);
  }
  if (isControlledTestMode()) {
    if (
      input.controlledTestMessageType !== "text"
      || !isControlledWhatsAppTestSession(sessionId)
      || (input.additionalJids?.length ?? 0) > 0
      || !input.journal
    ) {
      throw new ManualSendError("CONTROLLED_TEST_MODE", "Message sending is disabled in controlled test mode.", 503);
    }
    try {
      assertControlledWhatsAppTestRecipient(sessionId, jid);
    } catch {
      throw new ManualSendError("CONTROLLED_TEST_MODE", "Message sending is disabled in controlled test mode.", 503);
    }
  }
  if (!idempotencyKey || idempotencyKey.length > 128 || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    throw new ManualSendError("INVALID_IDEMPOTENCY_KEY", "A valid Idempotency-Key is required.", 400);
  }

  const journal = input.journal || createResponseJournal();
  const requestKey = JSON.stringify(["manual_send", sessionId, idempotencyKey]);
  const requestLock = JSON.stringify(["manual_send_lock", sessionId, idempotencyKey]);
  const chatScopes = [...new Set([jid, ...(input.additionalJids || [])])]
    .sort()
    .map(chatJid => JSON.stringify([sessionId, chatJid]));
  const withChatLocks = async <R>(index: number, work: () => Promise<R>): Promise<R> => {
    if (index >= chatScopes.length) return work();
    return journal.locked(chatScopes[index], () => withChatLocks(index + 1, work));
  };
  const claim = await journal.locked(requestLock, async () => {
    const previous = await journal.read<ManualSendReceipt>(requestKey);
    if (previous) {
      if (previous.fingerprint !== fingerprint) {
        throw new ManualSendError("IDEMPOTENCY_CONFLICT", "This Idempotency-Key was already used for a different message.", 409);
      }
      if (previous.status === "sent") return { kind: "duplicate" as const };
      throw new ManualSendError("SEND_RESULT_UNKNOWN", "The previous send is still in progress or has an uncertain result. Do not retry with a new key.", 409);
    }

    return withChatLocks(0, async () => {
      // Authorization failures must leave both chat state and the receipt untouched.
      // The callback runs under all recipient locks, before any dispatch side effect.
      await input.beforeSend?.();
      for (const chatScope of chatScopes) {
        const chat = (await journal.read<ChatState>(chatScope)) || { human: false, botIds: [] };
        if (input.markChatHuman !== false) {
          chat.human = true;
          chat.humanSince = new Date().toISOString();
          await journal.write(chatScope, chat);
        }
      }
      await journal.write(requestKey, { status: "sending", fingerprint } satisfies ManualSendReceipt);

      try {
        return {
          kind: "dispatch" as const,
          transport: send().then(
            result => ({ kind: "resolved" as const, result }),
            () => ({ kind: "rejected" as const })
          )
        };
      } catch {
        return { kind: "dispatch_error" as const };
      }
    });
  });

  if (claim.kind === "duplicate") return { duplicate: true };

  let result: T;
  try {
    if (claim.kind === "dispatch_error") throw new Error("transport dispatch threw before returning a result");
    const outcome = await claim.transport;
    if (outcome.kind === "rejected") throw new Error("transport returned an uncertain result");
    result = outcome.result;
  } catch {
    await journal.locked(requestLock, async () => {
      await journal.write(requestKey, { status: "unknown", fingerprint } satisfies ManualSendReceipt);
    });
    throw new ManualSendError("SEND_RESULT_UNKNOWN", "The send result is uncertain. Do not retry automatically.", 409);
  }

  try {
    await journal.locked(requestLock, async () => {
      await journal.write(requestKey, { status: "sent", fingerprint } satisfies ManualSendReceipt);
    });
  } catch {
    throw new ManualSendError("SEND_RESULT_UNKNOWN", "The message may have been sent, but its receipt could not be finalized. Do not retry.", 409);
  }
  return { duplicate: false, result };
}
