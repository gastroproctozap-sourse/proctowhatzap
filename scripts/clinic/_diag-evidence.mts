import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();
const { createResponseJournal, scopedId } = await import("../../src/modules/whatsapp/ai/journal.ts");
const { clinicId } = await import("../../src/lib/supabase/store.ts");
const journal = createResponseJournal();

// uso: npx tsx scripts/clinic/_diag-evidence.mts [chatJid] [sinceISO]
const SESSION = "fh8uql";
const CHAT = process.argv[2] ?? "559196324825@s.whatsapp.net";
const SINCE = process.argv[3] ?? new Date(Date.now() - 2 * 3600e3).toISOString();

const session = await prisma.session.findUnique({ where: { sessionId: SESSION }, select: { userId: true, status: true } });
const convId = scopedId("whatsapp-conversation", SESSION, CHAT);
const flowKey = `${clinicId()}:${session!.userId}:${convId}`;
console.log(`=== EVIDÊNCIA ${new Date().toISOString()} | session=${session?.status} chat=${CHAT} since=${SINCE}`);
console.log("flowKey:", flowKey);

const { getFlowStateStore } = await import("../../src/lib/clinic/flow-state-store.ts");
const fs = getFlowStateStore();
console.log("\n=== flow state ===", JSON.stringify(await fs.get(flowKey))?.slice(0, 2500));
console.log("=== hints ===", JSON.stringify(await fs.get(`${flowKey}:hints`))?.slice(0, 1200));
console.log("=== chat scope ===", JSON.stringify(await journal.read(JSON.stringify([SESSION, CHAT])))?.slice(0, 300));

const msgs = await prisma.message.findMany({
  where: { remoteJid: CHAT, timestamp: { gte: new Date(SINCE) } },
  orderBy: { timestamp: "asc" },
  select: { id: true, keyId: true, fromMe: true, content: true, timestamp: true },
});
console.log(`\n=== ${msgs.length} msgs ===`);
for (const m of msgs) {
  const keyId = (m as any).keyId ?? (m as any).id;
  const receipt = await journal.read<any>(JSON.stringify([SESSION, CHAT, keyId])).catch(() => null);
  const r = receipt ? `decision=${receipt.decision} status=${receipt.status}` : "-";
  console.log(m.timestamp.toISOString(), "|", m.fromMe ? "BOT " : "USER", "|", r, "|", (m.content || "").slice(0, 90).replace(/\n/g, " "));
  if (receipt?.response) console.log("    RESP:", receipt.response.slice(0, 500).replace(/\n/g, " ⏎ "));
}
await prisma.$disconnect();
