import { randomUUID } from "node:crypto";
import type { AnyMessageContent, WAMessage } from "@whiskeysockets/baileys";

type SyntheticMessage = {
  id: string;
  sessionId: string;
  remoteJid: string;
  keyId: string;
  fromMe: true;
  type: "TEXT";
  content: string;
  status: "SENT";
  timestamp: Date;
};

type Dependencies = {
  persist(message: SyntheticMessage): Promise<void>;
  emit(sessionId: string, message: SyntheticMessage): Promise<void>;
};

export function createSyntheticTransport(runId: string, dependencies: Dependencies) {
  if (!/^[0-9a-f]{32}$/.test(runId)) throw new Error("LAB_TRANSPORT_INVALID_RUN");
  const prefix = `waakg-${runId}`;
  const phone = `999${(BigInt(`0x${runId}`) % BigInt("10000000000000")).toString().padStart(13, "0")}`;
  const jid = `${phone}@s.whatsapp.net`;
  const sessions = new Map([
    [`${prefix}-wa-a`, `${prefix}-session-a`],
    [`${prefix}-wa-b`, `${prefix}-session-b`],
  ]);
  return {
    async send(sessionId: string, destination: string, payload: AnyMessageContent): Promise<WAMessage> {
      const sessionDbId = sessions.get(sessionId);
      if (!sessionDbId || destination !== jid) throw new Error("LAB_TRANSPORT_TARGET_DENIED");
      if (!("text" in payload) || typeof payload.text !== "string" ||
          Object.keys(payload).some(key => key !== "text")) {
        throw new Error("LAB_TRANSPORT_TEXT_ONLY");
      }
      const keyId = `${prefix}-out-${randomUUID()}`;
      const message: SyntheticMessage = {
        id: keyId, sessionId: sessionDbId, remoteJid: jid, keyId,
        fromMe: true, type: "TEXT", content: payload.text, status: "SENT", timestamp: new Date(),
      };
      await dependencies.persist(message);
      await dependencies.emit(sessionId, message);
      return { key: { remoteJid: jid, id: keyId, fromMe: true }, message: { conversation: payload.text } };
    },
  };
}
