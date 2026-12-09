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
  console.log("== requests recentes ==");
  const reqs: any[] = await q("clinic_appointment_requests?select=id,status,patient_id,slot_id,specialty_id,professional_id,modality,consultation_type,created_at&order=created_at.desc&limit=5");
  console.log(JSON.stringify(reqs, null, 1));

  console.log("== appointments ==");
  console.log(JSON.stringify(await q("clinic_appointments?select=id,status,source_appointment_key,slot_id,patient_id&limit=10"), null, 1));

  const rid = reqs[0]?.id;
  if (rid) {
    console.log(`== eventos da request ${rid} ==`);
    console.log(JSON.stringify(await q(`clinic_attendance_results?request_id=eq.${rid}&select=result,idempotency_key,session_id,created_at&order=created_at`), null, 1));
  }
}
main();
