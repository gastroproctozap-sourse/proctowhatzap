import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge, directKnowledgeAnswer } from "../../src/lib/knowledge/rag";

async function main() {
  const q = "Qual plano de saúde vocês aceitam?";
  const raw = await retrieveKnowledge(q);
  const sel = selectRelevantKnowledge(q, raw, q);
  for (const s of sel) {
    console.log("=== " + s.title + " sim=" + s.similarity?.toFixed(3) + " ===");
    console.log(s.content.slice(0, 1200));
    console.log("---");
  }
  console.log("directKnowledgeAnswer:", JSON.stringify(directKnowledgeAnswer(q, sel)?.slice(0, 200)));
}
main();
