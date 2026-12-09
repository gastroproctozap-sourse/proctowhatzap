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
async function del(path: string): Promise<{ n: number; err?: string }> {
  const r = await fetch(`${BASE}/rest/v1/${path}`, { method: "DELETE", headers: H });
  const body = await r.json().catch(() => null);
  if (!r.ok) return { n: 0, err: `${r.status} ${JSON.stringify(body)?.slice(0, 300)}` };
  return { n: Array.isArray(body) ? body.length : 0 };
}
async function delCat(kind: string): Promise<void> {
  const rows = await all<{ id: string }>(`clinic_catalog_items?select=id&source=eq.XCLINIC_DEMO&kind=eq.${kind}`);
  const res = await del(`clinic_catalog_items?source=eq.XCLINIC_DEMO&kind=eq.${kind}`);
  console.log(`${kind}: tentados=${rows.length} removidos=${res.n}${res.err ? " ERRO " + res.err : ""}`);
}
async function main() {
  // refs externas restantes antes de apagar
  const demoCat = await all<{ id: string; kind: string }>("clinic_catalog_items?select=id,kind&source=eq.XCLINIC_DEMO");
  const demoProcIds = demoCat.filter(c => c.kind === "PROCEDURE").map(c => c.id);
  const demoSpecIds = demoCat.filter(c => c.kind === "SPECIALTY").map(c => c.id);
  const demoProfIds = demoCat.filter(c => c.kind === "PROFESSIONAL").map(c => c.id);
  const demoAllIds = demoCat.map(c => c.id);
  // requests restantes referenciando demo?
  const reqs = await all<{ id: string; procedure_id: string | null; specialty_id: string | null; professional_id: string | null }>(
    "clinic_appointment_requests?select=id,procedure_id,specialty_id,professional_id&limit=5000");
  const badReqs = reqs.filter(r =>
    (r.procedure_id && demoProcIds.includes(r.procedure_id)) ||
    (r.specialty_id && demoSpecIds.includes(r.specialty_id)) ||
    (r.professional_id && demoProfIds.includes(r.professional_id)));
  console.log("requests ainda ligadas a demo:", badReqs.length, badReqs.map(r => r.id));
  // classifications restantes ligadas a procedure/spec demo
  const cls = await all<{ id: string; procedure_id: string | null; slot_id: string }>(
    "clinic_slot_classifications?select=id,procedure_id,slot_id&limit=5000");
  const badCls = cls.filter(c => c.procedure_id && demoAllIds.includes(c.procedure_id));
  console.log("classifications ligadas a itens demo:", badCls.length);
  if (badCls.length) {
    const r = await del(`clinic_slot_classifications?id=in.(${badCls.map(c => c.id).join(",")})`);
    console.log("  removidas:", r.n, r.err ?? "");
  }
  // ordem interna do catálogo
  for (const kind of ["PROFESSIONAL_SPECIALTY", "CONVENIO_PLAN", "PROCEDURE", "SPECIALTY", "PROFESSIONAL", "CONVENIO"]) {
    await delCat(kind);
  }
  const left = await all<{ id: string }>("clinic_catalog_items?select=id&source=eq.XCLINIC_DEMO");
  console.log("restantes demo:", left.length);
}
main();
