import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();
const fs = await import("node:fs");

const sessions = await prisma.session.findMany({
  select: { sessionId: true, status: true, userId: true, updatedAt: true },
});
console.log("=== sessions ===");
for (const s of sessions) console.log(JSON.stringify(s));

try {
  const files = fs.readdirSync("data/whatsapp-ai");
  console.log("=== journal entries:", files.length);
} catch (e) {
  console.log("journal dir:", (e as Error).message);
}
await prisma.$disconnect();
