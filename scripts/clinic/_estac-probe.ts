import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge, directPriceExcerptAnswer, directPriceAnswer, directKnowledgeAnswer } from "../../src/lib/knowledge/rag";
import { analyzePatientMessage } from "../../src/lib/clinic/intent-engine";
import { isInformationalIntent, isSideQuestion } from "../../src/lib/clinic/conversation-style";
import { interpretClinicMessage } from "../../src/lib/llm/interpret";

const questions = [
  "Estacionamento",
  "Tem onde deixar o carro na clínica? Quanto custa?",
  "Tem onde deixar o carro?",
  "Quanto custa deixar o veículo?",
];

async function main() {
  for (const q of questions) {
    const a = analyzePatientMessage(q);
    const sem = await interpretClinicMessage({ message: q, knownEntities: [], conversationContext: [] }).catch(() => null);
    const raw = await retrieveKnowledge(q);
    console.log("=== Q: " + q);
    console.log("  intent: kind=" + a.kind + " service=" + a.service + " infoTopic=" + a.infoTopic + " | info=" + isInformationalIntent(q) + " side=" + isSideQuestion(q));
    console.log("  sem: " + JSON.stringify(sem));
    console.log("  raw[" + raw.length + "]:");
    for (const s of raw.slice(0, 6)) {
      console.log();
    }
    const sel = selectRelevantKnowledge(q, raw, q);
    const direct = sel.length ? (directPriceExcerptAnswer(q, sel) ?? directPriceAnswer(q, sel) ?? directKnowledgeAnswer(q, sel)) : null;
    console.log("  sel[" + sel.length + "] direct: " + (direct ? direct.slice(0, 160).replace(/\n/g, " ") : "(LLM)"));
    await new Promise(r => setTimeout(r, 500));
  }
}
main();
