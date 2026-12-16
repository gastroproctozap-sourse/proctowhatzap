import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import { INSTITUTIONAL_PRESENTATION_TAG } from "../../src/lib/clinic/message-templates";
import type { KnowledgeSource } from "../../src/lib/knowledge/rag";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";

// Apresentação institucional após respostas de preço — o bloco entra
// somente quando a pergunta é sobre valor E a resposta trouxe R$,
// nunca repete na mesma conversa e preserva citações e o fluxo.

const CLINIC = "institutional-presentation-test";
const OWNER = "inst-owner";

type StoredMessage = { role: string; content: string; request_id?: string; sources?: unknown[]; created_at?: string };

const PRICE_SOURCE: KnowledgeSource = {
  document_id: "doc-price",
  version: 1,
  title: "VALOR DE EXAMES",
  source: "tabela aprovada",
  content: "Manometria Anorretal particular: R$ 1.650,00.\nColonoscopia particular: R$ 2.100,00.",
  similarity: 0.9,
};

function fakeDeps() {
  const conversations = new Map<string, { messages: StoredMessage[]; version: number }>();
  const deps = {
    ...attendanceDependencies,
    clinicId: () => CLINIC,
    getConversation: async (ownerId: string, conversationId: string, allowNew = false) => {
      const key = `${ownerId}:${conversationId}`;
      let saved = conversations.get(key);
      if (!saved) {
        if (!allowNew) throw new Error("not found");
        saved = { messages: [], version: 0 };
        conversations.set(key, saved);
      }
      return { conversation: { id: conversationId, version: saved.version }, messages: saved.messages };
    },
    commitTurn: async (ownerId: string, conversationId: string, requestId: string, expectedVersion: number, question: string, answer: string, sources: unknown[]) => {
      const key = `${ownerId}:${conversationId}`;
      const saved = conversations.get(key)!;
      const now = new Date().toISOString();
      saved.messages.push({ role: "user", content: question, request_id: requestId, created_at: now });
      saved.messages.push({ role: "assistant", content: answer, request_id: requestId, sources, created_at: now });
      saved.version++;
      return { conversationId, message: { role: "assistant" as const, content: answer }, sources };
    },
    lookup: async () => ({ outcome: "not_found" as const }),
    availability: async () => ({}),
    retrieveKnowledge: async () => [PRICE_SOURCE],
    generateClinicReply: async (_ctx: unknown, _f: unknown, _s: unknown, opts?: { question?: string }) => {
      const q = (opts?.question ?? "").toLowerCase();
      const priceish = /valor|preco|preço|custa|desconto|inclui|quanto/.test(q);
      if (!priceish) return { message: { role: "assistant" as const, content: "O preparo exige jejum de 8 horas [1]." } };
      return {
        message: {
          role: "assistant" as const,
          content: q.includes("colonoscopia")
            ? "O valor da Colonoscopia é R$ 2.100,00 [1]."
            : "O valor da Manometria Anorretal é R$ 1.650,00 [1].",
        },
      };
    },
    clinicQuery: async () => ({}),
    consultationAgenda: null,
    examAgenda: null,
  } as unknown as typeof attendanceDependencies;
  return { deps };
}

const flowStates = getFlowStateStore();
const flowKey = (conversationId: string) => `${CLINIC}:${OWNER}:${conversationId}`;

let seq = 0;
const nextRequest = () => `req-inst-${++seq}`;
const send = (conv: string, message: string, deps: typeof attendanceDependencies) =>
  attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message }, deps);

const countTag = (text: string) => text.split(INSTITUTIONAL_PRESENTATION_TAG).length - 1;

