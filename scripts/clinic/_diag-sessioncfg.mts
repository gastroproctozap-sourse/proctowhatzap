import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();

const s = await prisma.session.findFirst({ where: { sessionId: "fh8uql" }, select: { id: true, sessionId: true, status: true, config: true, updatedAt: true } });
console.log("session:", s?.sessionId, s?.status, s?.updatedAt);
console.log("config:", JSON.stringify(s?.config, null, 1)?.slice(0, 2000));

const bot = await prisma.botConfig.findUnique({ where: { sessionId: s!.id } }).catch(e => { console.log("botConfig err", String(e).slice(0, 150)); return null; });
console.log("\nbotConfig:", JSON.stringify(bot)?.slice(0, 1500));

// env relevantes
for (const k of ["WHATSAPP_AI_ENABLED", "WA_AKG_TEST_MODE", "WA_AKG_BROWSER_TEST_MODE", "NODE_ENV", "WHATSAPP_HUMAN_PAUSE_TTL_MS"]) {
  console.log(k, "=", process.env[k]);
}
await prisma.$disconnect();
