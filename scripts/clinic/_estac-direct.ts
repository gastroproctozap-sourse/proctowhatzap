import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge, directPriceExcerptAnswer, directPriceAnswer, directKnowledgeAnswer, mergeKnowledgeSources } from "../../src/lib/knowledge/rag";

async function main() {
  const msg = "Tem onde deixar o carro na clínica? Quanto custa?";
  const variants = [
    ["limpo", msg],
    ["ctx consulta", msg + "\nContexto: o paciente pergunta o preço da consulta de gastroenterologia"],
    ["ctx exame", msg + "\nContexto: item citado: \"phmetria\""],
    ["ctx genérico", msg + "\nContexto: contexto do atendimento: fluxo de consultas ativo, especialidade gastroenterologia"],
  ];
  for (const [label, q] of variants) {
    const raw = await retrieveKnowledge(msg);
    const sel = selectRelevantKnowledge(q, raw, msg);
    const direct = sel.length ? (directPriceExcerptAnswer(q, sel) ?? directPriceAnswer(q, sel) ?? directKnowledgeAnswer(q, sel)) : null;
    console.log("=== " + label + " sel=" + sel.map(s => s.title).join(" | "));
    console.log("  direct: " + (direct ? direct.slice(0, 200).replace(/\n/g, " ") : "(LLM)"));
    await new Promise(r => setTimeout(r, 300));
  }
}
main();
