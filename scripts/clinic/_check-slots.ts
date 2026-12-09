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
  console.log("== slots WA_AKG ==");
  console.log(JSON.stringify(await q("clinic_slots?source=eq.WA_AKG&select=id,source_slot_key,service,starts_at,ends_at,status,professional_id,specialty_id&order=starts_at&limit=30"), null, 1));
  console.log("== catalog MED items (specialty_id?) ==");
  console.log(JSON.stringify(await q("clinic_catalog_items?kind=eq.PROFESSIONAL&select=id,name,source_id,specialty_id,professional_id"), null, 1));
}
main();
