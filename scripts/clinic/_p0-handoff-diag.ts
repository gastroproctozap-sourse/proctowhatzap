import { createResponseJournal } from "../../src/modules/whatsapp/ai/journal";
import { prisma } from "../../src/lib/prisma";
const SESSION = "fh8uql", JID = "559196324825@s.whatsapp.net";
async function main() {
  const session = await prisma.session.findUnique({ where: { sessionId: SESSION }, select: { id: true } });
  const msgs = await prisma.message.findMany({
    where: { sessionId: session!.id, remoteJid: JID, fromMe: false },
    orderBy: { timestamp: "desc" }, take: 8,
    select: { keyId: true, timestamp: true, content: true, status: true },
  });
  console.log("INCOMING", JSON.stringify(msgs));
  const j = createResponseJournal();
  const chat = await j.read<{ human: boolean; humanSince?: string }>(JSON.stringify([SESSION, JID]));
  console.log("CHAT", JSON.stringify({ human: chat?.human, humanSince: chat?.humanSince }));
  const refs = await j.listHumanReferrals(SESSION);
  console.log("REFERRALS", JSON.stringify(refs));
  for (const m of msgs) {
    const r = await j.read<Record<string, unknown>>(JSON.stringify([SESSION, JID, m.keyId]));
    if (r) console.log("RECEIPT", m.keyId, m.timestamp.toISOString(), JSON.stringify({ status: r.status, decision: r.decision, hasResponse: !!r.response, outgoingId: r.outgoingId, errorCode: r.errorCode }));
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
