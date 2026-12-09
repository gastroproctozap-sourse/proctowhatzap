import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge } from "../../src/lib/knowledge/rag";
import { generateClinicReply } from "../../src/lib/llm/service";

const questions = [
  "Vocês aceitam um plano não cadastrado?",
  "Qual plano de saúde vocês aceitam?",
  "Quanto custa pHmetria de um canal?",
];

async function main() {
  for (const q of questions) {
    const raw = await retrieveKnowledge(q);
    const sel = selectRelevantKnowledge(q, raw, q);
    try {
      const r = await generateClinicReply(
        [{ role: "user", content: q }],
        fetch,
        sel,
        { question: q, intentQuestion: q, requestId: "probe-semval" },
      );
      console.log("Q: " + q);
      console.log("   → " + r.message.content.slice(0, 320).replace(/\n/g, " "));
    } catch (e) {
      console.log("Q: " + q + " ERRO: " + (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 500));
  }
}
main();
