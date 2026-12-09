// FASE 1 complementar — SOMENTE LEITURA. Nenhuma escrita.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return r.json(); }
async function main() {
  console.log("== CONTAGEM POR KIND/SOURCE/ACTIVE ==");
  const all = await q("clinic_catalog_items?select=kind,source,active&limit=5000");
  const counts: Record<string, number> = {};
  for (const r of all) {
    const k = `${r.kind}|${r.source}|active=${r.active}`;
    counts[k] = (counts[k] ?? 0) + 1;
  }
  console.log(JSON.stringify(counts, null, 1));

  console.log("\n== TODOS OS PROCEDURE ==");
  console.log(JSON.stringify(await q("clinic_catalog_items?kind=eq.PROCEDURE&select=id,code,name,source,source_id,specialty_id,convenio_id,attributes,active"), null, 1));

  console.log("\n== TODOS OS PROFESSIONAL ==");
  console.log(JSON.stringify(await q("clinic_catalog_items?kind=eq.PROFESSIONAL&select=id,code,name,source,source_id,specialty_id,attributes,active&order=name"), null, 1));

  console.log("\n== PROCEDURE com convenio_id ou attributes.modalidade ==");
  console.log(JSON.stringify(await q("clinic_catalog_items?kind=eq.PROCEDURE&or=(convenio_id.not.is.null,attributes->>modalidade.not.is.null)&select=id,name,attributes,convenio_id"), null, 1));

  console.log("\n== SPECIALTY (resumo) ==");
  const specs = await q("clinic_catalog_items?kind=eq.SPECIALTY&select=id,name,source,active&order=name");
  for (const s of specs) console.log(`${s.id.slice(0, 8)} ${s.name} [${s.source}] active=${s.active}`);
}
main();
