import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };

async function get(path: string) {
  const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H });
  return r.json();
}

async function main() {
  // Profissionais do catálogo com source_id MED:*
  const profs = await get(`clinic_catalog_items?kind=eq.PROFESSIONAL&select=id,name,source_id,active&source_id=like.MED:*&order=name&limit=50`);
  console.log(`=== PROFESSIONAL MED:* (${profs.length}) ===`);
  for (const p of profs) console.log(`${p.id} | ${p.source_id} | ${p.name} | active=${p.active}`);

  // Regras de agenda ativas — quais profissionais?
  const rules = await get(`clinic_schedule_rules?active=eq.true&select=id,professional_id,weekday,window_start,window_end,classification,duration_minutes,procedure_id&order=professional_id`);
  console.log(`\n=== RULES ativas (${rules.length}) ===`);
  const byProf = new Map<string, number>();
  for (const r of rules) byProf.set(r.professional_id, (byProf.get(r.professional_id) ?? 0) + 1);
  for (const [pid, n] of byProf) {
    const p = profs.find(x => x.id === pid);
    console.log(`${pid} (${p?.name ?? "?"} ${p?.source_id ?? ""}) → ${n} regras`);
  }

  // Vínculos profissional×especialidade
  const links = await get(`clinic_catalog_items?kind=eq.PROFESSIONAL_SPECIALTY&select=id,name,professional_id,specialty_id,attributes&limit=100`);
  console.log(`\n=== PROFESSIONAL_SPECIALTY (${links.length}) ===`);
  for (const l of links.slice(0, 30)) console.log(`${l.name} | prof=${l.professional_id} spec=${l.specialty_id} padrao=${l.attributes?.padrao ?? "-"}`);

  // Especialidades ativas
  const specs = await get(`clinic_catalog_items?kind=eq.SPECIALTY&select=id,name,active&active=eq.true&limit=50`);
  console.log(`\n=== SPECIALTY ativas (${specs.length}) ===`);
  for (const s of specs) console.log(`${s.id} | ${s.name}`);

  // Slots XCLINIC futuros: quantos com professional_id?
  const slots = await get(`clinic_slots?source=eq.XCLINIC&status=eq.AVAILABLE&starts_at=gte.${new Date().toISOString()}&select=id,professional_id,starts_at&order=starts_at&limit=3000`);
  const withProf = slots.filter(s => s.professional_id);
  console.log(`\n=== Slots XCLINIC futuros AVAILABLE: ${slots.length} total, ${withProf.length} com professional_id ===`);
  const byP = new Map<string, number>();
  for (const s of withProf) byP.set(s.professional_id, (byP.get(s.professional_id) ?? 0) + 1);
  for (const [pid, n] of byP) {
    const p = profs.find(x => x.id === pid);
    console.log(`${pid} (${p?.name ?? p?.source_id ?? "?"}) → ${n} slots`);
  }
}
main().catch(e => { console.error(e); process.exit(1); });
