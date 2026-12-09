// Revalidação final PREVIAMENTE À EXECUÇÃO — SOMENTE LEITURA.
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
  // 1) Catálogo professionals completo
  const profs = await all(`clinic_catalog_items?kind=eq.PROFESSIONAL&select=id,source_id,name,active`);
  const medIds = profs.filter(p => (p.source_id as string).startsWith("MED:")).map(p => p.id as string);
  const legIds = profs.filter(p => !(p.source_id as string).startsWith("MED:")).map(p => p.id as string);
  console.log("== PROFESSIONAL ITEMS ==");
  console.log("MED (preservar):", JSON.stringify(medIds));
  console.log("LEGADO:", JSON.stringify(legIds));
  for (const p of profs.filter(p => legIds.includes(p.id as string))) console.log(`  ${p.id} ${p.source_id} ${p.name}`);

  // 2) PROFSPEC
  const profspec = await all(`clinic_catalog_items?kind=eq.SPECIALTY&source_id=like.PROFSPEC:*&select=id,source_id,name`);
  console.log("\n== PROFSPEC ==", profspec.length);
  for (const s of profspec) console.log(`  ${s.id} ${s.source_id} ${s.name}`);

  // 3) Slots: DEMO preservados — distribuição de professional_id
  const demoSlots = await all(`clinic_slots?source=eq.XCLINIC_DEMO&select=id,professional_id,specialty_id,status`);
  const profDist: Record<string, number> = {};
  const specDist: Record<string, number> = {};
  for (const s of demoSlots) {
    profDist[s.professional_id as string] = (profDist[s.professional_id as string] || 0) + 1;
    if (s.specialty_id) specDist[s.specialty_id as string] = (specDist[s.specialty_id as string] || 0) + 1;
  }
  console.log("\n== DEMO SLOTS ==", demoSlots.length, "status:", JSON.stringify(demoSlots.reduce((m: Record<string, number>, s) => { m[s.status as string] = (m[s.status as string] || 0) + 1; return m; }, {})));
  console.log("professional_id distribution:", JSON.stringify(profDist, null, 0));
  console.log("specialty_id distribution:", JSON.stringify(specDist, null, 0));

  // 4) WA_AKG slots (todos → PROF?)
  const waSlots = await all(`clinic_slots?source=eq.WA_AKG&select=id,source_slot_key,professional_id,specialty_id,starts_at,status,service`);
  console.log("\n== WA_AKG SLOTS ==", waSlots.length);
  for (const s of waSlots) console.log(`  ${s.id} ${s.source_slot_key} prof=${s.professional_id} spec=${s.specialty_id} ${s.starts_at} ${s.status} ${s.service}`);

  // 5) Classificações nos slots WA_AKG
  const waIds = waSlots.map(s => s.id as string);
  const cls = waIds.length ? await all(`clinic_slot_classifications?slot_id=in.(${waIds.join(",")})&select=id,slot_id,classification,procedure_id,note`) : [];
  console.log("\n== CLASSIFICATIONS ==", cls.length);
  for (const c of cls) console.log(`  ${c.id} slot=${c.slot_id} ${c.classification} proc=${c.procedure_id}`);
  // classifications em QUALQUER outro slot (preservar)
  const allCls = await all(`clinic_slot_classifications?select=id,slot_id,classification`);
  console.log("total classifications na tabela:", allCls.length);

  // 6) Requests completos
  const reqs = await all(`clinic_appointment_requests?select=id,status,slot_id,patient_id,specialty_id,professional_id,source,created_at&order=created_at`);
  console.log("\n== REQUESTS ==", reqs.length);
  for (const r of reqs) console.log(`  ${r.id} ${r.status} src=${r.source} slot=${r.slot_id} prof=${r.professional_id} spec=${r.specialty_id} pat=${r.patient_id}`);

  // 7) Appointments
  const appts = await all(`clinic_appointments?select=id,slot_id,patient_id,status,source_appointment_key`);
  console.log("\n== APPOINTMENTS ==", appts.length);
  for (const a of appts) console.log(`  ${a.id} ${a.status} slot=${a.slot_id} pat=${a.patient_id} key=${a.source_appointment_key}`);

  // 8) Rules
  const rules = await all(`clinic_schedule_rules?select=id,professional_id,active,classification,procedure_id,weekday`);
  console.log("\n== RULES ==", rules.length);
  for (const r of rules) console.log(`  ${r.id} prof=${r.professional_id} active=${r.active} ${r.classification} proc=${r.procedure_id} wd=${r.weekday}`);

  // 9) Verificar se algum slot DEMO referencia professional MED (não deveria)
  const medInDemo = demoSlots.filter(s => medIds.includes(s.professional_id as string));
  console.log("\nDEMO slots com professional MED:", medInDemo.length);
  // slots WA_AKG com professional MED?
  const waMed = waSlots.filter(s => medIds.includes(s.professional_id as string));
  console.log("WA_AKG slots com professional MED:", waMed.length);
}
main().catch(e => { console.error("ERR", e); process.exit(1); });
