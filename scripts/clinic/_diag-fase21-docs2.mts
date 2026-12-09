// FASE 2.1 — documentos de IA (somente leitura, REST direto)
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); const t = await r.text(); try { return JSON.parse(t); } catch { return t.slice(0, 300); } }

const docs = await q("ai_documents?select=id,clinic_id,title,kind,status,updated_at&order=updated_at.desc&limit=80");
console.log("===== ai_documents =====");
if (Array.isArray(docs)) for (const d of docs) console.log(d.updated_at, "|", d.clinic_id, "|", d.kind, "|", d.status, "|", (d.title || "").slice(0, 80), "|", d.id);
else console.log(JSON.stringify(docs).slice(0, 500));
