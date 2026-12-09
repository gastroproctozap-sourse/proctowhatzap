import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Prefer: "return=representation" };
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
async function del(path: string): Promise<number> {
  const r = await fetch(`${BASE}/rest/v1/${path}`, { method: "DELETE", headers: H });
  const rows = await r.json();
  return Array.isArray(rows) ? rows.length : 0;
}
async function delByIds(table: string, ids: string[]): Promise<number> {
  let n = 0;
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80).join(",");
    n += await del(`${table}?id=in.(${chunk})`);
  }
  return n;
}
async function idsWhere(table: string, col: string, ids: string[], select = "id"): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < ids.length; i += 60) {
    const chunk = ids.slice(i, i + 60).join(",");
    const rows = await all<{ id: string }>(`${table}?select=${select}&${col}=in.(${chunk})`);
    out.push(...rows.map(r => r.id));
  }
  return [...new Set(out)];
}
async function main() {
  // --- resolve conjuntos demo ---
  const demoCat = await all<{ id: string; kind: string }>("clinic_catalog_items?select=id,kind&source=eq.XCLINIC_DEMO");
  const demoProfIds = demoCat.filter(c => c.kind === "PROFESSIONAL").map(c => c.id);
  const demoSpecIds = demoCat.filter(c => c.kind === "SPECIALTY").map(c => c.id);
  const demoAllIds = demoCat.map(c => c.id);
  const demoPats = await all<{ id: string }>("clinic_patients?select=id&source=eq.XCLINIC_DEMO");
  const demoPatIds = demoPats.map(p => p.id);

  const slots = await all<{ id: string; source: string; professional_id: string | null; specialty_id: string | null }>(
    "clinic_slots?select=id,source,professional_id,specialty_id&limit=10000");
  const residueSlotIds = slots.filter(s =>
    s.source === "XCLINIC_DEMO" ||
    (s.source === "WA_AKG" && ((s.professional_id && demoProfIds.includes(s.professional_id)) || (s.specialty_id && demoSpecIds.includes(s.specialty_id))))
  ).map(s => s.id);

  // requests demo-linked (prof/spec/paciente demo ou slot residue)
  const reqs = await all<{ id: string; patient_id: string; professional_id: string | null; specialty_id: string | null; slot_id: string | null }>(
    "clinic_appointment_requests?select=id,patient_id,professional_id,specialty_id,slot_id&limit=5000");
  const demoReqIds = reqs.filter(r =>
    (r.patient_id && demoPatIds.includes(r.patient_id)) ||
    (r.professional_id && demoProfIds.includes(r.professional_id)) ||
    (r.specialty_id && demoSpecIds.includes(r.specialty_id)) ||
    (r.slot_id && residueSlotIds.includes(r.slot_id))
  ).map(r => r.id);

  // rules demo (professional ou procedure demo)
  const demoProcIds = demoCat.filter(c => c.kind === "PROCEDURE").map(c => c.id);
  const ruleIds = [
    ...(await idsWhere("clinic_schedule_rules", "professional_id", demoProfIds)),
    ...(await idsWhere("clinic_schedule_rules", "procedure_id", demoProcIds)),
  ];
  const uniqRuleIds = [...new Set(ruleIds)];

  // attendance_results com qualquer referência demo
  const attIds = new Set<string>([
    ...(await idsWhere("clinic_attendance_results", "patient_id", demoPatIds)),
    ...(await idsWhere("clinic_attendance_results", "professional_id", demoProfIds)),
    ...(await idsWhere("clinic_attendance_results", "specialty_id", demoSpecIds)),
    ...(await idsWhere("clinic_attendance_results", "requested_slot_id", residueSlotIds)),
    ...(await idsWhere("clinic_attendance_results", "request_id", demoReqIds)),
  ]);

  console.log("planejado:", JSON.stringify({
    att: attIds.size, cls: residueSlotIds.length ? "<slots>" : 0,
    reqs: demoReqIds.length, slots: residueSlotIds.length,
    rules: uniqRuleIds.length, cat: demoAllIds.length, pats: demoPatIds.length,
  }));

  // --- DELETE em ordem de dependência ---
  console.log("attendance_results:", await delByIds("clinic_attendance_results", [...attIds]));
  const clsIds = await idsWhere("clinic_slot_classifications", "slot_id", residueSlotIds);
  console.log("slot_classifications:", await delByIds("clinic_slot_classifications", clsIds));
  console.log("requests:", await delByIds("clinic_appointment_requests", demoReqIds));
  console.log("slots:", await delByIds("clinic_slots", residueSlotIds));
  console.log("rules:", await delByIds("clinic_schedule_rules", uniqRuleIds));
  console.log("catalog:", await delByIds("clinic_catalog_items", demoAllIds));
  console.log("patients:", await delByIds("clinic_patients", demoPatIds));
}
main();
