import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const B = process.env.SUPABASE_URL!;
const K = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: K, Authorization: `Bearer ${K}` };
async function q(p: string) { const r = await fetch(`${B}/rest/v1/${p}`, { headers: H }); return r.json(); }
async function main() {
  const log = await q(`clinic_sync_log?order=id.desc&limit=14`);
  for (const l of log as Array<Record<string, unknown>>) console.log("LOG", l.id, l.entity, l.status, "in:", l.records_in, "up:", l.records_upserted, "skip:", l.records_skipped, (l.errors as unknown[])?.length ? JSON.stringify(l.errors).slice(0,300) : "", l.started_at);
  const appts = await q(`clinic_appointments?select=id,source_appointment_key,slot_id,patient_id,status,source,created_at&order=created_at.desc&limit=5`);
  console.log("APPTS", JSON.stringify(appts, null, 1));
  const req = await q(`clinic_appointment_requests?select=id,status,updated_at&id=eq.d451a70a-b41a-418f-8e69-d91cb8afb175`);
  console.log("REQ", JSON.stringify(req));
}
main();
