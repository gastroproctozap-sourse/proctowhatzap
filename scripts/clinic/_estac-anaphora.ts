import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge, directPriceExcerptAnswer, directPriceAnswer, directKnowledgeAnswer } from "../../src/lib/knowledge/rag";

async function t(msg: string, ctx?: string) {
  const q = ctx ? msg + "\nContexto: " + ctx : msg;
  const raw = await retrieveKnowledge(msg);
  const sel = selectRelevantKnowledge(q, raw, msg);
  const direct = sel.length ? (directPriceExcerptAnswer(q, sel) ?? directPriceAnswer(q, sel) ?? directKnowledgeAnswer(q, sel)) : null;
  console.log("Q: " + msg + (ctx ? "  [ctx: " + ctx + "]" : ""));
  console.log("  -> " + (direct ? direct.slice(0, 160).replace(/\n/g, " ") : "(LLM)"));
}
async function main() {
  await t("Quanto custa?");
  await t("Quanto custa?", "item citado: \"phmetria\"");
  await t("e o preço?", "o paciente se refere a \"colonoscopia\"");
  await t("Quanto custa o estacionamento?");
  await t("Tem onde deixar o carro? Quanto custa?", "contexto do atendimento: fluxo de consultas ativo, especialidade gastroenterologia");
  await t("Quanto custa a consulta de gastro?", "contexto do atendimento: fluxo de exames");
}
main();
