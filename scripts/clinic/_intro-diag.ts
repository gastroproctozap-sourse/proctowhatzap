import { createResponseJournal } from "../../src/modules/whatsapp/ai/journal";
import { readAttendanceIntro, attendanceIntroIdempotencyKey } from "../../src/modules/whatsapp/ai/attendance-intro";
import { prisma } from "../../src/lib/prisma";
const SESSION = "fh8uql", JID = "559196324825@s.whatsapp.net";
async function main() {
  const j = createResponseJournal();
  const intro = await readAttendanceIntro(j, SESSION, JID);
  console.log("INTRO", JSON.stringify(intro));
  const key = attendanceIntroIdempotencyKey(SESSION, JID);
  console.log("IDEMPOTENCY_KEY", key);
  const receipt = await j.read<Record<string, unknown>>(JSON.stringify(["manual_send", SESSION, key]));
  console.log("SEND_RECEIPT", JSON.stringify(receipt ? { status: receipt.status } : null));
  const session = await prisma.session.findUnique({ where: { sessionId: SESSION }, select: { id: true, status: true } });
  const msgs = await prisma.message.findMany({
    where: { sessionId: session!.id, remoteJid: JID, fromMe: true },
    orderBy: { timestamp: "desc" }, take: 4,
    select: { keyId: true, timestamp: true, content: true, status: true },
  });
  console.log("FROM_ME", JSON.stringify(msgs));
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
