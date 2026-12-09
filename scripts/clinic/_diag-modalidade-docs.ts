import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return r.json(); }
async function main() {
  const docs = await q("ai_document_versions?document_id=eq.65adbb44-4897-4479-94c6-c4c78fee3b4f&select=version,title,content");
  console.log("== CONVENIO doc full =="); console.log(JSON.stringify(docs, null, 1));
  console.log("\n== clinic_ids em ai_documents ==");
  console.log(JSON.stringify(await q("ai_documents?select=clinic_id&limit=500")));
  console.log("\n== chunks do doc VALOR DE EXAMES (amostra) ==");
  const chunks = await q("ai_chunks?document_id=eq.27a3899c-37ab-42ff-b5c6-f3414f474250&select=position,content&order=position&limit=10");
  for (const c of chunks) console.log(`--- pos ${c.position} ---\n${String(c.content).slice(0, 500)}`);
}
main();
