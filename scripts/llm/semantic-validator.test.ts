import { test } from "node:test";
import assert from "node:assert/strict";
import { validateKnowledgeAnswerSemantically } from "../../src/lib/knowledge/semantic-validator";
import { generateClinicReply } from "../../src/lib/llm/service";
import type { KnowledgeSource } from "../../src/lib/knowledge/rag";

process.env.LLM_ENABLED = "true";

const src = (title: string, content: string, version = 1): KnowledgeSource => ({
  document_id: title, version, title, source: "base", content, similarity: 0.8,
});

const CONVENIO = src("CONVÊNIO / PLANO DE SAUDE ACEITO", "UNIMEDE \nBRADESCO SAÚDE\nGEAP");
const PRECO = src("VALOR DE EXAMES", "PH METRIA 01 CANAL = R$ 900,00\nPH METRIA 02 CANAIS = R$1.000,00\nIMPENDANCIOPHMETRIA DE 24H = R$1.650,00");
const PREPARO = src("PREPARO PH METRIA", "Jejum de 8 horas antes do exame. Suspender medicação conforme orientação médica.");

function verdictFetch(verdict: unknown, ok = true) {
  return (async () => ({
    ok,
    json: async () => ({
      status: "completed",
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: typeof verdict === "string" ? verdict : JSON.stringify(verdict) }] }],
    }),
  })) as unknown as typeof fetch;
}

const approved = (usedSources: number[] = [1], reason = "ok") =>
  verdictFetch({ verdict: "approved", usedSources, unsupportedClaims: [], reason });

// ---------- validateKnowledgeAnswerSemantically ----------

test("semântico: approved do LLM + fontes válidas + medidas cobertas → approved", async () => {
  const r = await validateKnowledgeAnswerSemantically({
    question: "Quanto custa pHmetria de dois canais?",
    answer: "A pHmetria de dois canais custa R$ 1.000,00 [1].",
    sources: [PRECO],
    fetcher: approved(),
    apiKey: "k", model: "m",
  });
  assert.equal(r.outcome, "approved");
  assert.equal(r.deterministicOk, true);
});

test("semântico: veredito rejected do LLM é respeitado", async () => {
  const r = await validateKnowledgeAnswerSemantically({
    question: "planos?", answer: "Atendemos tudo [1].", sources: [CONVENIO],
    fetcher: verdictFetch({ verdict: "rejected", usedSources: [1], unsupportedClaims: ["tudo"], reason: "inventado" }),
    apiKey: "k", model: "m",
  });
  assert.equal(r.outcome, "rejected");
});

test("semântico: insufficient_evidence não aprova", async () => {
  const r = await validateKnowledgeAnswerSemantically({
    question: "endereço?", answer: "Fica na rua X [1].", sources: [CONVENIO],
    fetcher: verdictFetch({ verdict: "insufficient_evidence", usedSources: [], unsupportedClaims: [], reason: "sem fonte" }),
    apiKey: "k", model: "m",
  });
  assert.equal(r.outcome, "insufficient_evidence");
});

test("semântico: LLM approved com fonte inexistente é rejeitado deterministicamente", async () => {
  const r = await validateKnowledgeAnswerSemantically({
    question: "q", answer: "texto [9].", sources: [CONVENIO],
    fetcher: approved([9]),
    apiKey: "k", model: "m",
  });
  assert.equal(r.outcome, "rejected");
  assert.equal(r.deterministicOk, false);
});

test("semântico: LLM approved mas resposta inventa preço → rejeitado pela auditoria", async () => {
  const r = await validateKnowledgeAnswerSemantically({
    question: "valor da phmetria?", answer: "A phmetria custa R$ 500,00 [1].", sources: [PRECO],
    fetcher: approved([1]),
    apiKey: "k", model: "m",
  });
  assert.equal(r.outcome, "rejected");
});

test("semântico: citação [N] fora das usedSources declaradas → rejeitado", async () => {
  const r = await validateKnowledgeAnswerSemantically({
    question: "q", answer: "A [1] e também B [2].", sources: [CONVENIO, PRECO],
    fetcher: approved([1]),
    apiKey: "k", model: "m",
  });
  assert.equal(r.outcome, "rejected");
});

