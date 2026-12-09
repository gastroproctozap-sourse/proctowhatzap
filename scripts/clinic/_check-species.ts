import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return r.json(); }
async function main() {
  console.log("== SPECIALTY por source/active ==");
  console.log(JSON.stringify(await q("clinic_catalog_items?select=id,name,source,source_id,active&kind=eq.SPECIALTY&order=source,name"), null, 1));
  console.log("== PROFESSIONAL_SPECIALTY ligando a especialidades demo ==");
  const links = await q("clinic_catalog_items?select=id,name,source,source_id,active,specialty_id,professional_id&kind=eq.PROFESSIONAL_SPECIALTY&limit=200");
  console.log(JSON.stringify(links, null, 1));
  console.log("== slots referenciando especialidades ==");
  console.log(JSON.stringify(await q("clinic_slots?select=specialty_id&specialty_id=not.is.null&limit=500"), null, 0));
}
main();
