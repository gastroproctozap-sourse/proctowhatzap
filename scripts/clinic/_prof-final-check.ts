// Validação final somente-leitura — divergência 349 vs 348 e escopo do UPDATE.
const H = { apikey: process.env.SUPABASE_SECRET_KEY!, Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}` };
const BASE = process.env.SUPABASE_URL!;

async function all<T = Record<string, unknown>>(path: string): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const sep = path.includes("?") ? "&" : "?";
    const res = await fetch(`${BASE}/rest/v1/${path}${sep}limit=1000&offset=${from}`, { headers: H });
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error(JSON.stringify(data).slice(0, 300));
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

async function main() {
  const demo = await all<any>(`clinic_slots?source=eq.XCLINIC_DEMO&select=id,source_slot_key,status,professional_id,specialty_id,starts_at`);
  console.log("SUPABASE XCLINIC_DEMO:", demo.length);
  const st: Record<string, number> = {};
  for (const s of demo) st[s.status] = (st[s.status] || 0) + 1;
  console.log("status:", st);
  const prefixes: Record<string, number> = {};
  for (const s of demo) { const p = String(s.source_slot_key).split(":")[0]; prefixes[p] = (prefixes[p] || 0) + 1; }
  console.log("key prefixes:", prefixes);
  const seen = new Map<string, number>();
  for (const s of demo) seen.set(s.source_slot_key, (seen.get(s.source_slot_key) || 0) + 1);
  const dups = [...seen.entries()].filter(([, c]) => c > 1);
  console.log("duplicate source_slot_keys:", dups.length, JSON.stringify(dups.slice(0, 10)));
  console.log("BOOKED slots:");
  for (const b of demo.filter(s => s.status === "BOOKED")) console.log(`  ${b.id} ${b.source_slot_key} ${b.starts_at} prof=${b.professional_id} spec=${b.specialty_id}`);
  const profIds = [...new Set(demo.map(s => s.professional_id).filter(Boolean))];
  console.log("professional_ids distintos:", JSON.stringify(profIds));
  const specIds = [...new Set(demo.map(s => s.specialty_id).filter(Boolean))];
  console.log("specialty_ids distintos:", JSON.stringify(specIds));
  const nNullProf = demo.filter(s => !s.professional_id).length;
  console.log("slots sem professional_id:", nNullProf);
  // grava manifesto de IDs para conferência (somente IDs, sem dados)
  const { writeFileSync } = await import("node:fs");
  writeFileSync("scripts/clinic/_demo-slot-ids.json", JSON.stringify(demo.map(s => ({ id: s.id, key: s.source_slot_key, status: s.status, prof: s.professional_id, spec: s.specialty_id })), null, 1));
  console.log("manifesto gravado: scripts/clinic/_demo-slot-ids.json");
}
main().catch(e => { console.error(e); process.exit(1); });
