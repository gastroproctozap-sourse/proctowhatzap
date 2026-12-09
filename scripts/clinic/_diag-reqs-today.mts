import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { store, scope } = await import("../../src/lib/supabase/store.ts");

const reqs = await store<any[]>(
  `clinic_appointment_requests?${scope({ select: "id,status,modality,consultation_type,professional_id,specialty_id,patient_id,slot_id,attendance_context,source,created_at", order: "created_at.desc", limit: "15" })}`,
  { method: "GET" },
);
console.log(`=== ${reqs.length} requests recentes ===`);
for (const r of reqs) console.log(JSON.stringify(r));
await new Promise(r => setTimeout(r, 100));
process.exit(0);