test("semântico: preparo com dosagem divergente é rejeitado mesmo com approved", async () => {
  const r = await validateKnowledgeAnswerSemantically({
    question: "preparo da phmetria?",
    answer: "Faça jejum de 12 horas e suspenda a medicação por 3 dias. [1]",
    sources: [PREPARO],
    fetcher: approved([1]),
    apiKey: "k", model: "m",
  });
  // 12h ≠ 8h e "3 dias" não existe na fonte → auditoria reprova.
  assert.equal(r.outcome, "rejected");
});

test("semântico: falhas do segundo LLM caem em unavailable/invalid_output", async () => {
  const httpFail = await validateKnowledgeAnswerSemantically({
    question: "q", answer: "a [1].", sources: [CONVENIO],
    fetcher: verdictFetch({}, false), apiKey: "k", model: "m",
  });
  assert.equal(httpFail.outcome, "unavailable");
  const badJson = await validateKnowledgeAnswerSemantically({
    question: "q", answer: "a [1].", sources: [CONVENIO],
    fetcher: verdictFetch("não é json"), apiKey: "k", model: "m",
  });
  assert.equal(badJson.outcome, "invalid_output");
  const schemaBad = await validateKnowledgeAnswerSemantically({
    question: "q", answer: "a [1].", sources: [CONVENIO],
    fetcher: verdictFetch({ verdict: "maybe", usedSources: "all" }), apiKey: "k", model: "m",
  });
  assert.equal(schemaBad.outcome, "invalid_output");
});

// ---------- generateClinicReply: integração do caminho ----------

function twoCallFetch(replyText: string, verdict: unknown) {
  let calls = 0;
  return (async () => {
    calls += 1;
    const text = calls === 1
      ? replyText
      : (typeof verdict === "string" ? verdict : JSON.stringify(verdict));
    return {
      ok: true,
      json: async () => ({
        status: "completed",
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
      }),
    };
  }) as unknown as typeof fetch;
}

async function withLlmEnv<T>(fn: () => Promise<T>): Promise<T> {
  const prev = { e: process.env.LLM_ENABLED, k: process.env.OPENAI_API_KEY, m: process.env.OPENAI_MODEL };
  process.env.LLM_ENABLED = "true";
  process.env.OPENAI_API_KEY = "test-key";
  process.env.OPENAI_MODEL = "test-model";
  try { return await fn(); } finally {
    process.env.LLM_ENABLED = prev.e;
    process.env.OPENAI_API_KEY = prev.k;
    process.env.OPENAI_MODEL = prev.m;
  }
}

test("e2e: paráfrase institucional correta aprovada pelo validador semântico", async () => {
  await withLlmEnv(async () => {
    const paraphrase = "Os convênios atendidos são Unimed, Bradesco Saúde e GEAP. Para outros planos, a recepção confirma a cobertura. [1]";
    const r = await generateClinicReply(
      [{ role: "user", content: "Qual plano de saúde vocês aceitam?" }],
      twoCallFetch(paraphrase, { verdict: "approved", usedSources: [1], unsupportedClaims: [], reason: "ok" }),
      [CONVENIO],
      { question: "Qual plano de saúde vocês aceitam?", intentQuestion: "Qual plano de saúde vocês aceitam?" },
    );
    assert.match(r.message.content, /Unimed/);
    assert.doesNotMatch(r.message.content, /não consegui confirmar/i);
  });
});

test("e2e: resposta inventada rejeitada — fallback seguro mantido", async () => {
  await withLlmEnv(async () => {
    const invented = "A clínica aceita qualquer plano de saúde, sem exceção. [1]";
    const r = await generateClinicReply(
      [{ role: "user", content: "planos?" }],
      twoCallFetch(invented, { verdict: "rejected", usedSources: [1], unsupportedClaims: ["qualquer plano"], reason: "invenção" }),
      [CONVENIO],
      { question: "planos?", intentQuestion: "planos?" },
    );
    assert.match(r.message.content, /não consegui confirmar/i);
  });
});

test("e2e: segundo LLM indisponível → fallback seguro", async () => {
  await withLlmEnv(async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls += 1;
      if (calls === 1) {
        return { ok: true, json: async () => ({ status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Atendemos vários convênios. [1]" }] }] }) };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const r = await generateClinicReply(
      [{ role: "user", content: "planos?" }],
      fetcher,
      [CONVENIO],
      { question: "planos?", intentQuestion: "planos?" },
    );
    assert.match(r.message.content, /não consegui confirmar/i);
  });
});
