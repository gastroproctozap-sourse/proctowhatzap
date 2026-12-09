import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
async function main() {
  const { listExamCatalog, listExamSlots } = await import("../../src/lib/clinic/exam-agenda");
  const catalog = await listExamCatalog();
  console.log("CATALOGO:", JSON.stringify(catalog));
  const colon = catalog.find(c => /colonoscopia/i.test(c.name));
  if (!colon) { console.log("sem colonoscopia"); return; }
  const slots = await listExamSlots(colon.id, 20);
  console.log("SLOTS Colonoscopia:", slots.length);
  for (const s of slots) console.log(s.id.slice(0, 8), s.startsAt, "->", s.professionalName);
  const ids = slots.map(s => s.id);
  console.log("ids duplicados:", ids.filter((v, i) => ids.indexOf(v) !== i));
}
main();
