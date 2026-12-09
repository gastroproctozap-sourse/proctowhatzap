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
  console.log("== MED:4 e ESPEC Oncologia ==");
  console.log(JSON.stringify(await q("clinic_catalog_items?kind=in.(PROFESSIONAL,SPECIALTY)&or=(source_id.eq.MED:4,source_id.like.ESPEC*)&select=id,kind,name,source_id,active,professional_id,specialty_id&order=name"), null, 1));
  console.log("== regras existentes ==");
  console.log(JSON.stringify(await q("clinic_schedule_rules?select=id,professional_id,specialty_id,classification,weekday,start_time,end_time,slot_duration_minutes,break_minutes,active,created_at&order=created_at.desc&limit=20"), null, 1));
}
main();
