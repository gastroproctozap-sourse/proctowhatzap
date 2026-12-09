import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

async function main() {
  const { defaultConsultationDeps } = await import("../../src/lib/clinic/consultation-agenda");
  const deps = defaultConsultationDeps();
  if (!deps) { console.log("deps null"); return; }
  const specs = await deps.listSpecialties();
  console.log("especialidades ofertáveis:", JSON.stringify(specs));
  const onc = specs.find(s => /oncolog/i.test(s.name));
  if (onc) {
    const profs = await deps.listProfessionals(onc.id);
    console.log("profissionais em Oncologia:", JSON.stringify(profs));
    const slots = await deps.listSlots({ specialtyId: onc.id, limit: 15 });
    console.log(`slots Oncologia: ${slots.length} (mostrando ${Math.min(5, slots.length)})`);
    for (const s of slots.slice(0, 5)) console.log(`  ${s.startsAt} — ${s.professionalName}`);
  }
}
main().catch(e => { console.error("FALHOU:", e); process.exit(1); });