test("pergunta direta de preço recebe valor + apresentação institucional", async () => {
  const { deps } = fakeDeps();
  const r = await send("conv-p1", "quanto custa a manometria?", deps);
  assert.match(r.message.content, /R\$\s?1\.650,00/);
  assert.match(r.message.content, /\[1\]/);
  assert.equal(countTag(r.message.content), 1);
  assert.match(r.message.content, /endoscopia e colonoscopia/i);
  assert.doesNotMatch(r.message.content, /https?:\/\//);
});

test("ordem da resposta de preço: apresentação → pergunta de continuidade → valor por último", async () => {
  const { deps } = fakeDeps();
  const r = await send("conv-p1b", "qual o valor da manometria?", deps);
  const tagIdx = r.message.content.indexOf(INSTITUTIONAL_PRESENTATION_TAG);
  const priceIdx = r.message.content.indexOf("R$ 1.650,00");
  assert.ok(tagIdx > -1 && priceIdx > -1);
  assert.ok(tagIdx < priceIdx, "apresentação institucional deve vir antes do preço");
  // A pergunta de continuidade está no fim do bloco institucional.
  const between = r.message.content.slice(tagIdx, priceIdx);
  assert.match(between, /prosseguir com o agendamento|mais informa/i);
  // O valor é a última informação principal — a citação fica junto ao preço.
  const tail = r.message.content.slice(priceIdx);
  assert.match(tail, /R\$\s?1\.650,00\s*\[1\]/);
  assert.ok(!/R\$/.test(r.message.content.slice(priceIdx + 1)), "não pode haver outro preço depois");
});

test("'tem algum desconto?' também é pergunta de preço", async () => {
  const { deps } = fakeDeps();
  const r = await send("conv-p2", "tem algum desconto?", deps);
  assert.match(r.message.content, /R\$\s?1\.650,00/);
  assert.equal(countTag(r.message.content), 1);
});

test("referência ao preço anterior ('e o preço?') resolve o valor sem repetir o bloco", async () => {
  const { deps } = fakeDeps();
  await send("conv-p3", "quanto custa a manometria?", deps);
  const r = await send("conv-p3", "e o preço?", deps);
  // A anáfora resolve o preço, mas a apresentação já foi exibida na
  // primeira resposta de preço — não se repete na mesma conversa.
  assert.match(r.message.content, /R\$\s?1\.650,00/);
  assert.equal(countTag(r.message.content), 0);
});

test("pergunta de preparo NÃO recebe a apresentação", async () => {
  const { deps } = fakeDeps();
  const r = await send("conv-p4", "qual o preparo da manometria?", deps);
  assert.equal(countTag(r.message.content), 0);
});

test("pergunta de disponibilidade NÃO recebe a apresentação", async () => {
  const { deps } = fakeDeps();
  const r = await send("conv-p5", "tem horário amanhã?", deps);
  assert.equal(countTag(r.message.content), 0);
});

test("não repete a apresentação para o MESMO preço na mesma conversa", async () => {
  const { deps } = fakeDeps();
  const r1 = await send("conv-p6", "quanto custa a manometria?", deps);
  assert.equal(countTag(r1.message.content), 1);
  const r2 = await send("conv-p6", "e a manometria, quanto fica?", deps);
  assert.match(r2.message.content, /R\$\s?1\.650,00/);
  assert.equal(countTag(r2.message.content), 0, "mesmo valor já apresentado não repete o bloco");
});

test("preço de item DIFERENTE exibe a apresentação novamente", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-p6b";
  await send(conv, "quanto custa a manometria?", deps);
  const r2 = await send(conv, "e a colonoscopia, quanto custa?", deps);
  assert.match(r2.message.content, /R\$\s?2\.100,00/);
  assert.equal(countTag(r2.message.content), 1, "valor diferente é uma apresentação nova");
});

test("continuidade: pergunta de preço durante fluxo de exames preserva o estado", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-p7";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 3,
    data: { examProcedureId: "p-man", examType: "Manometria Anorretal", awaitingModality: true },
  } as ConversationFlowState);
  const r = await send(conv, "quanto custa?", deps);
  assert.match(r.message.content, /R\$\s?1\.650,00/);
  assert.equal(countTag(r.message.content), 1);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.activeFlow, "exams");
  assert.equal(saved?.data.examProcedureId, "p-man");
  // O agendamento continua normalmente depois da pergunta de preço.
  const r2 = await send(conv, "particular", deps);
  assert.doesNotMatch(r2.message.content, /CONHEÇA A PROCTO GASTRO/);
});
