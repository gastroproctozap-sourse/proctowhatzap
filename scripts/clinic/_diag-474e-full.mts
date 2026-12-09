import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();
const { createResponseJournal, scopedId } = await import("../../src/modules/whatsapp/ai/journal.ts");
const { store, scope: sc, clinicId } = await import("../../src/lib/supabase/store.ts");
const journal = createResponseJournal();

const SESSION = "fh8uql";
const CHAT = "559196324825@s.whatsapp.net";

const session = await prisma.session.findUnique({ where: { sessionId: SESSION }, select: { id: true, userId: true, status: true, config: true } });
console.log("=== session ===", JSON.stringify({ id: session?.id, userId: session?.userId, status: session?.status }));

const convId = scopedId("whatsapp-conversation", SESSION, CHAT);
const cid = clinicId();
console.log("clinicId:", cid, "| convId:", convId);

const flowKey = `${cid}:${session!.userId}:${convId}`;
for (const k of [`clinic-flow-state:${flowKey}`, `clinic-flow-state:${flowKey}:hints`]) {
  const v = await journal.read(k).catch(e => `ERR ${e}`);
  console.log(`\n=== ${k} ===\n`, JSON.stringify(v)?.slice(0, 3000));
}
console.log("\n=== chat scope ===", JSON.stringify(await journal.read(JSON.stringify([SESSION, CHAT]))));

// todas as mensagens do chat desde 12-02 + receipts
const msgs = await prisma.message.findMany({
  where: { remoteJid: CHAT, timestamp: { gte: new Date("2026-12-02T00:00:00Z") } },
  orderBy: { timestamp: "asc" },
  select: { id: true, keyId: true, fromMe: true, content: true, timestamp: true },
});
console.log(`\n=== ${msgs.length} msgs desde 12-02 ===`);
for (const m of msgs) {
  const keyId = (m as any).keyId ?? (m as any).id;
  const receipt = await journal.read<any>(JSON.stringify([SESSION, CHAT, keyId])).catch(() => null);
  const r = receipt ? `decision=${receipt.decision} status=${receipt.status}` : "-";
  console.log(m.timestamp.toISOString(), "|", m.fromMe ? "BOT " : "USER", "|", r, "|", (m.content || "").slice(0, 80).replace(/\n/g, " "));
  if (receipt?.response) console.log("    RESP:", receipt.response.slice(0, 400).replace(/\n/g, " ⏎ "));
}
await prisma.$disconnect();
