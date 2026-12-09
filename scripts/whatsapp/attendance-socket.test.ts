import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attendanceConversationRoom,
  emitConversationMessageUpdates,
} from "../../src/lib/attendance-socket";

test("live message updates target only the currently assigned handler", async () => {
  const emissions: { room: string; event: string; payload: unknown }[] = [];
  const io = {
    to(room: string) {
      return {
        emit(event: string, payload: unknown) {
          emissions.push({ room, event, payload });
        },
      };
    },
  };
  let assignedUserId: string | null = "handler-current";
  const messages = [
    { remoteJid: "chat-one@s.whatsapp.net", keyId: "one" },
    { remoteJid: "chat-one@s.whatsapp.net", keyId: "two" },
    { remoteJid: "chat-two@s.whatsapp.net", keyId: "three" },
  ];

  await emitConversationMessageUpdates(io, "public-session", messages, async jid =>
    jid === "chat-one@s.whatsapp.net" ? assignedUserId : null
  );

  assert.equal(emissions[0].room, "public-session");
  assert.deepEqual(emissions[0].payload, messages);
  assert.equal(emissions.length, 2);
  assert.equal(emissions[1].room, attendanceConversationRoom(
    "public-session",
    "chat-one@s.whatsapp.net",
    "handler-current",
  ));
  assert.equal(emissions[1].room.includes("chat-one"), false);
  assert.deepEqual(emissions[1].payload, messages.slice(0, 2));

  emissions.length = 0;
  assignedUserId = "handler-new";
  await emitConversationMessageUpdates(io, "public-session", messages.slice(0, 1), async () => assignedUserId);
  assert.equal(emissions[1].room, attendanceConversationRoom(
    "public-session",
    "chat-one@s.whatsapp.net",
    "handler-new",
  ));
});
