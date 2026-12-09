// FASE 2.1 — últimas mensagens + sessões (somente leitura)
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();

const msgs = await prisma.message.findMany({
  orderBy: { timestamp: "desc" },
  take: 250,
  select: { sessionId: true, remoteJid: true, fromMe: true, content: true, timestamp: true },
});
const cutoff = new Date("2026-12-01T18:00:00Z");
for (const m of msgs.reverse().filter(m => m.timestamp >= cutoff)) {
  console.log(m.timestamp.toISOString(), "|", m.sessionId, "|", m.remoteJid, "|", m.fromMe ? "BOT" : "USER", "|", (m.content || "").slice(0, 220).replace(/\n/g, " ⏎ "));
}
await prisma.$disconnect();
