import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

import { retrieveKnowledge, selectRelevantKnowledge, directPriceAnswer, directKnowledgeAnswer, directPriceExcerptAnswer } from "../../src/lib/knowledge/rag";

async function main() {
  const questions = [
    "Por favor, me envie o preparo de esofagia",
    "preparo de esofagite",
    "preparo de endoscopia digestiva alta",
    "Qual o valor da consulta?",
    "quanto custa a consulta com gastro",
    "Qual o valor do exame de impedanciopHmetria?",
    "Quanto custa a impedância de 24 horas?",
  ];
  for (const q of questions) {
    try {
      const raw = await retrieveKnowledge(q);
      const sel = selectRelevantKnowledge(q, raw, q);
      const dp = directPriceAnswer(q, sel);
      const dk = directKnowledgeAnswer(q, sel);
      const de = directPriceExcerptAnswer(q, sel);
      console.log("\n===== " + q);
      console.log("raw=" + raw.length + " selected=" + sel.length + " excerpt=" + (de ? "YES" : "null") + " directPrice=" + (dp ? "YES" : "null") + " directKnowledge=" + (dk ? "YES" : "null"));
      sel.forEach((s, i) => {
        console.log(`\n--- [${i + 1}] sim=${(s.similarity ?? 0).toFixed(3)} doc=${s.document_id} v${s.version} "${s.title}" len=${s.content.length}`);
        console.log(s.content.slice(0, 500).replace(/\n/g, " ⏎ "));
      });
      if (de) console.log("\nDIRECT_EXCERPT>>> " + de.slice(0, 400));
      if (dp) console.log("\nDIRECT_PRICE>>> " + dp.slice(0, 300));
      if (dk) console.log("\nDIRECT_KNOWLEDGE>>> " + dk.slice(0, 300));
    } catch (e) {
      console.log("\n===== " + q + "\nERRO: " + (e as Error).message);
    }
  }
}
main();
