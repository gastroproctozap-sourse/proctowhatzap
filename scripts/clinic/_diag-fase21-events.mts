// FASE 2.1 — eventos de atendimento + solicitações recentes (somente leitura)
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { store, storeConfigured } = await import("../../src/lib/supabase/store");

if (!storeConfigured()) { console.log("store não configurado"); process.exit(0); }

const ev = await store<any[]>(
  `clinic_attendance_results?select=id,session_id,conversation_id,request_id,patient_id,result,human_handoff,created_at,payload&order=created_at.desc&limit=60`,
  { method: "GET" },
).catch(e => { console.log("attendance_results erro:", String(e).slice(0, 200)); return []; });
console.log("===== clinic_attendance_results (60 mais recentes) =====");
for (const e of ev) {
  console.log(e.created_at, "|", e.result, "| handoff:", e.human_handoff, "| req:", (e.request_id || "").slice(0, 8), "| sess:", e.session_id, "| payload:", JSON.stringify(e.payload ?? {}).slice(0, 160));
}

const req = await store<any[]>(
  `clinic_appointment_requests?select=id,patient_id,slot_id,modality,consultation_type,professional_id,specialty_id,status,created_at&order=created_at.desc&limit=30`,
  { method: "GET" },
).catch(e => { console.log("requests erro:", String(e).slice(0, 200)); return []; });
console.log("\n===== clinic_appointment_requests =====");
for (const r of req) console.log(r.created_at, "|", r.status, "|", r.modality, "| prof:", (r.professional_id || "").slice(0, 8), "| spec:", (r.specialty_id || "").slice(0, 8));
