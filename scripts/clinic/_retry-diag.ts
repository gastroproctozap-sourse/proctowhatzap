import { createHash } from "node:crypto";
import { createResponseJournal } from "../../src/modules/whatsapp/ai/journal";
import { readAttendanceIntro } from "../../src/modules/whatsapp/ai/attendance-intro";
import { prisma } from "../../src/lib/prisma";
const SESSION = "fh8uql", JID = "559196324825@s.whatsapp.net";
const DOMAIN = "WA-AKG:attendance-jid:v1" + String.fromCharCode(0);
function jidHash(remoteJid: string) {
  return createHash("sha256")
    .update(Buffer.from(DOMAIN, "utf8"))
    .update(Buffer.from(remoteJid, "utf8"))
    .digest();
}
async function main() {
  const session = await prisma.session.findUnique({ where: { sessionId: SESSION }, select: { id: true, userId: true } });
  const hash = jidHash(JID);
  const attendance = await prisma.conversationAttendance.findUnique({
    where: { sessionId_jidHash: { sessionId: session!.id, jidHash: hash } },
  });
  console.log("ATTENDANCE", attendance ? JSON.stringify({
    state: attendance.state, assignedUserId: attendance.assignedUserId,
    version: attendance.version.toString(), updatedAt: attendance.updatedAt,
  }) : "NONE");
  if (attendance) {
    const events = await prisma.conversationEvent.findMany({
      where: { attendanceId: attendance.id },
      orderBy: { occurredAt: "asc" },
      select: { type: true, actorType: true, actorId: true, previousState: true, state: true, previousAssigneeId: true, assigneeId: true, version: true, idempotencyKey: true, occurredAt: true },
    });
    console.log("EVENTS", JSON.stringify(events, null, 1));
  }
  const j = createResponseJournal();
  const intro = await readAttendanceIntro(j, SESSION, JID);
  console.log("INTRO", JSON.stringify(intro));
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
