import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();

// mensagens por dia
const rows = await prisma.$queryRawUnsafe(
  `SELECT DATE(timestamp) d, COUNT(*) c, SUM(fromMe) bot FROM Message GROUP BY DATE(timestamp) ORDER BY d DESC LIMIT 15`
);
console.log("=== msgs por dia ===");
for (const r of rows as any[]) console.log(r.d, "total:", r.c, "bot:", r.bot);

// sessões
const sessions = await prisma.session.findMany({ orderBy: { updatedAt: "desc" }, take: 8, select: { id: true, status: true, updatedAt: true, phoneNumber: true } }).catch(e => { console.log("session err", String(e).slice(0,150)); return []; });
console.log("\n=== sessions ===");
for (const s of sessions as any[]) console.log(s.id, s.status, s.phoneNumber, s.updatedAt);

// distinct remoteJid recentes
const jids = await prisma.message.groupBy({ by: ["remoteJid"], _max: { timestamp: true }, _count: true, orderBy: { _max: { timestamp: "desc" } }, take: 10 });
console.log("\n=== remoteJids ===");
for (const j of jids) console.log(j.remoteJid, j._count, j._max.timestamp);
await prisma.$disconnect();
