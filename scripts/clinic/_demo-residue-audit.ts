import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: { ...H, Prefer: "count=exact" } });
  const cr = r.headers.get("content-range"); return { rows: await r.json(), count: cr?.split("/")[1] }; }
async function main() {
  const tables: Array<[string, string]> = [
    ["clinic_catalog_items", "kind,source,active"],
    ["clinic_slots", "source,status"],
    ["clinic_appointments", "source,status"],
    ["clinic_appointment_requests", "source,status"],
    ["clinic_patients", "source"],
    ["clinic_schedule_rules", "professional_id"],
  ];
  // catalog por kind+source
  const cat = await q("clinic_catalog_items?select=kind,source,active&limit=5000");
  const agg: Record<string, number> = {};
  for (const r of cat.rows as Array<{ kind: string; source: string; active: boolean }>) {
    const k = `${r.kind}|${r.source}|active=${r.active}`; agg[k] = (agg[k] ?? 0) + 1;
  }
  console.log("== catalog =="); Object.entries(agg).sort().forEach(([k, v]) => console.log(` ${k}: ${v}`));

  const slots = await q("clinic_slots?select=source,status&limit=10000");
  const sagg: Record<string, number> = {};
  for (const r of slots.rows as Array<{ source: string; status: string }>) { const k = `${r.source}|${r.status}`; sagg[k] = (sagg[k] ?? 0) + 1; }
  console.log("== slots =="); Object.entries(sagg).sort().forEach(([k, v]) => console.log(` ${k}: ${v}`));

  const appts = await q("clinic_appointments?select=source,status&limit=5000");
  const aagg: Record<string, number> = {};
  for (const r of appts.rows as Array<{ source: string; status: string }>) { const k = `${r.source}|${r.status}`; aagg[k] = (aagg[k] ?? 0) + 1; }
  console.log("== appointments =="); Object.entries(aagg).sort().forEach(([k, v]) => console.log(` ${k}: ${v}`));

  const reqs = await q("clinic_appointment_requests?select=source,status&limit=5000");
  const ragg: Record<string, number> = {};
  for (const r of reqs.rows as Array<{ source: string; status: string }>) { const k = `${r.source}|${r.status}`; ragg[k] = (ragg[k] ?? 0) + 1; }
  console.log("== requests =="); Object.entries(ragg).sort().forEach(([k, v]) => console.log(` ${k}: ${v}`));

  const pats = await q("clinic_patients?select=source&limit=10000");
  const pagg: Record<string, number> = {};
  for (const r of pats.rows as Array<{ source: string }>) { pagg[r.source] = (pagg[r.source] ?? 0) + 1; }
  console.log("== patients =="); Object.entries(pagg).sort().forEach(([k, v]) => console.log(` ${k}: ${v}`));

  // rules: quantas ativas/inativas e de quais profissionais
  const rules = await q("clinic_schedule_rules?select=id,active,professional_id&limit=5000");
  console.log(`== rules total: ${(rules.rows as unknown[]).length} ==`);
}
main();
