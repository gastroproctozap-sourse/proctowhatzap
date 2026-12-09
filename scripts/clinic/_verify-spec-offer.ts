import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

async function main() {
  const ca = await import("../../src/lib/clinic/consultation-agenda");
  const deps = ca.defaultConsultationDeps();
  if (!deps) { console.log("sem deps"); return; }

  const specs = await deps.listSpecialties();
  console.log("== SPECIALTIES ofertadas ==");
  for (const s of specs) console.log(` ${s.name} (${s.id.slice(0, 8)})`);

  for (const name of ["PROCTOLOGISTA", "GASTROENTEROLOGISTA", "CIRURGIAO GERAL", "ENDOSCOPISTA"]) {
    const spec = specs.find(s => s.name === name);
    if (!spec) { console.log(`\n== ${name}: NAO ofertada ==`); continue; }
    const profs = await deps.listProfessionals(spec.id);
    console.log(`\n== ${name} -> profissionais ==`);
    for (const p of profs) console.log(` ${p.name} (${p.modality ?? "-"})`);
    const slots = await deps.listSlots({ specialtyId: spec.id, limit: 5 });
    console.log(` slots: ${slots.length}`);
    for (const s of slots.slice(0, 3)) console.log(`  ${s.startsAt} ${s.professionalName}`);
  }
}
main();
