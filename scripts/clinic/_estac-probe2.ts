import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge, directPriceExcerptAnswer, directPriceAnswer, directKnowledgeAnswer } from "../../src/lib/knowledge/rag";

async function main() {
  const q = "Tem onde deixar o carro na clínica? Quanto custa?";
  const raw = await retrieveKnowledge(q);
  console.log("RAW " + raw.length);
  raw.forEach((s: any, i: number) => {
    console.log(i, JSON.stringify({ keys: Object.keys(s), sim: s.similarity, doc: s.document_id, v: s.version, title: s.title, content: String(s.content ?? s.text ?? "").slice(0, 100) }));
  });
  const sel = selectRelevantKnowledge(q, raw, q);
  console.log("SEL " + sel.length);
  sel.forEach((s: any, i: number) => console.log("s" + i, s.title, "|", String(s.content ?? "").slice(0, 90).replace(/\n/g, " ")));
  const direct = directPriceExcerptAnswer(q, sel) ?? directPriceAnswer(q, sel) ?? directKnowledgeAnswer(q, sel);
  console.log("DIRECT: " + (direct ? direct.slice(0, 300).replace(/\n/g, " ") : "(LLM)"));
}
main();
