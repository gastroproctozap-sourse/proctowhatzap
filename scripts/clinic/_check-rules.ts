import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return r.json(); }
async function main() {
  const cat: any[] = await q("clinic_catalog_items?select=id,kind,source,source_id,name");
  const byId = new Map(cat.map(c => [c.id, c]));
  const rules: any[] = await q("clinic_schedule_rules?select=professional_id,weekday,window_start,window_end,classification,procedure_id,duration_minutes,interval_minutes,active");
  console.log("== REGRAS resolvidas ==");
  for (const r of rules) {
    const p = byId.get(r.professional_id);
    const proc = r.procedure_id ? byId.get(r.procedure_id) : null;
    console.log(`prof=${p?.source}|${p?.source_id}|${p?.name} | wd=${r.weekday} ${r.window_start.slice(0,5)}-${r.window_end.slice(0,5)} | ${r.classification}${proc ? ` proc=${proc.source_id}|${proc.name}` : ""} | dur=${r.duration_minutes} int=${r.interval_minutes} active=${r.active}`);
  }
  const cls: any[] = await q("clinic_slot_classifications?select=slot_id,classification,procedure_id,note,updated_by&limit=500");
  console.log(`== CLASSIFICATIONS (${cls.length}) ==`);
  const kindCount = new Map<string, number>();
  for (const c of cls) kindCount.set(c.classification, (kindCount.get(c.classification) ?? 0) + 1);
  console.log(JSON.stringify([...kindCount]));
  for (const c of cls.slice(0, 15)) {
    const proc = c.procedure_id ? byId.get(c.procedure_id) : null;
    console.log(`slot=${c.slot_id.slice(0, 8)} ${c.classification}${proc ? ` proc=${proc?.name}` : ""} by=${c.updated_by} note=${c.note}`);
  }
  const pats: any[] = await q("clinic_patients?select=source,identification_state&limit=500");
  const pagg = new Map<string, number>();
  for (const p of pats) { const k = `${p.source}|${p.identification_state}`; pagg.set(k, (pagg.get(k) ?? 0) + 1); }
  console.log("== patients source|state ==", JSON.stringify([...pagg]));
}
main();
