import { createRequire } from "node:module";
import { createHash, createDecipheriv } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();

const secret = process.env.AUTH_SECRET || "";
const root = path.join(process.cwd(), "data/whatsapp-ai");
const fileFor = (key: string) => path.join(root, createHash("sha256").update(key).digest("hex") + ".json");
async function read(key: string) {
  try {
    const raw = await fs.readFile(fileFor(key), "utf8");
    const envelope = JSON.parse(raw);
    const cipher = createDecipheriv("aes-256-gcm", createHash("sha256").update(secret).digest(), Buffer.from(envelope.iv, "base64"));
    cipher.setAAD(Buffer.from(key));
    cipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    return JSON.parse(Buffer.concat([cipher.update(Buffer.from(envelope.data, "base64")), cipher.final()]).toString("utf8"));
  } catch (e) { return "ERR:" + String(e).slice(0, 60); }
}

const msgs = await prisma.message.findMany({
  where: { timestamp: { gte: new Date("2026-12-04T00:00:00Z") } },
  orderBy: { timestamp: "asc" },
  select: { remoteJid: true, keyId: true, fromMe: true, content: true, timestamp: true },
});
for (const m of msgs) {
  const tag = m.fromMe ? "BOT " : "USER";
  console.log(`\n### ${m.timestamp.toISOString()} ${tag} ${(m.content || "").slice(0, 60).replace(/\n/g, " ")}`);
  if (m.fromMe) continue;
  const r = await read(JSON.stringify(["fh8uql", m.remoteJid, m.keyId]));
  console.log("   receipt:", JSON.stringify(r)?.slice(0, 400));
}

// estado de fluxo atual da conversa whatsapp
const flowKey = "clinic-flow-state:whatzap-demo:cmw97hhtv0000v0kt3t3on4sr:8769c757-b08a-4ae8-8908-9cdb050f665b";
console.log("\n=== flow state ===", JSON.stringify(await read(flowKey))?.slice(0, 800));
await prisma.$disconnect();
