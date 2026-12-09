// Diagnostico read-only: localiza a solicitacao 4F93FE1F e o slot DEMO:177 no Supabase.
const url = process.env.SUPABASE_URL!;
const key = process.env.SUPABASE_SECRET_KEY!;
const tenant = process.env.CLINIC_TENANT_ID!;

async function get(path: string) {
  const res = await fetch(`${url}/rest/v1/${path}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Accept-Profile": "public" },
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json();
}

const all = await get(
  `clinic_appointment_requests?select=id,status,slot_id,patient_id,attendance_context,created_at&clinic_id=eq.${tenant}&order=created_at.desc&limit=100`,
);
const reqs = all.filter((r: { id: string }) => r.id.replace(/-/g, "").toUpperCase().startsWith("4F93FE1F"));
console.log("MATCHING_REQUESTS:", JSON.stringify(reqs, null, 2));

const req = reqs[0];
if (req?.slot_id) {
  const slots = await get(
    `clinic_slots?select=id,source,source_slot_key,status,starts_at&clinic_id=eq.${tenant}&id=eq.${req.slot_id}`,
  );
  console.log("REQUEST_SLOT:", JSON.stringify(slots, null, 2));
}

const demoSlots = await get(
  `clinic_slots?select=id,source,source_slot_key,status,starts_at,professional_id&clinic_id=eq.${tenant}&source_slot_key=eq.DEMO:177`,
);
console.log("DEMO177_SLOT:", JSON.stringify(demoSlots, null, 2));

if (req?.patient_id) {
  const pats = await get(
    `clinic_patients?select=id,full_name,phone_digits,document,identification_state,source&clinic_id=eq.${tenant}&id=eq.${req.patient_id}`,
  );
  console.log("REQUEST_PATIENT:", JSON.stringify(pats, null, 2));
}
