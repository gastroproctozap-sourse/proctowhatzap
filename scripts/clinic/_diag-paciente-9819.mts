import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();

// 1) sessões
const sessions = await prisma.session.findMany({ orderBy: { updatedAt: "desc" }, take: 8, select: { id: true, sessionId: true, status: true, updatedAt: true, name: true } });
console.log("=== sessions ===");
for (const s of sessions) console.log(s.sessionId, "|", s.status, "|", s.name, "|", s.updatedAt.toISOString());

// 2) qualquer rastro do número 981989492
const hits = await prisma.message.findMany({
  where: { OR: [{ remoteJid: { contains: "981989492" } }, { senderJid: { contains: "981989492" } }, { pushName: { contains: "981989492" } }, { content: { contains: "981989492" } }] },
  orderBy: { timestamp: "desc" }, take: 20,
  select: { sessionId: true, remoteJid: true, senderJid: true, pushName: true, fromMe: true, content: true, timestamp: true },
});
console.log("\n=== hits 981989492 (" + hits.length + ") ===");
for (const m of hits.reverse()) console.log(m.timestamp.toISOString(), "|", m.remoteJid, "|", m.senderJid, "|", m.pushName, "|", m.fromMe ? "BOT" : "USER", "|", (m.content || "").slice(0, 120).replace(/\n/g, " "));

// 3) mensagens das últimas 48h agrupadas por remoteJid
const since = new Date(Date.now() - 48 * 3600 * 1000);
const recent = await prisma.message.findMany({
  where: { timestamp: { gte: since } },
  orderBy: { timestamp: "asc" },
  select: { sessionId: true, remoteJid: true, senderJid: true, pushName: true, fromMe: true, content: true, timestamp: true },
});
const byJid = new Map<string, { n: number; bot: number; user: number; last: Date; first: Date; push?: string | null }>();
for (const m of recent) {
  const k = `${m.sessionId}|${m.remoteJid}`;
  const e = byJid.get(k) ?? { n: 0, bot: 0, user: 0, last: m.timestamp, first: m.timestamp, push: m.pushName };
  e.n++; e.bot += m.fromMe ? 1 : 0; e.user += m.fromMe ? 0 : 1;
  if (m.timestamp > e.last) e.last = m.timestamp;
  if (m.timestamp < e.first) e.first = m.timestamp;
  e.push = e.push ?? m.pushName;
  byJid.set(k, e);
}
console.log("\n=== conversas 48h ===");
for (const [k, e] of [...byJid.entries()].sort((a, b) => b[1].last.getTime() - a[1].last.getTime()))
  console.log(k, "| msgs:", e.n, "user:", e.user, "bot:", e.bot, "|", e.first.toISOString(), "→", e.last.toISOString(), "|", e.push ?? "");

// 4) estado de atendimento das conversas
const att = await prisma.conversationAttendance.findMany({ orderBy: { updatedAt: "desc" }, take: 15, select: { sessionId: true, remoteJid: true, state: true, assignedUserId: true, updatedAt: true } });
console.log("\n=== conversationAttendance ===");
for (const a of att) console.log(a.sessionId, "|", a.remoteJid, "|", a.state, "|", a.assignedUserId, "|", a.updatedAt.toISOString());

await prisma.$disconnect();
