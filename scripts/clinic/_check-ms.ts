import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };

async function q(path: string) {
  const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H });
  return r.json();
}

async function main() {
  console.log("== MS links ==");
  console.log(JSON.stringify(await q("clinic_catalog_items?kind=eq.PROFESSIONAL_SPECIALTY&select=id,name,source_id,professional_id,specialty_id,attributes&order=name"), null, 1));
  console.log("== PROCEDURE ==");
  console.log(JSON.stringify(await q("clinic_catalog_items?kind=eq.PROCEDURE&select=id,name,source_id,specialty_id,active&order=name"), null, 1));
  console.log("== rules cols sample ==");
  console.log(JSON.stringify(await q("clinic_schedule_rules?select=*&limit=3"), null, 1));
}
main();
