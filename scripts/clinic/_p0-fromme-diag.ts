import { prisma } from "../../src/lib/prisma";
const SESSION = "fh8uql", JID = "559196324825@s.whatsapp.net";
async function main() {
  const session = await prisma.session.findUnique({ where: { sessionId: SESSION }, select: { id: true } });
  const msgs = await prisma.message.findMany({
    where: { sessionId: session!.id, remoteJid: JID, fromMe: true },
    orderBy: { timestamp: "desc" }, take: 6,
    select: { keyId: true, timestamp: true, content: true, status: true },
  });
  console.log("FROM_ME", JSON.stringify(msgs, null, 1));
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
