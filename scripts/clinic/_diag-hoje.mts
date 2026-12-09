import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();

// mensagens WhatsApp de hoje
const msgs = await prisma.message.findMany({
  where: { timestamp: { gte: new Date("2026-12-04T00:00:00Z") } },
  orderBy: { timestamp: "asc" },
  select: { remoteJid: true, senderJid: true, pushName: true, fromMe: true, content: true, timestamp: true },
});
console.log("=== msgs WhatsApp 12-04 (" + msgs.length + ") ===");
for (const m of msgs) console.log(m.timestamp.toISOString(), "|", m.remoteJid, "|", m.pushName, "|", m.fromMe ? "BOT" : "USER", "|", (m.content || "").slice(0, 300).replace(/\n/g, " ⏎ "));
await prisma.$disconnect();
