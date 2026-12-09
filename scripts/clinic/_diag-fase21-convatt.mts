import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();
const rows = await prisma.conversationAttendance.findMany({ orderBy: { updatedAt: "desc" }, take: 10 });
for (const r of rows) {
  const o: any = { ...r };
  for (const k of Object.keys(o)) if (typeof o[k] === "bigint") o[k] = Number(o[k]);
  console.log(JSON.stringify(o).slice(0, 400));
}
console.log("total-ish:", rows.length);
await prisma.$disconnect();
