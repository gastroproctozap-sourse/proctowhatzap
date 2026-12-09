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
  const rid = "4b053bf8-c8d5-4562-8444-a48b88f792ad";
  console.log("== eventos por payload->>requestId ==");
  console.log(JSON.stringify(await q(`clinic_attendance_results?payload->>requestId=eq.${rid}&select=result,idempotency_key,session_id,conversation_id,request_id,created_at&order=created_at`), null, 1));

  console.log("== patient ==");
  console.log(JSON.stringify(await q("clinic_patients?id=eq.31860c22-6df0-4ee6-938b-b5e6f29b4e45&select=id,full_name,phone,phone_digits,document,identification_state,source_patient_id"), null, 1));

  console.log("== slot ==");
  console.log(JSON.stringify(await q("clinic_slots?id=eq.95853caf-c7dd-4241-95f0-3c037ee06871&select=id,starts_at,status,professional_id,specialty_id"), null, 1));

  console.log("== todos wa-conf events ==");
  console.log(JSON.stringify(await q("clinic_attendance_results?idempotency_key=like.wa-conf:*&select=result,idempotency_key,request_id,created_at&order=created_at.desc&limit=20"), null, 1));
}
main();
