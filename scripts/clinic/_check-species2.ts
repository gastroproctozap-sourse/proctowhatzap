import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return r.json(); }
async function main() {
  // especialidades demo
  const specs = await q("clinic_catalog_items?select=id&kind=eq.SPECIALTY&source=eq.XCLINIC_DEMO");
  const ids = specs.map((s: { id: string }) => s.id).join(",");
  console.log("demo specialties:", specs.length);
  // slots por source/status que referenciam essas especialidades
  const slots = await q(`clinic_slots?select=source,status&specialty_id=in.(${ids})&limit=5000`);
  const agg: Record<string, number> = {};
  for (const s of slots as Array<{ source: string; status: string }>) {
    const k = `${s.source}|${s.status}`;
    agg[k] = (agg[k] ?? 0) + 1;
  }
  console.log("slots -> demo specialty:", JSON.stringify(agg));
  // links demo ainda ativos
  const links = await q("clinic_catalog_items?select=id,name,source,active&kind=eq.PROFESSIONAL_SPECIALTY&source=eq.XCLINIC_DEMO");
  console.log("demo links:", JSON.stringify(links));
  // requests/appointments apontando para essas especialidades? (schedule_rules procedure/specialty)
  console.log("rules referencing demo specialties:", JSON.stringify(await q(`clinic_schedule_rules?select=id,active&procedure_id=in.(${ids})&limit=100`).catch(() => [])));
}
main();
