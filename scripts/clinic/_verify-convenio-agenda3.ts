import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
async function main() {
  const { listExamCatalog, listExamSlots, listExamProfessionals, matchExamProfessional, matchExamProcedure } = await import("../../src/lib/clinic/exam-agenda");
  const catalog = await listExamCatalog();
  const professionals = await listExamProfessionals();
  console.log("PROFISSIONAIS:", professionals.map(p => p.name).join(" | "));
  for (const c of catalog) {
    const all = await listExamSlots(c.id, 8);
    console.log(`\nEXAME ${c.name}: ${all.length} slots sem filtro`);
    for (const s of all) console.log("  ", s.startsAt, "->", s.professionalName);
    for (const p of professionals) {
      const f = await listExamSlots(c.id, 8, p.id);
      if (f.length) console.log(`  filtrado ${p.name}: ${f.length}`);
    }
  }
  const msg = "quero marcar uma endoscopia com o dr acacio pelo convenio unimed";
  const m = matchExamProcedure(msg, catalog);
  const prof = matchExamProfessional(msg, professionals);
  console.log("\nSIM msg:", m?.name ?? null, "/", prof?.name ?? null);
  if (m) {
    const slots = await listExamSlots(m.id, 8, prof?.id ?? undefined);
    console.log("SLOTS filtro prof:", slots.length, slots[0]?.startsAt ?? "");
  }
}
main();
