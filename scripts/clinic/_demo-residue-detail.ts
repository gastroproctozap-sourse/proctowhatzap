import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function all<T>(path: string): Promise<T[]> {
  const out: T[] = [];
  for (let off = 0; ; off += 1000) {
    const r = await fetch(`${BASE}/rest/v1/${path}${path.includes("?") ? "&" : "?"}offset=${off}&limit=1000`, { headers: H });
    const rows = await r.json();
    if (!Array.isArray(rows) || !rows.length) break;
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}
async function inChunks<T>(table: string, col: string, ids: string[], select: string): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80).join(",");
    out.push(...await all<T>(`${table}?select=${select}&${col}=in.(${chunk})`));
  }
  return out;
}
async function main() {
  const demoCat = await all<{ id: string; kind: string; name: string }>("clinic_catalog_items?select=id,kind,name&source=eq.XCLINIC_DEMO");
  const demoProfIds = demoCat.filter(c => c.kind === "PROFESSIONAL").map(c => c.id);
  const demoSpecIds = demoCat.filter(c => c.kind === "SPECIALTY").map(c => c.id);
  const demoProcIds = demoCat.filter(c => c.kind === "PROCEDURE").map(c => c.id);
  const demoAllIds = demoCat.map(c => c.id);
  console.log(`catalog demo total: ${demoCat.length} (prof=${demoProfIds.length} spec=${demoSpecIds.length} proc=${demoProcIds.length})`);

  const demoPats = await all<{ id: string; full_name: string }>("clinic_patients?select=id,full_name&source=eq.XCLINIC_DEMO");
  console.log(`patients demo: ${demoPats.length}`, demoPats.map(p => p.full_name));
  const demoPatIds = demoPats.map(p => p.id);

  const slots = await all<{ id: string; source: string; status: string; professional_id: string | null; specialty_id: string | null; source_slot_key: string }>(
    "clinic_slots?select=id,source,status,professional_id,specialty_id,source_slot_key&limit=10000");
  const demoSlotIds = slots.filter(s => s.source === "XCLINIC_DEMO").map(s => s.id);
  const waDemoSlots = slots.filter(s => s.source === "WA_AKG" &&
    ((s.professional_id && demoProfIds.includes(s.professional_id)) || (s.specialty_id && demoSpecIds.includes(s.specialty_id))));
  const residueSlotIds = [...demoSlotIds, ...waDemoSlots.map(s => s.id)];
  console.log(`slots total=${slots.length} demo=${demoSlotIds.length} wa->demo=${waDemoSlots.length} residue=${residueSlotIds.length}`);
  const byStatus: Record<string, number> = {};
  for (const s of slots.filter(s => residueSlotIds.includes(s.id))) byStatus[`${s.source}|${s.status}`] = (byStatus[`${s.source}|${s.status}`] ?? 0) + 1;
  console.log("residue por status:", JSON.stringify(byStatus));

  const cls = residueSlotIds.length ? await inChunks<{ id: string }>("clinic_slot_classifications", "slot_id", residueSlotIds, "id") : [];
  console.log(`slot_classifications ligadas: ${cls.length}`);
  const clsIds = cls.map(c => c.id);
  const ap = residueSlotIds.length ? await inChunks<{ id: string }>("clinic_appointments", "slot_id", residueSlotIds, "id") : [];
  console.log(`appointments nos slots demo: ${ap.length}`);

  const rules = demoProfIds.length ? await inChunks<{ id: string; active: boolean }>("clinic_schedule_rules", "professional_id", demoProfIds, "id,active") : [];
  const rulesProc = demoProcIds.length ? await inChunks<{ id: string }>("clinic_schedule_rules", "procedure_id", demoProcIds, "id") : [];
  const ruleIds = [...new Set([...rules.map(r => r.id), ...rulesProc.map(r => r.id)])];
  console.log(`rules demo: ${ruleIds.length} (ativas=${rules.filter(r => r.active).length})`);

  const reqs = await all<{ id: string; source: string; status: string; patient_id: string; professional_id: string | null; specialty_id: string | null }>(
    "clinic_appointment_requests?select=id,source,status,patient_id,professional_id,specialty_id&limit=5000");
  const demoReqs = reqs.filter(r =>
    (r.patient_id && demoPatIds.includes(r.patient_id)) ||
    (r.professional_id && demoProfIds.includes(r.professional_id)) ||
    (r.specialty_id && demoSpecIds.includes(r.specialty_id)));
  console.log(`requests total=${reqs.length} demo-linked=${demoReqs.length}`, demoReqs.map(r => `${r.source}:${r.status}`));

  if (demoReqs.length) {
    const ev = await inChunks<{ id: string }>("clinic_attendance_results", "request_id", demoReqs.map(r => r.id), "id");
    console.log(`attendance_results em requests demo: ${ev.length}`);
  }
  // requests WA_AKG normais ligados a pacientes demo? (patient_id demo)
  const normalReqsDemoPat = reqs.filter(r => r.patient_id && demoPatIds.includes(r.patient_id) && !demoReqs.includes(r));
  console.log(`requests->paciente demo (já contadas): ${normalReqsDemoPat.length}`);
  // campanhas ligadas?
  try {
    const camp = await all<{ id: string }>("clinic_campaign_recipients?select=id&limit=2000");
    console.log(`campaign_recipients total: ${camp.length}`);
  } catch { console.log("campaign_recipients: indisponível"); }
  console.log("RESUME", JSON.stringify({
    demoCat: demoAllIds.length, demoPats: demoPatIds.length,
    residueSlots: residueSlotIds.length, cls: clsIds.length,
    appts: ap.length, ruleIds: ruleIds.length, demoReqs: demoReqs.map(r => r.id),
  }));
}
main();
