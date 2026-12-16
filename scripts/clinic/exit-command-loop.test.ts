import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import { ensureMenuHint, FAREWELL_REPLY, EXIT_CONFIRM_REPLY } from "../../src/lib/clinic/conversation-style";
import { INSTITUTIONAL_PRESENTATION_TAG } from "../../src/lib/clinic/message-templates";
import type { KnowledgeSource } from "../../src/lib/knowledge/rag";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";

// Regressão do loop de encerramento: "sair" → confirmação → "1" →
// despedida → "sair" não pode reabrir a confirmação. Cobre também a
// supressão da apresentação institucional em etapas de identificação/
// confirmação e a posição do preço como última informação.

const CLINIC = "exit-loop-test";
const OWNER = "exit-owner";

type StoredMessage = { role: string; content: string; request_id?: string; sources?: unknown[]; created_at?: string };

const PRICE_SOURCE: KnowledgeSource = {
  document_id: "doc-price", version: 1, title: "VALOR DE EXAMES", source: "tabela",
  content: "Manometria Anorretal particular: R$ 1.650,00.\nConsulta particular: R$ 350,00.", similarity: 0.9,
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
    commitTurn: async (ownerId: string, conversationId: string, requestId: string, _v: number, question: string, answer: string, sources: unknown[]) => {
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
    generateClinicReply: async (_c: unknown, _f: unknown, _s: unknown, opts?: { question?: string }) => {
      const q = (opts?.question ?? "").toLowerCase();
      const priceish = /valor|preco|preço|custa|desconto|quanto/.test(q);
      return { message: { role: "assistant" as const, content: priceish ? "O valor da Manometria é R$ 1.650,00 [1]." : "O preparo exige jejum de 8 horas [1]." } };
    },
    clinicQuery: async () => ({}),
    consultationAgenda: null,
    examAgenda: null,
  } as unknown as typeof attendanceDependencies;
  return { deps, conversations };
}

const flowStates = getFlowStateStore();
const flowKey = (c: string) => `${CLINIC}:${OWNER}:${c}`;

let seq = 0;
const nextRequest = () => `req-exit-${++seq}`;
const send = async (conv: string, message: string, deps: typeof attendanceDependencies, requestId?: string) => {
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: requestId ?? nextRequest(), message }, deps);
  const suppress = "noMenuHint" in r && r.noMenuHint === true;
  return { ...r, sentText: suppress ? r.message.content : ensureMenuHint(r.message.content) };
};
const isConfirm = (t: string) => t.includes("Deseja encerrar a conversa");
const isFarewell = (t: string) => t === FAREWELL_REPLY;

test("sair durante agendamento de exame pede confirmação", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-e1";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams", step: 3,
    data: { examProcedureId: "p-1", examType: "Manometria", awaitingModality: true },
  } as ConversationFlowState);
  const r = await send(conv, "sair", deps);
  assert.ok(isConfirm(r.sentText));
});

test("sair durante identificação do paciente pede confirmação", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-e2";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams", step: 4,
    data: { examProcedureId: "p-1", examType: "Manometria", awaitingPatientData: true, chosenSlotId: "s-1" },
  } as ConversationFlowState);
  const r = await send(conv, "Sair", deps);
  assert.ok(isConfirm(r.sentText));
});

test("sair enquanto a confirmação está pendente confirma o encerramento", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-e3";
  await send(conv, "sair", deps);
  const r = await send(conv, "sair", deps);
  assert.ok(isFarewell(r.sentText), "segundo 'sair' aceita a confirmação pendente");
});

test("resposta 1 encerra definitivamente: despedida única, fluxo limpo, sem reabrir", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-e4";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams", step: 3,
    data: { examProcedureId: "p-1", examType: "Manometria", awaitingModality: true },
  } as ConversationFlowState);
  await send(conv, "sair", deps);
  const r1 = await send(conv, "1", deps);
  assert.ok(isFarewell(r1.sentText));
  assert.equal(r1.sentText.includes("para voltar ao início"), false, "despedida sem rodapé");
  const saved = await flowStates.get(flowKey(conv));
  assert.ok(!saved?.activeFlow, "fluxo encerrado após aceite");
  // Repetir o ciclo não pode reabrir a confirmação.
  const r2 = await send(conv, "sair", deps);
  assert.ok(isFarewell(r2.sentText), "sair pós-encerramento → despedida direta");
  assert.ok(!isConfirm(r2.sentText), "confirmação não pode ser reaberta");
  const r3 = await send(conv, "1", deps);
  assert.ok(!isConfirm(r3.sentText) && !isFarewell(r3.sentText), "não entra em novo ciclo de saída");
});

