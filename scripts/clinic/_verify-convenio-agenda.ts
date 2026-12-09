import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
async function main() {
  const { listExamCatalog, listExamSlots, listExamProfessionals, matchExamProfessional } = await import("../../src/lib/clinic/exam-agenda");
  const msg = "quero marcar uma colonoscopia com o dr acacio pelo convenio unimed";
  const catalog = await listExamCatalog();
  const match = catalog.find(c => /colonoscopia/i.test(c.name));
  const professionals = await listExamProfessionals();
  const prof = matchExamProfessional(msg, professionals);
  console.log("EXAME:", match?.name ?? null, "| PROF:", prof?.name ?? null);
  if (!match) { console.log("sem exame"); return; }
  const slots = await listExamSlots(match.id, 8, prof?.id ?? undefined);
  console.log("SLOTS (filtrado por profissional):", slots.length);
  for (const s of slots) console.log(" ", s.startsAt, "->", s.professionalName, s.source ?? "");
  const all = await listExamSlots(match.id, 8);
  console.log("SLOTS (sem filtro):", all.length);
  for (const s of all.slice(0, 10)) console.log(" ", s.startsAt, "->", s.professionalName);
}
main();
