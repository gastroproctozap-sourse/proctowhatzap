import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();
const { scopedId } = await import("../../src/modules/whatsapp/ai/journal.ts");
const { clinicId } = await import("../../src/lib/supabase/store.ts");

const SESSION = "fh8uql";
const CHAT = process.argv[2] ?? "559196324825@s.whatsapp.net";
const convId = scopedId("whatsapp-conversation", SESSION, CHAT);
const cid = clinicId();
const session = await prisma.session.findUnique({ where: { sessionId: SESSION }, select: { userId: true } });
const flowKey = `${cid}:${session!.userId}:${convId}`;

console.log("flowKey:", flowKey);
try {
  const { getFlowStateStore } = await import("../../src/lib/clinic/flow-state-store.ts");
  const store = getFlowStateStore();
  const st = await store.get(flowKey);
  console.log("=== flow state ===", JSON.stringify(st, null, 1)?.slice(0, 3000));
  const hints = await store.get(`${flowKey}:hints`);
  console.log("=== hints ===", JSON.stringify(hints)?.slice(0, 1500));
} catch (e) {
  console.log("flow state err:", (e as Error).message);
}
await prisma.$disconnect();
