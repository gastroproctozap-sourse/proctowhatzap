// FASE 2.1 — INVESTIGAÇÃO SOMENTE LEITURA dos 3 testes reais
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return r.json(); }

async function main() {
  console.log("===== 1. Mensagens recentes (Prisma/WhatsApp) =====");
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  const msgs = await prisma.message.findMany({
    orderBy: { timestamp: "desc" },
    take: 120,
    select: { sessionId: true, remoteJid: true, fromMe: true, content: true, timestamp: true, type: true },
  });
  for (const m of msgs.reverse()) {
    console.log(m.timestamp.toISOString(), "|", m.sessionId, "|", m.remoteJid, "|", m.fromMe ? "BOT" : "USER", "|", (m.content || `[${m.type}]`).slice(0, 110).replace(/\n/g, " "));
  }
  await prisma.$disconnect();

  console.log("\n===== 2. Solicitações de consulta/exame recentes =====");
  console.log(JSON.stringify(await q("clinic_appointment_requests?select=id,patient_id,slot_id,modality,consultation_type,professional_id,specialty_id,status,created_at&order=created_at.desc&limit=10"), null, 1));

  console.log("\n===== 3. Catálogo: médicos + procedimentos =====");
  console.log(JSON.stringify(await q("clinic_catalog_items?kind=in.(PROFESSIONAL,PROCEDURE)&select=id,kind,name,source,source_id,attributes,active&order=kind,name"), null, 1));
}
main();
