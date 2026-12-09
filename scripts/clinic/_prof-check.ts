import { listExamCatalog } from "../../src/lib/clinic/exam-agenda";
import { defaultConsultationDeps } from "../../src/lib/clinic/consultation-agenda";
import { listScheduleRules, materializeScheduleDay } from "../../src/lib/clinic/slot-agenda";
import { listOriginProfessionals } from "../../src/lib/clinic/agenda-store";

async function main() {
  const profs = await listOriginProfessionals();
  console.log("MED professionals:", profs.map(p => p.name + " (" + p.source_id + ")").join(" | "));
  console.log("exam catalog:", JSON.stringify(await listExamCatalog()));
  const deps = defaultConsultationDeps();
  if (deps) console.log("consult specialties:", JSON.stringify(await deps.listSpecialties()));
  console.log("active rules:", (await listScheduleRules({ activeOnly: true })).length);
  console.log("materialize 14/12:", JSON.stringify(await materializeScheduleDay("2026-12-14")));
}
main().catch(e => { console.error("ERR", e); process.exit(1); });
