import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const B = process.env.SUPABASE_URL!;
const K = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: K, Authorization: `Bearer ${K}` };
async function q(p: string) { const r = await fetch(`${B}/rest/v1/${p}`, { headers: H }); const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j)); return j; }
const N: Record<string, string> = {
  "e68c7684-ad3f-4824-95f5-ad85621c7d76": "Nazareno",
  "e9c49514-aa59-4f29-b5b6-e2d3898d16c5": "Daniel",
  "90a84872-8210-4336-b6bb-91c52874f17a": "Acacio",
};
const WD = ["dom", "seg", "ter", "qua", "qui", "sex", "sab"];
async function main() {
  const rows = await q("clinic_schedule_rules?select=id,professional_id,weekday,window_start,window_end,classification,procedure_id,duration_minutes,interval_minutes,active,note&order=professional_id,weekday,window_start");
  for (const x of rows as Array<Record<string, unknown>>) {
    console.log(N[x.professional_id as string] ?? String(x.professional_id).slice(0, 8), "|", WD[x.weekday as number], "|",
      String(x.window_start).slice(0, 5) + "-" + String(x.window_end).slice(0, 5), "|", x.classification,
      "|dur", x.duration_minutes, "int", x.interval_minutes, "|", x.active ? "ATIVA" : "inativa",
      "|", x.valid_from ?? "-", "->", x.valid_to ?? "-", "|", String(x.note ?? "").slice(0, 60));
  }
}
main();
