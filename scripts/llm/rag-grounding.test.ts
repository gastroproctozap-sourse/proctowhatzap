import { test } from "node:test";
import assert from "node:assert/strict";
import { hasValidKnowledgeCitations, unsupportedKnowledgeFallback, directPriceAnswer, directKnowledgeAnswer, type KnowledgeSource } from "../../src/lib/knowledge/rag";
import { generateClinicReply } from "../../src/lib/llm/service";

const question = "Quais orientações antes da colonoscopia?";
const source: KnowledgeSource = {
  document_id: "synthetic", version: 1, title: "Colonoscopia", source: "Teste",
  content: "Não suspenda a medicação antes da colonoscopia.", similarity: 0.9,
};

test("citações exigem a frase integral da fonte, inclusive sua negação", () => {
  assert.equal(hasValidKnowledgeCitations("Não suspenda a medicação antes da colonoscopia [1].", [source], question), true);
  assert.equal(hasValidKnowledgeCitations("Suspenda a medicação antes da colonoscopia [1].", [source], question), false);
  assert.equal(hasValidKnowledgeCitations("Não suspenda a medicação antes da colonoscopia, exceto hoje [1].", [source], question), false);
  assert.equal(hasValidKnowledgeCitations("Não suspenda a medicação antes da colonoscopia [2].", [source], question), false);
  assert.equal(hasValidKnowledgeCitations("Não suspenda a medicação antes da colonoscopia [1]. Tome a medicação.", [source], question), false);
  assert.equal(hasValidKnowledgeCitations("Não encontrei informações nas fontes, mas a medicação é permitida. A recepção precisa verificar.", [source], question), false);
  const affirmative = { ...source, content: "Suspenda a medicação antes da colonoscopia." };
  assert.equal(hasValidKnowledgeCitations("Suspenda a medicação antes da colonoscopia [1].", [affirmative], question), true);
  assert.equal(hasValidKnowledgeCitations("Não suspenda a medicação antes da colonoscopia [1].", [affirmative], question), false);
  assert.equal(hasValidKnowledgeCitations("Suspenda a medicação antes da colonoscopia [1] [2].", [affirmative, source], question), false);
  assert.equal(hasValidKnowledgeCitations("Colonoscopia [1].", [source], question), false);
});

test("o trecho completo deve acompanhar a condição clínica na ordem original", () => {
  const conditional = { ...source, content: "Apenas para pacientes adultos. Não faça jejum antes da colonoscopia." };
  assert.equal(hasValidKnowledgeCitations("Não faça jejum antes da colonoscopia [1].", [conditional], question), false);
  assert.equal(hasValidKnowledgeCitations("Apenas para pacientes adultos [1]. Não faça jejum antes da colonoscopia [1].", [conditional], question), true);
  assert.equal(hasValidKnowledgeCitations("Não faça jejum antes da colonoscopia [1]. Apenas para pacientes adultos [1].", [conditional], question), false);
  assert.equal(hasValidKnowledgeCitations("Apenas para pacientes adultos [1]. Não faça jejum antes da colonoscopia [1]. Apenas para pacientes adultos [1].", [conditional], question), false);
  assert.equal(hasValidKnowledgeCitations("Apenas para pacientes adultos [1]\nNão faça jejum antes da colonoscopia [1].", [conditional], question), false);
  assert.equal(hasValidKnowledgeCitations("Apenas para pacientes adultos. Não faça jejum antes da colonoscopia [1].", [conditional], question), false);
  const trailingCondition = { ...source, content: "Não faça jejum antes da colonoscopia. Apenas para pacientes adultos." };
  assert.equal(hasValidKnowledgeCitations("Não faça jejum antes da colonoscopia [1].", [trailingCondition], question), false);
  assert.equal(hasValidKnowledgeCitations("Não faça jejum antes da colonoscopia [1] [2].", [conditional, trailingCondition], question), false);
  assert.equal(hasValidKnowledgeCitations("Apenas para pacientes adultos [1]. Não faça jejum antes da colonoscopia [2].", [conditional, conditional], question), false);
  assert.equal(hasValidKnowledgeCitations("Apenas para pacientes adultos [1] [2]. Não faça jejum antes da colonoscopia [1] [2].", [conditional, conditional], question), true);
});

