import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge, directPriceExcerptAnswer, directPriceAnswer, directKnowledgeAnswer } from "../../src/lib/knowledge/rag";
import { generateClinicReply } from "../../src/lib/llm/service";

const questions = [
  "Qual plano de saúde vocês aceitam?",
  "Vocês aceitam um plano não cadastrado?",
  "Quanto custa pHmetria?",
];

async function main() {
  for (const q of questions) {
    const raw = await retrieveKnowledge(q);
    const sel = selectRelevantKnowledge(q, raw, q);
    const direct = sel.length
      ? (directPriceExcerptAnswer(q, sel) ?? directPriceAnswer(q, sel) ?? directKnowledgeAnswer(q, sel))
      : null;
    console.log("Q: " + q);
    console.log("   direct: " + (direct ? direct.slice(0, 140).replace(/\n/g, " ") : "(LLM)"));
    if (!direct) {
      try {
        const r = await generateClinicReply(
          [{ role: "user", content: q }],
          fetch,
          sel,
          { question: q, intentQuestion: q },
        );
        console.log("   llm: " + r.message.content.slice(0, 300).replace(/\n/g, " "));
      } catch (e) {
        console.log("   llm ERRO: " + (e as Error).message);
      }
    }
    await new Promise(r => setTimeout(r, 400));
  }
}
main();
