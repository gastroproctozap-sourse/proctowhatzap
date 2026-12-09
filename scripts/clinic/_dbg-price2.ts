import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge, directPriceExcerptAnswer, directPriceAnswer, directKnowledgeAnswer } from "../../src/lib/knowledge/rag";
async function main() {
  const q = "quanto custa uma consulta particular";
  const sel = selectRelevantKnowledge(q, await retrieveKnowledge(q), q);
  console.log("EXCERPT:", JSON.stringify(directPriceExcerptAnswer(q, sel)?.slice(0,200)));
  console.log("PRICE  :", JSON.stringify(directPriceAnswer(q, sel)?.slice(0,200)));
  console.log("KNOW   :", JSON.stringify(directKnowledgeAnswer(q, sel)?.slice(0,120)));
}
main();
