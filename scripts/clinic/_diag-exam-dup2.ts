import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
const q = async (p: string) => (await fetch(`${BASE}/rest/v1/${p}`, { headers: H })).json();
async function main() {
  // classificações em slots XCLINIC
  const cls = await q("clinic_slot_classifications?select=id,slot_id,classification,procedure_id,note&limit=50");
  const slotIds = [...new Set(cls.map((c: { slot_id: string }) => c.slot_id))];
  const slots = slotIds.length
    ? await q(`clinic_slots?id=in.(${slotIds.join(",")})&select=id,source,professional_id,starts_at,service`)
    : [];
  const byId = new Map(slots.map((s: { id: string }) => [s.id, s]));
  console.log("== CLASSIFICAÇÕES ==");
  for (const c of cls) {
    const s = byId.get(c.slot_id) as { source?: string; starts_at?: string; service?: string; professional_id?: string } | undefined;
    console.log(c.classification, "proc:", c.procedure_id, "| slot:", s?.source, s?.starts_at, "prof:", s?.professional_id?.slice(0, 8), "svc:", s?.service);
  }
  // regras EXAME ativas
  const rules = await q("clinic_schedule_rules?select=id,professional_id,weekday,classification,procedure_id,active,duration_minutes,interval_minutes&active=eq.true");
  console.log("== REGRAS ATIVAS ==");
  for (const r of rules) console.log(r.weekday, r.classification, "proc:", r.procedure_id?.slice(0, 8), "prof:", r.professional_id.slice(0, 8), "dur:", r.duration_minutes, "int:", r.interval_minutes);
}
main();