test("resposta 2 cancela o encerramento e preserva o estado do fluxo", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-e5";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams", step: 3,
    data: { examProcedureId: "p-1", examType: "Manometria", awaitingModality: true },
  } as ConversationFlowState);
  await send(conv, "sair", deps);
  const r = await send(conv, "2", deps);
  assert.match(r.sentText, /seguimos com seu atendimento/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.activeFlow, "exams", "fluxo preservado após recusa");
  assert.equal(saved?.data.examProcedureId, "p-1");
  // Novo 'sair' volta a pedir confirmação (novo pedido de encerramento).
  const r2 = await send(conv, "sair", deps);
  assert.ok(isConfirm(r2.sentText));
});

test("evento duplicado (mesmo requestId) retorna a mesma resposta sem reprocessar", async () => {
  const { deps, conversations } = fakeDeps();
  const conv = "conv-e6";
  const requestId = "req-dup-1";
  const r1 = await send(conv, "sair", deps, requestId);
  const before = conversations.get(`${OWNER}:${conv}`)!.messages.length;
  const r2 = await send(conv, "sair", deps, requestId);
  assert.equal(r2.message.content, r1.message.content, "replay retorna a resposta commitada");
  const after = conversations.get(`${OWNER}:${conv}`)!.messages.length;
  assert.equal(after, before, "nenhuma mensagem extra commitada no replay");
});

test("apresentação institucional após preço de consulta", async () => {
  const { deps } = fakeDeps();
  const r = await send("conv-i1", "qual o valor da consulta?", deps);
  assert.match(r.sentText, /R\$\s?350,00/);
  assert.equal(r.sentText.split(INSTITUTIONAL_PRESENTATION_TAG).length - 1, 1);
});

test("apresentação institucional NÃO entra durante identificação do paciente", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-i2";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams", step: 4,
    data: { examProcedureId: "p-1", examType: "Manometria", awaitingPatientData: true, chosenSlotId: "s-1" },
  } as ConversationFlowState);
  const r = await send(conv, "quanto custa?", deps);
  assert.match(r.sentText, /R\$\s?1\.650,00/, "preço continua respondido");
  assert.equal(r.sentText.includes(INSTITUTIONAL_PRESENTATION_TAG), false, "sem bloco institucional na identificação");
});

test("apresentação institucional NÃO entra na confirmação de agendamento (patientStage)", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-i3";
  await flowStates.set(flowKey(conv), {
    activeFlow: "consultations", step: 5,
    data: { patientStage: "confirm", fullName: "Fulano", cpf: "123" },
  } as ConversationFlowState);
  const r = await send(conv, "qual o valor?", deps);
  assert.equal(r.sentText.includes(INSTITUTIONAL_PRESENTATION_TAG), false);
});

test("'inclui' isolado e 'incluído no preparo' não disparam a apresentação", async () => {
  const { deps } = fakeDeps();
  const r1 = await send("conv-i4", "o que está incluído no preparo?", deps);
  assert.equal(r1.sentText.includes(INSTITUTIONAL_PRESENTATION_TAG), false);
  const r2 = await send("conv-i5", "e isso inclui?", deps);
  assert.equal(r2.sentText.includes(INSTITUTIONAL_PRESENTATION_TAG), false);
});

test("preço é a última informação principal mesmo com lembrete de fluxo", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-i6";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams", step: 3,
    data: { examProcedureId: "p-1", examType: "Manometria", awaitingModality: true },
  } as ConversationFlowState);
  const r = await send(conv, "quanto custa?", deps);
  assert.ok(r.sentText.includes(INSTITUTIONAL_PRESENTATION_TAG));
  const priceIdx = r.sentText.indexOf("R$ 1.650,00");
  const after = r.sentText.slice(priceIdx);
  // Depois do preço só pode haver a citação e o rodapé de navegação.
  assert.match(after, /^R\$\s?1\.650,00\s*\[1\]\./);
  assert.ok(!/R\$|CONHEÇA/.test(after.slice(after.indexOf("[1]") + 3)), "nada informativo após o preço");
});
