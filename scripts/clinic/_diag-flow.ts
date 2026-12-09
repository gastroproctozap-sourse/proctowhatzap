import * as agenda from "../../src/lib/clinic/agenda-store";
import { defaultConsultationDeps } from "../../src/lib/clinic/consultation-agenda";

async function main() {
  const deps = defaultConsultationDeps();
  if (!deps) { console.log("deps null"); return; }
  const specs = await deps.listSpecialties();
  console.log("specialties:", specs.length, specs.map(s => s.name).join(" | "));
  for (const s of specs) {
    const profs = await deps.listProfessionals(s.id);
    console.log(`  ${s.name}: ${profs.length} profs ->`, profs.map(p => p.name).join(", "));
    if (profs[0]) {
      const slots = await deps.listSlots({ specialtyId: s.id, professionalId: profs[0].id, limit: 5 });
      console.log(`    slots ${profs[0].name}:`, slots.length, slots.map(x => x.startsAt).join(", "));
    }
  }
}
main().catch(e => { console.error("FATAL", e); process.exit(1); });
