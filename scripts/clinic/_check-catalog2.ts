import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return r.json(); }
async function main() {
  const cat: any[] = await q("clinic_catalog_items?select=kind,source,source_id,name,attributes");
  const agg = new Map<string, number>();
  for (const c of cat) {
    const k = `${c.kind}|${c.source}`;
    agg.set(k, (agg.get(k) ?? 0) + 1);
  }
  console.log("== catalog kind|source counts ==");
  for (const [k, v] of [...agg].sort()) console.log(`${k} = ${v}`);
  console.log("== PROFESSIONAL items ==");
  for (const c of cat.filter(c => c.kind === "PROFESSIONAL")) console.log(`${c.source}|${c.source_id}|${c.name}|attrs=${JSON.stringify(c.attributes)}`);
  console.log("== SPECIALTY items ==");
  for (const c of cat.filter(c => c.kind === "SPECIALTY")) console.log(`${c.source}|${c.source_id}|${c.name}`);
  console.log("== PROCEDURE items ==");
  for (const c of cat.filter(c => c.kind === "PROCEDURE")) console.log(`${c.source}|${c.source_id}|${c.name}`);
  const rules: any[] = await q("clinic_schedule_rules?select=professional_id,weekday,window_start,window_end,classification,procedure_id,duration_minutes,interval_minutes,active");
  console.log(`== schedule_rules (${rules.length}) ==`);
  for (const r of rules) console.log(JSON.stringify(r));
  const slots: any[] = await q("clinic_slots?select=source,status&limit=5000");
  const sagg = new Map<string, number>();
  for (const s of slots) { const k = `${s.source}|${s.status}`; sagg.set(k, (sagg.get(k) ?? 0) + 1); }
  console.log("== slots source|status ==");
  for (const [k, v] of [...sagg].sort()) console.log(`${k} = ${v}`);
}
main();
