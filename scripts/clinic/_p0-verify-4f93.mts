// Verificacao pos-sync da solicitacao 4F93FE1F (read-only).
const url = process.env.SUPABASE_URL!;
const key = process.env.SUPABASE_SECRET_KEY!;
const tenant = process.env.CLINIC_TENANT_ID!;
const RID = "4f93fe1f-cba6-417f-b874-ec09bfe47045";

async function get(path: string) {
  const res = await fetch(`${url}/rest/v1/${path}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Accept-Profile": "public" },
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json();
}

const reqs = await get(
  `clinic_appointment_requests?select=id,status,slot_id,patient_id,attendance_context&clinic_id=eq.${tenant}&id=eq.${RID}`,
);
console.log("REQUEST:", JSON.stringify(reqs, null, 2));

const events = await get(
  `clinic_attendance_results?select=result,idempotency_key,payload,created_at&clinic_id=eq.${tenant}&request_id=eq.${RID}&order=created_at.asc`,
);
console.log("EVENTS:", JSON.stringify(events, null, 2));

const appts = await get(
  `clinic_appointments?select=id,source,source_appointment_key,status,slot_id,patient_id&clinic_id=eq.${tenant}&source_appointment_key=eq.AREQ:10`,
);
console.log("OFFICIAL_APPOINTMENT:", JSON.stringify(appts, null, 2));

const pats = await get(
  `clinic_patients?select=id,full_name,document,identification_state,source,source_patient_id&clinic_id=eq.${tenant}&source_patient_id=eq.PAT:6`,
);
console.log("MIRRORED_PATIENT:", JSON.stringify(pats, null, 2));
