import { listExamCatalog, listExamSlots, matchExamProcedure } from "../../src/lib/clinic/exam-agenda";
async function main() {
  const cat = await listExamCatalog();
  console.log("CATALOG", JSON.stringify(cat));
  for (const p of cat) {
    const s = await listExamSlots(p.id);
    console.log("SLOTS", p.name, s.length);
  }
  console.log("MATCH colonoscopia ->", JSON.stringify(matchExamProcedure("colonoscopia", cat)));
  console.log("MATCH endoscopia ->", JSON.stringify(matchExamProcedure("quero endoscopia", cat)));
  console.log("MATCH consulta ->", JSON.stringify(matchExamProcedure("quero consulta", cat)));
}
main().catch(e => { console.error(e); process.exit(1); });
