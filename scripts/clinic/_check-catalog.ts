import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return r.json(); }
async function main() {
  console.log("== catalog por kind/source ==");
  console.log(JSON.stringify(await q("clinic_catalog_items?select=kind,source,source_id,name,active&order=kind,source"), null, 0));
  console.log("== schedule_rules ==");
  console.log(JSON.stringify(await q("clinic_schedule_rules?select=id,professional_id,weekday,window_start,window_end,classification,procedure_id,duration_minutes,interval_minutes,active&order=created_at"), null, 1));
  console.log("== slots por source/status ==");
  console.log(JSON.stringify(await q("clinic_slots?select=source,status&limit=2000"), null, 0));
}
main();
