import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();
const s = await prisma.session.findMany({ select: { id: true, name: true, sessionId: true, status: true, createdAt: true, updatedAt: true } });
for (const x of s) console.log(x.id, "|", x.name, "|", x.sessionId, "|", x.status, "|", x.createdAt.toISOString(), "->", x.updatedAt.toISOString());
await prisma.$disconnect();
