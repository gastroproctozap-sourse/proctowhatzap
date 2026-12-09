import { prisma } from "../../src/lib/prisma";
const SESSION_DB = "cmwkyji1g000j13afgp8lpzx8", JID = "559196324825@s.whatsapp.net";
async function main() {
  const ts = new Date("2026-11-26T16:08:32.000Z");
  const result = await prisma.message.findFirst({
    where: { sessionId: SESSION_DB, remoteJid: JID, fromMe: true, timestamp: { gte: ts } },
    select: { id: true, keyId: true, timestamp: true, content: true },
  });
  console.log("HAS_OPERATOR_FOR_16:08", JSON.stringify(result));
  const incoming = await prisma.message.findFirst({
    where: { sessionId: SESSION_DB, keyId: "3EB06DEE9E9077B11C2D24" },
    select: { timestamp: true, remoteJid: true, fromMe: true },
  });
  console.log("INCOMING_ROW", JSON.stringify(incoming));
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
