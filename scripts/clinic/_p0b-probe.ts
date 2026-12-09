import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge, directPriceAnswer, directKnowledgeAnswer, directPriceExcerptAnswer } from "../../src/lib/knowledge/rag";
import { interpretClinicMessage } from "../../src/lib/llm/interpret";
import { analyzePatientMessage } from "../../src/lib/clinic/intent-engine";

const questions = [
  // classe 1 — preço de exame com nome real do catálogo
  "Valor do exame de pHmetria",
  "Quanto custa pHmetria?",
  "Quanto custa pHmetria de um canal?",
  "Quanto custa pHmetria de dois canais?",
  "Qual o valor da impedanciopHmetria?",
  // classe 3 — convênios
  "Qual plano de saúde vocês aceitam?",
  "Quais planos de saúde vocês aceitam?",
  "Vocês aceitam Unimed?",
  // classe 4 — consulta
  "Qual o valor da consulta?",
  "Quanto custa a consulta com determinado médico?",
];

async function rag(q: string) {
  const raw = await retrieveKnowledge(q);
  const sel = selectRelevantKnowledge(q, raw, q);
  const direct = sel.length
    ? (directPriceExcerptAnswer(q, sel) ?? directPriceAnswer(q, sel) ?? directKnowledgeAnswer(q, sel))
    : null;
  return { rawN: raw.length, selN: sel.length, docs: sel.map(s => `${s.title.slice(0, 34)}(${s.similarity?.toFixed(2)})`), direct };
}

async function main() {
  for (const q of questions) {
    const a = analyzePatientMessage(q);
    const r = await rag(q);
    const s = await interpretClinicMessage({ message: q, context: { activeFlow: null, memoryContext: null, lastAssistant: null, recentUserMessages: [], knownEntities: [] } });
    console.log("Q: " + q);
    console.log("   det: kind=" + a.kind + " topic=" + (a.infoTopic ?? "-") + " | sem: " + JSON.stringify(s));
    console.log("   sel=" + r.selN + "/" + r.rawN + " docs: " + r.docs.join(" | "));
    console.log("   resp: " + (r.direct ? r.direct.slice(0, 160).replace(/\n/g, " ") : "(LLM path)"));
    await new Promise(r2 => setTimeout(r2, 300));
  }
}
main();
