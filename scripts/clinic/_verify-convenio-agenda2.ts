import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
async function main() {
  const { listExamCatalog, listExamSlots, matchExamProcedure } = await import("../../src/lib/clinic/exam-agenda");
  const catalog = await listExamCatalog();
  console.log("CATALOGO:", catalog.map(c => c.name).join(" | "));
  const msg = "quero marcar uma colonoscopia com o dr acacio pelo convenio unimed";
  const m = matchExamProcedure(msg, catalog);
  console.log("MATCH:", m?.name ?? null, m?.id ?? null);
  const colon = catalog.find(c => /colon/i.test(c.name)) ?? m;
  if (!colon) return;
  const all = await listExamSlots(colon.id, 8);
  console.log("SLOTS sem filtro:", all.length);
  for (const s of all) console.log(" ", s.startsAt, "->", s.professionalName);
}
main();
