import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
const q = async (p: string) => (await fetch(`${BASE}/rest/v1/${p}`, { headers: H })).json();
async function main() {
  // Profissionais com nome parecido com Acácio
  const profs = await q("clinic_catalog_items?kind=eq.PROFESSIONAL&select=id,name,source,source_id,active&order=name");
  console.log("== PROFISSIONAIS ==");
  for (const p of profs) console.log(p.source, p.source_id, p.name, p.id);
  // Slots em 03/12 ~11:00 (UTC-3 => 14:00Z)
  const slots = await q("clinic_slots?starts_at=gte.2026-12-03T13:00:00Z&starts_at=lte.2026-12-03T15:00:00Z&select=id,source,source_slot_key,service,starts_at,status,professional_id,specialty_id&order=starts_at");
  console.log("== SLOTS 03/12 10-12h ==");
  for (const s of slots) console.log(s.source, s.starts_at, s.status, s.service, "prof:", s.professional_id, "key:", s.source_slot_key);
  // procedures
  const procs = await q("clinic_catalog_items?kind=eq.PROCEDURE&select=id,name,source,active");
  console.log("== PROCEDURES ==", JSON.stringify(procs));
}
main();
