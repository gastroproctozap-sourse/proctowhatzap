import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };

async function count(path: string) {
  const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: { ...H, Prefer: "count=exact", Range: "0-0" } });
  const cr = r.headers.get("content-range") ?? "";
  return cr.split("/")[1] ?? "?";
}

async function main() {
  for (const src of ["XCLINIC", "XCLINIC_DEMO", "WA_AKG"]) {
    console.log(`slots ${src}:`, await count(`clinic_slots?source=eq.${src}&select=id`));
  }
  for (const st of ["AVAILABLE", "BOOKED", "BLOCKED", "CANCELLED", "PAST"]) {
    console.log(`slots XCLINIC status=${st}:`, await count(`clinic_slots?source=eq.XCLINIC&status=eq.${st}&select=id`));
  }
  for (const src of ["XCLINIC", "XCLINIC_DEMO"]) {
    console.log(`catalog ${src}:`, await count(`clinic_catalog_items?source=eq.${src}&select=id`));
  }
  console.log("catalog XCLINIC por kind:");
  for (const k of ["PROFESSIONAL", "CONVENIO", "SPECIALTY", "PROCEDURE", "PROFESSIONAL_SPECIALTY", "CONVENIO_PLAN"]) {
    console.log(`  ${k}:`, await count(`clinic_catalog_items?source=eq.XCLINIC&kind=eq.${k}&select=id`));
  }
  console.log("rules:", await count("clinic_schedule_rules?select=id"));
  console.log("classifications:", await count("clinic_slot_classifications?select=id"));
  console.log("patients:", await count("clinic_patients?select=id"));
  console.log("appointments:", await count("clinic_appointments?select=id"));
  console.log("sync_log ultimos:", await count("clinic_sync_log?select=id"));
}
main();
