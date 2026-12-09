import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge, directPriceExcerptAnswer, directPriceAnswer, directKnowledgeAnswer } from "../../src/lib/knowledge/rag";
const questions = [
  "O que a clínica Procto Gastro faz?",
  "Sobre a clínica",
  "Sobre a clínica Procto Gastro",
  "o que a clinica faz",
  "quais especialidades a clínica atende?",
  "me conta sobre a proctogastro",
  "qual o endereço?",
];
async function main() {
  for (const q of questions) {
    try {
      const raw = await retrieveKnowledge(q);
      const sel = selectRelevantKnowledge(q, raw, q);
      const direct = sel.length ? (directPriceExcerptAnswer(q, sel) ?? directPriceAnswer(q, sel) ?? directKnowledgeAnswer(q, sel)) : null;
      console.log("Q: " + q);
      console.log("   raw=" + raw.length + " sel=" + sel.length + " top=" + (sel[0]?.title ?? "-") + " [" + (sel[0]?.similarity?.toFixed(3) ?? "-") + "]");
      console.log("   resp: " + (direct ? direct.slice(0, 140).replace(/\n/g, " ") : "(LLM path)"));
    } catch (e) { console.log("Q: " + q + " ERRO " + (e as Error).message); }
    await new Promise(r => setTimeout(r, 300));
  }
}
main();
