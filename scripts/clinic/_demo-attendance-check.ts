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
async function countOr(col: string, ids: string[]): Promise<number> {
  let n = 0;
  for (let i = 0; i < ids.length; i += 60) {
    const chunk = ids.slice(i, i + 60).join(",");
    const rows = await all<{ id: string }>(`clinic_attendance_results?select=id&${col}=in.(${chunk})`);
    n += rows.length;
  }
  return n;
}
async function main() {
  const demoCat = await all<{ id: string; kind: string }>("clinic_catalog_items?select=id,kind&source=eq.XCLINIC_DEMO");
  const demoProfIds = demoCat.filter(c => c.kind === "PROFESSIONAL").map(c => c.id);
  const demoSpecIds = demoCat.filter(c => c.kind === "SPECIALTY").map(c => c.id);
  const demoProcIds = demoCat.filter(c => c.kind === "PROCEDURE").map(c => c.id);
  const demoAllIds = demoCat.map(c => c.id);
  const demoPats = await all<{ id: string }>("clinic_patients?select=id&source=eq.XCLINIC_DEMO");
  const demoPatIds = demoPats.map(p => p.id);
  const slots = await all<{ id: string; source: string; professional_id: string | null; specialty_id: string | null }>(
    "clinic_slots?select=id,source,professional_id,specialty_id&limit=10000");
  const residueSlotIds = slots.filter(s =>
    s.source === "XCLINIC_DEMO" ||
    (s.source === "WA_AKG" && ((s.professional_id && demoProfIds.includes(s.professional_id)) || (s.specialty_id && demoSpecIds.includes(s.specialty_id))))
  ).map(s => s.id);
  const demoReqIds = ["4b053bf8-c8d5-4562-8444-a48b88f792ad", "474e798b-65c9-473d-a1a8-a9f051efc9e6", "e985a342-6cdc-483d-8ad4-a6f9cf24d9d4"];
  console.log("attendance_results refs:", JSON.stringify({
    patient: await countOr("patient_id", demoPatIds),
    professional: await countOr("professional_id", demoProfIds),
    specialty: await countOr("specialty_id", demoSpecIds),
    procedure: await countOr("specialty_id", demoProcIds), // specialty col reused; procedure has no col
    slot: await countOr("requested_slot_id", residueSlotIds),
    request: await countOr("request_id", demoReqIds),
  }));
  // outras tabelas com colunas de referência?
  for (const t of ["clinic_sync_state", "clinic_campaign_events", "clinic_campaign_recipients"]) {
    try { const r = await all<Record<string, unknown>>(`${t}?select=*&limit=3`); console.log(t, "cols:", r[0] ? Object.keys(r[0]).join(",") : "(vazia)"); }
    catch (e) { console.log(t, "erro", String(e).slice(0, 80)); }
  }
}
main();
