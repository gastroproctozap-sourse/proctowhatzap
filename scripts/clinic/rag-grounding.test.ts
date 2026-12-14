import { test } from "node:test";
import assert from "node:assert/strict";
import {
  directConvenioAnswer,
  directPostExamAnswer,
  distinctiveKnowledgeTerms,
  type KnowledgeSource,
} from "../../src/lib/knowledge/rag";
import { validateKnowledgeAnswerSemantically } from "../../src/lib/knowledge/semantic-validator";

// ---------- Fixtures ----------

function src(patch: Partial<KnowledgeSource> & { title: string; content: string }): KnowledgeSource {
  return {
    document_id: patch.document_id ?? `doc-${patch.title.slice(0, 8)}`,
    version: patch.version ?? 1,
    title: patch.title,
    source: patch.source ?? "teste",
    content: patch.content,
    similarity: patch.similarity ?? 0.6,
  };
}

const CONVENIO = src({
  document_id: "doc-convenio",
  title: "CONVÊNIO / PLANO DE SAÚDE ACEITO",
  content: "UNIMEDE BRADESCO SAÚDE GEAP",
});

const ENDERECO = src({
  document_id: "doc-endereco",
  title: "ENDEREÇO",
  content: "A clínica fica na Avenida Brasil, 1500, Centro, São Paulo.",
});

const PRECO = src({
  document_id: "doc-preco",
  title: "VALOR DE CONSULTAS MÉDICAS",
  content: "Consulta gastroenterologia: R$ 450,00. Retorno: R$ 150,00.",
});

// Documento de orientações pós-exame em 2 chunks com overlap de 200
// chars (mesma estrutura do splitDocument real: step 1000, tamanho 1200).
const ORIENT_SEED =
  "ALIMENTAÇÃO Nos primeiros dias após o exame, manter alimentação leve e pobre em resíduos. " +
  "Evitar: bebidas com gás, feijão, brócolis, leite e derivados nas primeiras 24 horas. " +
  "MEDICAÇÃO HABITUAL Se o médico suspendeu algum medicamento para o exame, confirmar com ele a retomada. " +
  "SINAIS DE ALERTA Procurar pronto atendimento se houver febre, sangramento intenso ou dor abdominal forte. ";
const ORIENT_PAD = Array.from({ length: 40 }, (_, i) =>
  `Recomendação ${i} de repouso relativo e hidratação adequada para o paciente. `).join("");
const ORIENT_LONG_FULL = (ORIENT_SEED + ORIENT_PAD).slice(0, 2150);
const ORIENT_CHUNK0 = ORIENT_LONG_FULL.slice(0, 1200);
const ORIENT_CHUNK1 = ORIENT_LONG_FULL.slice(1000);
const ORIENTACOES_LONG = [
  src({ document_id: "doc-orient-long", title: "Orientações após exame", content: ORIENT_CHUNK0, similarity: 0.62 }),
  src({ document_id: "doc-orient-long", title: "Orientações após exame", content: ORIENT_CHUNK1, similarity: 0.55 }),
];
const ORIENTACOES_SHORT = src({
  document_id: "doc-orient-short",
  title: "Orientações após exame",
  content: "Alimentação: dieta leve. Medicação habitual: confirmar com o médico.",
});
const LIGADURA = src({
  document_id: "doc-ligadura",
  title: "Orientações para realização dos Procedimentos de Ligadura Elástica e Dilatação do Esôfago",
  content:
    "Dieta: manter dieta líquida nas primeiras 24 horas após o procedimento. " +
    "Sinais de alerta: Em caso de febre, dor abdominal intensa ou sangramento, procurar pronto atendimento. " +
    "Como cada caso depende do que foi feito no exame, seguir as orientações específicas do médico.",
});

// ---------- distinctiveKnowledgeTerms ----------

test("distinctiveKnowledgeTerms remove genéricos, fracos e convênios", () => {
  assert.deepEqual(distinctiveKnowledgeTerms("vocês fazem exame de sangue?"), ["sangue"]);
  // convênios são termos fracos (lista única e inequívoca) — a guarda de
  // negação não se aplica; quem responde é o directConvenioAnswer.
  assert.deepEqual(distinctiveKnowledgeTerms("atende amil?"), []);
  assert.deepEqual(distinctiveKnowledgeTerms("vocês atendem unimed?"), []);
  assert.deepEqual(distinctiveKnowledgeTerms("vocês fazem pHmetria?"), ["phmetria"]);
});

// ---------- directConvenioAnswer ----------

test("directConvenioAnswer: unimed → lista verbatim", () => {
  const out = directConvenioAnswer("vocês atendem unimed?", [CONVENIO, ENDERECO]);
  assert.ok(out);
  assert.match(out, /UNIMEDE BRADESCO SAÚDE GEAP \[1\]\./);
});

test("directConvenioAnswer: amil → mesma lista (evidência, sem afirmar ausência)", () => {
  const out = directConvenioAnswer("atende amil?", [CONVENIO]);
  assert.ok(out);
  assert.match(out, /UNIMEDE BRADESCO SAÚDE GEAP/);
});

test("directConvenioAnswer: null para preço e não-convênio", () => {
  assert.equal(directConvenioAnswer("quanto custa a consulta?", [PRECO, CONVENIO]), null);
  assert.equal(directConvenioAnswer("onde fica a clínica?", [ENDERECO, CONVENIO]), null);
  assert.equal(directConvenioAnswer("bom dia", [CONVENIO]), null);
});

