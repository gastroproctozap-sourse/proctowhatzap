import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

async function main() {
  const { defaultConsultationDeps } = await import("../../src/lib/clinic/consultation-agenda");
  const deps = defaultConsultationDeps();
  if (!deps) { console.log("deps null"); return; }
  for (const spec of await deps.listSpecialties()) {
    const profs = await deps.listProfessionals(spec.id);
    const slots = await deps.listSlots({ specialtyId: spec.id, limit: 8 });
    console.log(`=== ${spec.name} ===`);
    for (const p of profs) console.log(`  prof: ${p.name} | ${p.modality}`);
    console.log(`  slots: ${slots.length}`);
    for (const s of slots.slice(0, 4)) console.log(`   ${s.startsAt} — ${s.professionalName}`);
  }
}
main().catch(e => { console.error("FALHOU:", e); process.exit(1); });
