import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge, directPriceExcerptAnswer, directPriceAnswer, directKnowledgeAnswer } from "../../src/lib/knowledge/rag";
import { generateClinicReply } from "../../src/lib/llm/service";

const questions = [
  "Quais exames a clínica realiza?",
  "Como funciona a colonoscopia?",
  "Tem estacionamento? Quanto custa a consulta?",
  "Qual o preço do estacionamento?",
  "Quanto custa a consulta?",
  "Qual o preparo para manometria?",
  "Qual o endereço?",
  "Quais planos de saúde são aceitos?",
];

async function main() {
  for (const q of questions) {
    const raw = await retrieveKnowledge(q);
    const sel = selectRelevantKnowledge(q, raw, q);
    const direct = sel.length && (q.match(/[?？]/g)?.length ?? 0) < 2
      ? (directPriceExcerptAnswer(q, sel) ?? directPriceAnswer(q, sel) ?? directKnowledgeAnswer(q, sel))
      : null;
    console.log("=== Q: " + q);
    console.log("  fontes: " + sel.map(s => `${s.title}(${s.similarity?.toFixed(2)})`).join(" | ") || "-");
    if (direct) {
      console.log("  DIRECT: " + direct.slice(0, 200).replace(/\n/g, " "));
    } else {
      const r = await generateClinicReply([{ role: "user", content: q }], fetch, sel, { question: q, intentQuestion: q });
      console.log("  LLM: " + r.message.content.slice(0, 350).replace(/\n/g, " "));
    }
    await new Promise(r2 => setTimeout(r2, 400));
  }
}
main().catch(e => console.log("ERR " + e.message));