test("directConvenioAnswer: null sem fonte de convênio ou com docs ambíguos", () => {
  assert.equal(directConvenioAnswer("atende unimed?", [ENDERECO, PRECO]), null);
  const outroConvenio = src({ document_id: "doc-convenio-2", title: "CONVÊNIO", content: "AMIL" });
  assert.equal(directConvenioAnswer("atende amil?", [CONVENIO, outroConvenio]), null);
});

// ---------- directPostExamAnswer ----------

test("directPostExamAnswer: 'depois do exame' → orientações verbatim", () => {
  const sources = [...ORIENTACOES_LONG, ORIENTACOES_SHORT, PRECO];
  const out = directPostExamAnswer("o que fazer depois do exame?", sources);
  assert.ok(out);
  assert.match(out, /ALIMENTAÇÃO/);
  assert.match(out, /SINAIS DE ALERTA/);
  // chunks do mesmo doc são reconstruídos sem duplicar o overlap
  const first = ORIENT_CHUNK0.trimEnd();
  assert.ok(out.startsWith(first.slice(0, 60)));
  // a região de overlap (chars 1050-1150 do doc) aparece uma única vez
  const overlapZone = ORIENT_LONG_FULL.slice(1050, 1150);
  assert.equal(out.split(overlapZone).length - 1, 1, "overlap não pode duplicar texto");
  // o final do documento é alcançado — reconstrução completa
  assert.ok(out.includes(ORIENT_LONG_FULL.slice(-50).trim()));
});

test("directPostExamAnswer: dilatação → doc de ligadura vence por cobertura", () => {
  const sources = [...ORIENTACOES_LONG, LIGADURA];
  const out = directPostExamAnswer("qual a dieta depois da dilatação do esôfago?", sources);
  assert.ok(out);
  assert.match(out, /dieta líquida/);
  assert.match(out, /Sinais de alerta/);
});

test("directPostExamAnswer: null fora do escopo", () => {
  assert.equal(directPostExamAnswer("quanto custa a colonoscopia?", [PRECO, ORIENTACOES_SHORT]), null);
  assert.equal(directPostExamAnswer("bom dia", [ORIENTACOES_SHORT]), null);
  assert.equal(directPostExamAnswer("onde fica a clínica?", [ENDERECO]), null);
});

// ---------- validateKnowledgeAnswerSemantically: guarda de negação ----------

function mockFetch(verdict: object) {
  return (async () => ({
    ok: true,
    json: async () => ({
      output: [{
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify(verdict) }],
      }],
    }),
  })) as unknown as typeof fetch;
}

const validatorSources = [CONVENIO, ENDERECO, PRECO];
const validatorOpts = {
  sources: validatorSources,
  fetcher: undefined as unknown as typeof fetch,
  apiKey: "test-key",
  model: "test-model",
};

test("negação sem evidência: 'não realizamos exame de sangue' é rejeitada", async () => {
  process.env.LLM_ENABLED = "true";
  const answer = "Não realizamos exames de sangue. [1]";
  const detail = await validateKnowledgeAnswerSemantically({
    ...validatorOpts,
    question: "vocês fazem exame de sangue?",
    answer,
    fetcher: mockFetch({
      verdict: "approved",
      usedSources: [1],
      unsupportedClaims: [],
      reason: "confirma",
    }),
  });
  assert.equal(detail.outcome, "rejected");
  assert.equal(detail.deterministicOk, false);
});

test("negação com entidade coberta pela fonte pode ser aprovada", async () => {
  process.env.LLM_ENABLED = "true";
  const biopDoc = src({
    document_id: "doc-preparo",
    title: "PREPARO DE EXAME",
    content: "É necessário realizar biópsia em alguns casos durante a colonoscopia.",
  });
  const answer = "A biópsia é realizada em alguns casos durante a colonoscopia. [1]";
  const detail = await validateKnowledgeAnswerSemantically({
    ...validatorOpts,
    sources: [biopDoc],
    question: "a colonoscopia faz biópsia?",
    answer,
    fetcher: mockFetch({
      verdict: "approved",
      usedSources: [1],
      unsupportedClaims: [],
      reason: "suportado",
    }),
  });
  assert.equal(detail.outcome, "approved");
});

test("veredito insufficient_evidence e rejected passam direto", async () => {
  process.env.LLM_ENABLED = "true";
  const insufficient = await validateKnowledgeAnswerSemantically({
    ...validatorOpts,
    question: "vocês fazem exame de sangue?",
    answer: "Não sei. [1]",
    fetcher: mockFetch({ verdict: "insufficient_evidence", usedSources: [1], unsupportedClaims: [], reason: "sem fonte" }),
  });
  assert.equal(insufficient.outcome, "insufficient_evidence");
  const rejected = await validateKnowledgeAnswerSemantically({
    ...validatorOpts,
    question: "vocês fazem exame de sangue?",
    answer: "Sim, fazemos. [1]",
    fetcher: mockFetch({ verdict: "rejected", usedSources: [1], unsupportedClaims: ["inventado"], reason: "inventado" }),
  });
  assert.equal(rejected.outcome, "rejected");
});
