// Inventário PREPARATÓRIO para eliminação do legado PROF — SOMENTE LEITURA.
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
  const profCatalog = await all(`clinic_catalog_items?kind=eq.PROFESSIONAL&select=id,source,source_id,name,active`);
  const profIds = profCatalog.filter(i => !(i.source_id as string).startsWith("MED:")).map(i => i.id as string);
  const medIds = profCatalog.filter(i => (i.source_id as string).startsWith("MED:")).map(i => i.id as string);
  console.log("== CATALOG PROFESSIONAL ==");
  for (const p of profCatalog) console.log(` ${(p.source_id as string).padEnd(14)} ${p.active ? "ativo " : "INATIVO"} ${p.name}  [${p.id}]`);
  console.log(`MED (preservar): ${medIds.length} | LEGADO (candidatos): ${profIds.length}`);

  const profSpec = await all(`clinic_catalog_items?kind=eq.SPECIALTY&source_id=like.PROFSPEC:*&select=id,source_id,name,active`);
  console.log("\n== CATALOG SPECIALTY PROFSPEC ==", profSpec.length);
  for (const s of profSpec) console.log(` ${s.source_id} ${s.name} [${s.id}]`);

  const waagk = await all(`clinic_catalog_items?source=eq.WA_AKG&select=id,kind,source_id,name,active`);
  console.log("\n== CATALOG WA_AKG ==", waagk.length);
  for (const w of waagk) console.log(` ${w.kind} ${w.source_id} ${w.name} [${w.id}]`);

  const linkRefs = profIds.length ? await all(`clinic_catalog_items?professional_id=in.(${profIds.join(",")})&select=id,kind,source_id,name`) : [];
  console.log("\n== CATALOG itens vinculados a PROF legado ==", linkRefs.length, JSON.stringify(linkRefs));

  const demoSlots = await all(`clinic_slots?source=eq.XCLINIC_DEMO&select=id,source_slot_key,starts_at,status,professional_id,specialty_id,service`);
  const profSlots = profIds.length ? await all(`clinic_slots?professional_id=in.(${profIds.join(",")})&select=id,source,source_slot_key,starts_at,status,professional_id,specialty_id,service`) : [];
  const waagkSlots = await all(`clinic_slots?source=eq.WA_AKG&select=id,source_slot_key,starts_at,status,professional_id,specialty_id,service`);
  console.log("\n== SLOTS ==");
  console.log(`XCLINIC_DEMO total: ${demoSlots.length} | slots c/ prof legado: ${profSlots.length} | WA_AKG total: ${waagkSlots.length}`);
  const waOnProf = waagkSlots.filter(s => profIds.includes(s.professional_id as string));
  const waOnMed = waagkSlots.filter(s => medIds.includes(s.professional_id as string));
  const waOther = waagkSlots.filter(s => !profIds.includes(s.professional_id as string) && !medIds.includes(s.professional_id as string));
  console.log(`WA_AKG→PROF legado: ${waOnProf.length} | WA_AKG→MED: ${waOnMed.length} | WA_AKG→outros: ${waOther.length}`);
  for (const s of waOnProf) console.log(`  WAAGK legada: ${s.source_slot_key} ${s.starts_at} ${s.status} svc=${s.service}`);

  const byStatus: Record<string, number> = {};
  for (const s of demoSlots) byStatus[s.status as string] = (byStatus[s.status as string] || 0) + 1;
  console.log("DEMO por status:", JSON.stringify(byStatus));

  const affectedSlotIds = [...new Set([...demoSlots.map(s => s.id as string), ...profSlots.map(s => s.id as string)])];
  let clsCount = 0;
  const clsRows: Array<Record<string, unknown>> = [];
  for (let i = 0; i < affectedSlotIds.length; i += 200) {
    const chunk = affectedSlotIds.slice(i, i + 200);
    const rows = await all(`clinic_slot_classifications?slot_id=in.(${chunk.join(",")})&select=id,slot_id,classification,procedure_id`);
    clsCount += rows.length; clsRows.push(...rows);
  }
  console.log("\n== CLASSIFICATIONS em slots legados ==", clsCount);
  const clsByKind: Record<string, number> = {};
  for (const c of clsRows) clsByKind[c.classification as string] = (clsByKind[c.classification as string] || 0) + 1;
  console.log(JSON.stringify(clsByKind));

  const allReqs = await all(`clinic_appointment_requests?select=id,status,slot_id,patient_id,specialty_id,professional_id,source,created_at`);
  console.log("\n== APPOINTMENT REQUESTS total ==", allReqs.length);
  const affectedSlots = new Set(affectedSlotIds);
  const affectedSpecs = new Set(profSpec.map(s => s.id as string));
  const legacyReqs = allReqs.filter(r =>
    (r.slot_id && affectedSlots.has(r.slot_id as string)) ||
    (r.professional_id && profIds.includes(r.professional_id as string)) ||
    (r.specialty_id && affectedSpecs.has(r.specialty_id as string)));
  console.log("requests ligadas ao legado:", legacyReqs.length);
  for (const r of legacyReqs) console.log(`  ${r.id} status=${r.status} source=${r.source} slot=${r.slot_id} prof=${r.professional_id} spec=${r.specialty_id} patient=${r.patient_id}`);
  const reqByStatus: Record<string, number> = {};
  for (const r of allReqs) reqByStatus[r.status as string] = (reqByStatus[r.status as string] || 0) + 1;
  console.log("requests por status (todas):", JSON.stringify(reqByStatus));

  const appointments = await all(`clinic_appointments?select=id,slot_id,patient_id,status,source`).catch(() => [] as Array<Record<string, unknown>>);
  console.log("\n== CLINIC_APPOINTMENTS ==", appointments.length);
  const legacyAppts = appointments.filter(a => a.slot_id && affectedSlots.has(a.slot_id as string));
  console.log("appointments em slots legados:", legacyAppts.length, JSON.stringify(legacyAppts.map(a => ({ id: a.id, status: a.status }))));

  const legacyPatientIds = new Set(legacyReqs.map(r => r.patient_id).filter(Boolean) as string[]);
  for (const a of legacyAppts) if (a.patient_id) legacyPatientIds.add(a.patient_id as string);
  console.log("\n== PATIENTS referenciados pelo legado ==", legacyPatientIds.size, [...legacyPatientIds].join(", "));

  const rules = await all(`clinic_schedule_rules?select=id,professional_id,active,classification,procedure_id`);
  console.log("\n== SCHEDULE RULES ==", rules.length);
  for (const r of rules) console.log(` ${r.id} prof=${r.professional_id} active=${r.active} ${r.classification} proc=${r.procedure_id}`);

  // specialties referenciadas por slots DEMO (PROFSPEC vs ESPEC)
  const specIds = [...new Set(demoSlots.map(s => s.specialty_id).filter(Boolean) as string[])];
  console.log("\n== SPECIALTY ids referenciados por slots DEMO ==", specIds.length);
  if (specIds.length) {
    const specs = await all(`clinic_catalog_items?id=in.(${specIds.join(",")})&select=id,kind,source_id,name`);
    for (const s of specs) console.log(` ${s.source_id} ${s.name} [${s.id}]`);
  }
}
main().catch(e => { console.error("ERR", e); process.exit(1); });
