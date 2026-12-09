import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return r.json(); }
async function main() {
  // 1. Acácio + vínculos
  const acacio = await q("clinic_catalog_items?select=id,name,source_id,active&kind=eq.PROFESSIONAL&name=ilike.*ACACIO*");
  console.log("== ACACIO ==", JSON.stringify(acacio));
  const acId = acacio[0]?.id;
  const links = await q(`clinic_catalog_items?select=name,specialty_id,professional_id,attributes&kind=eq.PROFESSIONAL_SPECIALTY&professional_id=eq.${acId}`);
  console.log("== LINKS ACACIO ==", JSON.stringify(links, null, 1));
  // 2. Especialidades
  const specs = await q("clinic_catalog_items?select=id,name,source_id,active&kind=eq.SPECIALTY&active=eq.true&order=name");
  console.log("== SPECIALTIES ==", JSON.stringify(specs, null, 1));
  // 3. Regras ativas
  const rules = await q("clinic_schedule_rules?select=id,professional_id,weekday,start_time,end_time,kind,procedure_id,active&active=eq.true&order=professional_id,weekday");
  console.log("== RULES ==", JSON.stringify(rules, null, 1));
  // 4. specialty_id presente nos slots XCLINIC futuros
  const slots = await q("clinic_slots?select=specialty_id,professional_id&source=eq.XCLINIC&status=eq.AVAILABLE&starts_at=gte." + new Date().toISOString() + "&limit=2000");
  const bySpec: Record<string, number> = {};
  for (const s of slots) { const k = `${s.professional_id}|${s.specialty_id}`; bySpec[k] = (bySpec[k] ?? 0) + 1; }
  console.log("== SLOTS spec|prof counts ==", JSON.stringify(bySpec, null, 1));
}
main();
