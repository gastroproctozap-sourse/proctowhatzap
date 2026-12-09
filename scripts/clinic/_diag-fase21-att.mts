import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();

for (const model of ["conversationAttendance", "conversationEvent", "contact", "session"]) {
  try {
    const rows = await (prisma as any)[model].findMany({ orderBy: { updatedAt: "desc" }, take: 5 });
    console.log(`\n=== ${model} ===`);
    for (const r of rows) console.log(JSON.stringify(r).slice(0, 300));
  } catch (e) { console.log(`\n=== ${model} === erro:`, String(e).slice(0, 200)); }
}
await prisma.$disconnect();
