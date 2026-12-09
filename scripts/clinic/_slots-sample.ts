import { store, storeConfigured, scope } from "../../src/lib/supabase/store";

async function main() {
  if (!storeConfigured()) { console.log("store not configured"); return; }
  const slots = await store<any[]>(
    `clinic_slots?${scope({ select: "id,service,status,professional_id,specialty_id,starts_at,source,source_slot_key", order: "starts_at.asc", limit: "500" })}`,
    { method: "GET" },
  );
  const byService = new Map<string, number>();
  const byStatus = new Map<string, number>();
  const byProf = new Map<string, number>();
  for (const s of slots) {
    byService.set(s.service ?? "(null)", (byService.get(s.service ?? "(null)") ?? 0) + 1);
    byStatus.set(s.status, (byStatus.get(s.status) ?? 0) + 1);
    byProf.set(s.professional_id ?? "(null)", (byProf.get(s.professional_id ?? "(null)") ?? 0) + 1);
  }
  console.log("TOTAL", slots.length);
  console.log("STATUS", JSON.stringify(Object.fromEntries(byStatus)));
  console.log("PROFS", JSON.stringify(Object.fromEntries(byProf)));
  console.log("SERVICES", JSON.stringify(Object.fromEntries([...byService.entries()].sort((a, b) => b[1] - a[1])), null, 0));
  console.log("SAMPLE", JSON.stringify(slots.slice(0, 8).map(s => ({ svc: s.service, st: s.status, at: s.starts_at, prof: s.professional_id?.slice(0, 8) })), null, 1));
  const catalog = await store<any[]>(
    `clinic_catalog_items?${scope({ select: "id,kind,name,source_id,attributes", active: "eq.true", limit: "200" })}`,
    { method: "GET" },
  );
  const procs = catalog.filter(c => c.kind === "PROCEDURE").map(c => ({ id: c.id.slice(0, 8), name: c.name, tipo: (c.attributes as any)?.tipo }));
  console.log("PROCEDURES", JSON.stringify(procs));
  const profs = catalog.filter(c => c.kind === "PROFESSIONAL").map(c => ({ id: c.id.slice(0, 8), name: c.name }));
  console.log("PROFESSIONALS", JSON.stringify(profs));
}
main().catch(e => { console.error(e); process.exit(1); });
