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
  } catch (e) { return "ERR:" + String(e).slice(0, 80); }
}

// últimas 15 mensagens USER com keyId
const msgs = await prisma.message.findMany({
  where: { fromMe: false },
  orderBy: { timestamp: "desc" }, take: 15,
  select: { sessionId: true, remoteJid: true, keyId: true, content: true, timestamp: true },
});
console.log("=== receipts das últimas msgs USER ===");
for (const m of msgs.reverse()) {
  // sessionId do coordinator = session.sessionId (baileys), ex "fh8uql"
  const sess = await prisma.session.findFirst({ where: { id: m.sessionId }, select: { sessionId: true } });
  const sid = sess?.sessionId ?? m.sessionId;
  const receiptKey = JSON.stringify([sid, m.remoteJid, m.keyId]);
  const r = await read(receiptKey);
  console.log(m.timestamp.toISOString(), "|", sid, "|", m.remoteJid, "|", (m.content || "").slice(0, 50).replace(/\n/g, " "));
  console.log("   receipt:", JSON.stringify(r).slice(0, 300));
}

// chat state do jid principal
for (const jid of ["559196324825@s.whatsapp.net"]) {
  const chat = await read(JSON.stringify(["fh8uql", jid]));
  console.log("\nchat state", jid, ":", JSON.stringify(chat));
}
await prisma.$disconnect();
