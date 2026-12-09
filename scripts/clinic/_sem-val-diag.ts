import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge, hasValidKnowledgeCitations, type KnowledgeSource } from "../../src/lib/knowledge/rag";

// ETAPA 1 — casos em que o validador determinístico rejeita respostas
// corretas/fundamentadas (reproduzível, sem LLM).
const cases: Array<{ q: string; answer: string }> = [
  {
    q: "Qual plano de saúde vocês aceitam?",
    // Resposta parafraseada correta — semanticamente equivalente à fonte.
    answer: "Os convênios atendidos são Unimed, Bradesco Saúde e GEAP. Para outros planos, a recepção confirma a cobertura. [1]",
  },
  {
    q: "Vocês aceitam um plano não cadastrado?",
    // Negaçao fundamentada na lista — correta, mas "cadastrado" não consta na fonte.
    answer: "Os convênios cadastrados são Unimed, Bradesco Saúde e GEAP. Um plano fora dessa lista precisa ser confirmado com a recepção. [1]",
  },
  {
    q: "Quanto custa pHmetria?",
    // Preço correto porém reformatado (não é a frase literal da tabela).
    answer: "A pHmetria de um canal custa R$ 900,00 e a de dois canais R$ 1.000,00. [1]",
  },
];

async function main() {
  for (const c of cases) {
    const raw = await retrieveKnowledge(c.q);
    const sel = selectRelevantKnowledge(c.q, raw, c.q);
    const ok = hasValidKnowledgeCitations(c.answer, sel, c.q);
    console.log("Q: " + c.q);
    console.log("   fontes: " + sel.map(s => s.title).join(" | "));
    console.log("   deterministico: " + (ok ? "APROVA" : "REJEITA") + "  → " + (ok ? "resposta enviada" : "FALLBACK"));
    await new Promise(r => setTimeout(r, 300));
  }
}
main();
