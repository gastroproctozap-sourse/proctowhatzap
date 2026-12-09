// FASE 2.1 — versões e chunks dos docs atualizados hoje (somente leitura)
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(p: string) { const r = await fetch(`${BASE}/rest/v1/${p}`, { headers: H }); return r.json(); }

const docs = await q("ai_documents?select=id,updated_at&order=updated_at.desc&limit=3");
for (const d of docs) {
  console.log("\n########## DOC", d.id, d.updated_at);
  const vers = await q(`ai_document_versions?document_id=eq.${d.id}&select=*&order=created_at.desc&limit=3`);
  console.log("versions:", JSON.stringify(vers).slice(0, 800));
  const chunks = await q(`ai_chunks?document_id=eq.${d.id}&select=position,content&order=position&limit=40`);
  if (Array.isArray(chunks)) {
    for (const c of chunks) console.log(`--- pos ${c.position} ---\n${String(c.content).slice(0, 400)}`);
  } else console.log("chunks:", JSON.stringify(chunks).slice(0, 300));
}
