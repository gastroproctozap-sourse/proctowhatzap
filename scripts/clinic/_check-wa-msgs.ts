import { PrismaClient } from "@prisma/client";
const p = new PrismaClient();
async function main() {
  const total = await p.message.count({ where: { sessionId: "fh8uql" } });
  console.log("total fh8uql:", total);
  const any = await p.message.findMany({ orderBy: { timestamp: "desc" }, take: 10, select: { timestamp: true, sessionId: true, fromMe: true, status: true, remoteJid: true, content: true } });
  for (const m of any) console.log(m.timestamp, m.sessionId, m.fromMe ? "OUT" : "IN ", m.status, m.remoteJid, (m.content ?? "").toString().replace(/\n/g, " ").slice(0, 80));
  const s = await p.session.findUnique({ where: { sessionId: "fh8uql" }, select: { sessionId: true, status: true, phoneNumber: true, updatedAt: true } });
  console.log("session:", JSON.stringify(s));
}
main().finally(() => p.$disconnect());