test("serviço preserva frase apoiada e encaminha inversão de negação", async t => {
  const originalEnabled = process.env.LLM_ENABLED;
  const originalModel = process.env.OPENAI_MODEL;
  const originalKey = process.env.OPENAI_API_KEY;
  t.after(() => {
    for (const [key, value] of Object.entries({ LLM_ENABLED: originalEnabled, OPENAI_MODEL: originalModel, OPENAI_API_KEY: originalKey })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  process.env.LLM_ENABLED = "true";
  process.env.OPENAI_MODEL = "fixture";
  process.env.OPENAI_API_KEY = "fixture";
  for (const [text, expected] of [
    ["Não suspenda a medicação antes da colonoscopia [1].", "Não suspenda a medicação antes da colonoscopia [1]."],
    ["Suspenda a medicação antes da colonoscopia [1].", unsupportedKnowledgeFallback()],
  ]) {
    const reply = await generateClinicReply([{ role: "user", content: question }], async () => Response.json({
      status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
    }), [source]);
    assert.equal(reply.message.content, expected);
  }
  const conditional = { ...source, content: "Apenas para pacientes adultos. Não faça jejum antes da colonoscopia." };
  for (const [text, expected] of [
    ["Não faça jejum antes da colonoscopia [1].", unsupportedKnowledgeFallback()],
    ["Apenas para pacientes adultos [1]. Não faça jejum antes da colonoscopia [1].", "Apenas para pacientes adultos [1]. Não faça jejum antes da colonoscopia [1]."],
  ]) {
    const reply = await generateClinicReply([{ role: "user", content: question }], async () => Response.json({
      status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
    }), [conditional]);
    assert.equal(reply.message.content, expected);
  }
});

test("resposta direta de preço usa só fonte inequívoca", () => {
  const price: KnowledgeSource = {
    document_id: "p1", version: 2, title: "PREÇO Gastroenterologia", source: "FINANCEIRO",
    content: "A consulta de gastroenterologia custa R$ 450,00.", similarity: 0.7,
  };
  const other: KnowledgeSource = {
    document_id: "o1", version: 1, title: "Orientações após exame", source: "CLINICA",
    content: "Jejum de 8 horas antes do exame.", similarity: 0.5,
  };
  // Fonte única com preço + assunto correspondente → resposta literal.
  assert.equal(
    directPriceAnswer("quanto tá o gastro?", [price, other]),
    "A consulta de gastroenterologia custa R$ 450,00 [1].",
  );
  // Duas fontes com preço → ambíguo.
  const price2 = { ...price, document_id: "p2", title: "PREÇO Cardiologia", content: "A consulta de cardiologia custa R$ 380,00." };
  assert.equal(directPriceAnswer("quanto custa a consulta?", [price, price2]), null);
  // Documento com valores distintos → ambíguo.
  const multi = { ...price, content: "Consulta R$ 450,00. Retorno R$ 200,00." };
  assert.equal(directPriceAnswer("quanto custa a consulta de gastro?", [multi]), null);
  // Assunto sem correspondência na fonte → não extrai.
  assert.equal(directPriceAnswer("quanto custa o exame de sangue?", [price]), null);
  // Sem intenção de preço → não extrai.
  assert.equal(directPriceAnswer("qual o preparo do exame?", [price]), null);
  // Fonte sem preço → null.
  assert.equal(directPriceAnswer("quanto custa a consulta de gastro?", [other]), null);
});

test("resposta direta por fonte inequívoca usa conteúdo aprovado verbatim", () => {
  const prep: KnowledgeSource = {
    document_id: "ph", version: 1, title: "PREPARO DE EXAME: PH METRIA", source: "CLINICA",
    content: "Jejum de 5 horas antes do exame. Suspenda medicamentos conforme orientação médica.", similarity: 0.6,
  };
  const other: KnowledgeSource = {
    document_id: "o", version: 1, title: "Orientações após exame", source: "CLINICA",
    content: "Jejum de 8 horas antes do exame.", similarity: 0.4,
  };
  // Termo distintivo ("phmetria" casa com "PH METRIA") em uma só fonte → verbatim.
  const answer = directKnowledgeAnswer("preparo da ph metria", [prep, other]);
  assert.ok(answer?.includes("Jejum de 5 horas"));
  assert.ok(answer?.includes("[1]"));
  // Termo presente em duas fontes → ambíguo → null.
  assert.equal(directKnowledgeAnswer("como funciona o jejum", [prep, other]), null);
  // Sem termo distintivo → null.
  assert.equal(directKnowledgeAnswer("bom dia", [prep]), null);
});
