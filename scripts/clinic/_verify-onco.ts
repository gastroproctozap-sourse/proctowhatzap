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
  const ONCO = "3b6fdbd2-15da-4a23-b2c9-1ea50855dd41";
  const rows: any[] = await q(`clinic_slots?professional_id=eq.${ONCO}&select=id,source_slot_key,service,starts_at,status,specialty_id&order=starts_at&limit=20`);
  console.log(`total amostra: ${rows.length}`);
  for (const s of rows.slice(0, 14)) console.log(`${s.starts_at} | ${s.service} | spec=${s.specialty_id} | ${s.status}`);
  const cnt: any[] = await q(`clinic_slots?professional_id=eq.${ONCO}&select=status`);
  const byStatus: Record<string, number> = {};
  for (const r of cnt) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  console.log("por status:", JSON.stringify(byStatus), "total:", cnt.length);
  const specNull = cnt.length && rows.every(r => r.specialty_id === "790220bc-cfb8-4cdd-a817-d1e8081533be");
  console.log("specialty_id=Oncologia em todos?", specNull);
}
main();
