// Verificação pós-sync Etapa 3: contagens e integridade no Supabase.
const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY;
const clinic = process.env.CLINIC_TENANT_ID || "whatzap-demo";
if (!base || !key) { console.error("env ausente"); process.exit(1); }

async function count(table, filter = "") {
  const url = `${base}/rest/v1/${table}?clinic_id=eq.${clinic}&select=id${filter ? `&${filter}` : ""}`;
  const res = await fetch(url, { headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: "count=exact", "Range-Unit": "items", Range: "0-0" } });
  const cr = res.headers.get("content-range") || "";
  return cr.split("/")[1] ?? "?";
}

const rows = async (table, filter = "", select = "id") => {
  const res = await fetch(`${base}/rest/v1/${table}?clinic_id=eq.${clinic}&select=${select}${filter ? `&${filter}` : ""}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  return res.json();
};

const slots = await count("clinic_slots", "source=eq.XCLINIC");
const slotsAvail = await count("clinic_slots", "source=eq.XCLINIC&status=eq.AVAILABLE");
const slotsBooked = await count("clinic_slots", "source=eq.XCLINIC&status=eq.BOOKED");
const catalog = await count("clinic_catalog_items", "source=eq.XCLINIC");
const patients = await count("clinic_patients", "source=eq.XCLINIC");
const appts = await count("clinic_appointments", "source=eq.XCLINIC");
const requests = await count("clinic_appointment_requests");
const syncStates = await rows("clinic_sync_state", "", "source,entity,last_status,records_count,last_success_at");
const apptSample = await rows("clinic_appointments", "source=eq.XCLINIC&limit=3", "source_appointment_key,status,slot_id,patient_id");
const slotSample = await rows("clinic_slots", "source=eq.XCLINIC&limit=3", "source_slot_key,service,starts_at,status,professional_id");

console.log(JSON.stringify({
  slots_xclinic: slots, slots_available: slotsAvail, slots_booked: slotsBooked,
  catalog_xclinic: catalog, patients_xclinic: patients,
  appointments_xclinic: appts, requests_total: requests,
  sync_states: syncStates,
  appointment_sample: apptSample,
  slot_sample: slotSample,
}, null, 2));
