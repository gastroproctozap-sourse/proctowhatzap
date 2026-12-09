import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();
const rows = await prisma.conversationEvent.findMany({ orderBy: { occurredAt: "desc" }, take: 20 });
for (const r of rows) {
  const o: any = { ...r };
  for (const k of Object.keys(o)) if (typeof o[k] === "bigint") o[k] = Number(o[k]);
  console.log(o.occurredAt, "|", o.type, "|", o.state, "|", o.actorType, "|", o.actorId, "|", (o.idempotencyKey || "").slice(0, 60));
}
await prisma.$disconnect();
