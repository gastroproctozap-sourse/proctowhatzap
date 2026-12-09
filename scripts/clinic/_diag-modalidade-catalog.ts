// FASE 1 diagnóstico — SOMENTE LEITURA
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return r.json(); }
async function main() {
  console.log("== PROCEDURE catalog ==");
  const procs = await q("clinic_catalog_items?kind=eq.PROCEDURE&select=id,code,name,source,source_id,attributes,active,convenio_id&order=name");
  for (const p of procs) console.log(JSON.stringify(p));

  console.log("\n== CONVENIO / CONVENIO_PLAN ==");
  console.log(JSON.stringify(await q("clinic_catalog_items?kind=in.(CONVENIO,CONVENIO_PLAN)&select=id,kind,code,name,source,source_id,attributes,active"), null, 1));

  console.log("\n== ai_documents ==");
  const docs = await q("ai_documents?select=id,clinic_id,active,current_version&order=clinic_id");
  console.log(JSON.stringify(docs, null, 1));

  console.log("\n== ai_document_versions (títulos + amostra de conteúdo com R$/exame) ==");
  const vers = await q("ai_document_versions?select=document_id,version,title,source,content&order=document_id,version");
  for (const v of vers) {
    const lines = String(v.content).split("\n").filter((l: string) => /R\$|colonoscopia|endoscopia|ligadura|manometria|ultrass|valor|pre[cç]o|conv[eê]nio/i.test(l));
    console.log(`\n--- doc ${v.document_id.slice(0,8)} v${v.version} "${v.title}" (${v.source}) clinic? ---`);
    for (const l of lines.slice(0, 40)) console.log("   ", l.slice(0, 160));
  }
}
main();
