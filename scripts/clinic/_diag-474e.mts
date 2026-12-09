import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { store, scope, clinicId } = await import("../../src/lib/supabase/store.ts");

const cid = clinicId();
console.log("clinicId:", cid);

// solicitação com protocolo 474E798B (id começa com isso)
const reqs = await store<any[]>(`clinic_appointment_requests?${scope({
  select: "id,patient_id,slot_id,modality,consultation_type,specialty_id,professional_id,status,idempotency_key,source,attendance_context,created_at",
  order: "created_at.desc", limit: "10",
})}`).catch(e => { console.log("reqs err", String(e).slice(0, 200)); return []; });
console.log("\n=== últimas solicitações ===");
for (const r of reqs as any[]) {
  const proto = (r.id || "").slice(0, 8).toUpperCase();
  console.log(proto, "|", r.created_at, "|", r.status, "|", r.modality, "|", r.consultation_type, "|", r.source, "|", r.idempotency_key);
  console.log("   patient:", r.patient_id, "| slot:", r.slot_id, "| spec:", r.specialty_id, "| prof:", r.professional_id);
  console.log("   ctx:", JSON.stringify(r.attendance_context)?.slice(0, 300));
}
