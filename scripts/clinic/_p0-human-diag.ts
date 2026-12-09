import { prisma } from "@/lib/prisma";
import { createResponseJournal } from "../../src/modules/whatsapp/ai/journal";

const SESSION = "fh8uql";
const JID = "559196324825@s.whatsapp.net";

async function main() {
  const session = await prisma.session.findUnique({
    where: { sessionId: SESSION },
    select: { id: true },
  });
  if (!session) throw new Error("session not found");

  // Recent inbound messages around 17:50-18:00Z
  const inbound = await prisma.message.findMany({
    where: {
      sessionId: session.id,
      remoteJid: JID,
      fromMe: false,
      timestamp: { gte: new Date("2026-11-26T17:40:00Z") },
    },
    orderBy: { timestamp: "asc" },
    select: { keyId: true, content: true, timestamp: true },
  });
  console.log("INBOUND", JSON.stringify(inbound, null, 0));

  // Conversation events for this attendance
  const attendances = await prisma.conversationAttendance.findMany({
    where: { sessionId: session.id, remoteJid: JID },
    select: { id: true, state: true, version: true, assignedUserId: true, updatedAt: true },
  });
  console.log("ATTENDANCE", JSON.stringify(attendances, (k, v) => typeof v === "bigint" ? Number(v) : v));
  for (const a of attendances) {
    const events = await prisma.conversationEvent.findMany({
      where: { attendanceId: a.id },
      orderBy: { occurredAt: "asc" },
      select: {
        type: true, actorType: true, actorId: true, previousState: true,
        state: true, version: true, occurredAt: true, idempotencyKey: true,
      },
    });
    console.log("EVENTS", a.id, JSON.stringify(events, (k, v) => typeof v === "bigint" ? Number(v) : v));
  }

  // Journal: chat state + receipts for recent inbound messageIds + referrals
  const journal = createResponseJournal();
  const chat = await journal.read<Record<string, unknown>>(JSON.stringify([SESSION, JID]));
  console.log("CHAT_STATE", JSON.stringify(chat));
  const referrals = await journal.listHumanReferrals(SESSION);
  console.log("REFERRALS", JSON.stringify(referrals));
  for (const m of inbound) {
    const receipt = await journal.read<Record<string, unknown>>(
      JSON.stringify([SESSION, JID, m.keyId]),
    );
    console.log("RECEIPT", m.keyId, m.timestamp?.toISOString?.(), JSON.stringify(receipt));
  }
}

main().finally(() => prisma.$disconnect());
