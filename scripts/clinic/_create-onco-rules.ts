import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Prefer: "return=representation" };

const MED_ONCO = "3b6fdbd2-15da-4a23-b2c9-1ea50855dd41"; // MED:4 Dra. Oncologista DEMO
const CLINIC = "whatzap-demo";
const ACTOR = "cmw97hhtv0000v0kt3t3on4sr";

const rules: Array<{ weekday: number; window_start: string; window_end: string; note: string }> = [];
for (const weekday of [1, 2, 3, 4, 5]) {
  rules.push({ weekday, window_start: "08:00", window_end: "11:30", note: "Oncologia — manhã (5×30min, intervalo 10min)" });
  rules.push({ weekday, window_start: "13:00", window_end: "17:30", note: "Oncologia — tarde (7×30min, intervalo 10min)" });
}

async function main() {
  const body = rules.map(r => ({
    clinic_id: CLINIC,
    professional_id: MED_ONCO,
    weekday: r.weekday,
    window_start: `${r.window_start}:00`,
    window_end: `${r.window_end}:00`,
    classification: "CONSULTA",
    procedure_id: null,
    duration_minutes: 30,
    interval_minutes: 10,
    active: true,
    note: r.note,
    created_by: ACTOR,
  }));
  const res = await fetch(`${BASE}/rest/v1/clinic_schedule_rules`, { method: "POST", headers: H, body: JSON.stringify(body) });
  const rows = await res.json();
  if (!res.ok) { console.log("ERRO", JSON.stringify(rows)); return; }
  console.log(`inseridas ${rows.length} regras`);
  for (const r of rows) console.log(`wd=${r.weekday} ${r.window_start.slice(0,5)}-${r.window_end.slice(0,5)} id=${r.id}`);
}
main();
