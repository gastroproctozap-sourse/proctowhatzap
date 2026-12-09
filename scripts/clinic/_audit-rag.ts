import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge, directPriceAnswer, directKnowledgeAnswer, directPriceExcerptAnswer, type KnowledgeSource } from "../../src/lib/knowledge/rag";

const questions = [
  // convênio — título literal vs natural vs abreviação
  "quais convênios a clínica aceita?",
  "vocês atendem unimed?",
  "tem convênio? quais planos?",
  // profissional
  "quem é o médico da clínica?",
  "quais médicos atendem na proctogastro?",
  "o Dr Acácio é gastroenterologista?",
  // preços — consultas
  "quanto custa uma consulta particular?",
  "qual o valor da consulta com clínico?",
  "preço da consulta médica",
  // exames — tabela
  "quanto custa a manometria?",
  "valor da phmetria",
  "preço da endoscopia",
  // preparos
  "o que preciso fazer antes da manometria anorretal?",
  "preparo da ph metria",
  "o que comer depois da colonoscopia?",
  // pós-exame / procedimentos
  "o que fazer depois do exame?",
  "cuidados após ligadura elástica",
  "dieta depois da dilatação do esôfago",
  // erros de digitação / sinônimos
  "preparo da mnometria",
  "qual o endereco da clinica",
  "como chegar na proctogastro",
];

async function answer(q: string) {
  const raw = await retrieveKnowledge(q);
  const sel = selectRelevantKnowledge(q, raw, q);
  const direct = sel.length
    ? (directPriceExcerptAnswer(q, sel) ?? directPriceAnswer(q, sel) ?? directKnowledgeAnswer(q, sel))
    : null;
  const top = sel[0] ?? raw[0];
  return { rawN: raw.length, selN: sel.length, topTitle: top?.title ?? "-", topSim: top?.similarity?.toFixed(3) ?? "-", direct: direct ? direct.slice(0, 110).replace(/\n/g, " ") : null, docs: sel.map(s => s.title.slice(0, 30)) };
}

async function main() {
  for (const q of questions) {
    try {
      const r = await answer(q);
      console.log("Q: " + q);
      console.log("   raw=" + r.rawN + " sel=" + r.selN + " top=[" + r.topSim + "] " + r.topTitle);
      console.log("   docs: " + r.docs.join(" | "));
      console.log("   resp: " + (r.direct ?? "(LLM path)"));
    } catch (e) {
      console.log("Q: " + q + "  ERRO: " + (e as Error).message);
    }
    await new Promise(r => setTimeout(r, 300));
  }
}
main();
