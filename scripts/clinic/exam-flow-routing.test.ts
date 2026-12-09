import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";
import type { KnowledgeSource } from "../../src/lib/knowledge/rag";

const CLINIC = "exam-route-test-clinic";
const OWNER = "exam-route-owner";

type StoredMessage = { role: string; content: string; request_id?: string; sources?: unknown[]; created_at?: string };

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
      assert.equal(saved.version, expectedVersion, "version mismatch");
      const now = new Date().toISOString();
      saved.messages.push({ role: "user", content: question, request_id: requestId, created_at: now });
      saved.messages.push({ role: "assistant", content: answer, request_id: requestId, sources, created_at: now });
      saved.version++;
      return { conversationId, message: { role: "assistant" as const, content: answer }, sources };
    },
    lookup: async () => ({ outcome: "not_found" as const }),
    availability: async () => ({}),
    retrieveKnowledge: async () => [] as KnowledgeSource[],
    generateClinicReply: async () => ({ message: { role: "assistant" as const, content: "sem fonte" } }),
    clinicQuery: async () => ({}),
    consultationAgenda: null,
  } as unknown as typeof attendanceDependencies;
  return { deps, conversations };
}

const flowStates = getFlowStateStore();
const flowKey = (conversationId: string) => `${CLINIC}:${OWNER}:${conversationId}`;

// Estado real do fluxo de exames após a lista de horários ser exibida:
// step 2 + slotOptions persistidos (equivale à resposta "Encontrei
// horários para Endoscopia: 1️⃣ ... 2️⃣ ...").
const examsSlotState = (): ConversationFlowState => ({
  activeFlow: "exams",
  step: 2,
  data: {
    examProcedureId: "p-endo",
    examType: "Endoscopia",
    modality: "particular",
    slotOptions: [
      { id: "slot-a", startsAt: "2026-12-04T19:00:00+00:00", professionalName: "Dr. Obesidade DEMO" },
      { id: "slot-b", startsAt: "2026-12-11T19:00:00+00:00", professionalName: "Dr. Obesidade DEMO" },
    ],
    slotOptionsAt: Date.now(),
  },
});

let seq = 0;
const nextRequest = () => `req-exam-${++seq}`;

test("exame: '2' na lista de horários é escolha de exame, nunca consulta", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-exam-pick";
  await flowStates.set(flowKey(conv), examsSlotState());
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "2" }, deps);
  // Horário escolhido → coleta obrigatória de nome + CPF antes de registrar.
  assert.match(r.message.content, /nome completo e CPF/);
  assert.match(r.message.content, /11\/12/);
  assert.doesNotMatch(r.message.content, /Convênio|Particular|selecionou Consulta/i);
  const mid = await flowStates.get(flowKey(conv));
  assert.equal(mid?.activeFlow, "exams");
  assert.equal(mid?.data.awaitingPatientData, true);
  assert.equal(mid?.data.chosenSlotId, "slot-b");
  // Nome + CPF na mesma mensagem → conclui (sem deps de agenda, cai no fallback).
  const r2 = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "Maria Silva Souza 529.982.247-25" }, deps);
  assert.match(r2.message.content, /Endoscopia/);
  assert.match(r2.message.content, /11\/12/);
  // Fluxo encerrado corretamente após a escolha — sem estado residual.
  assert.equal(await flowStates.get(flowKey(conv)), null);
});

test("exame: '1' também é escolha de horário, não menu raiz", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-exam-pick1";
  await flowStates.set(flowKey(conv), examsSlotState());
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "1" }, deps);
  assert.match(r.message.content, /nome completo e CPF/);
  assert.match(r.message.content, /04\/12/);
  // Dados em mensagens separadas: primeiro o nome, depois o CPF.
  const r2 = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "João Pereira" }, deps);
  assert.match(r2.message.content, /CPF/);
  const r3 = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "111.444.777-35" }, deps);
  assert.match(r3.message.content, /Endoscopia/);
  assert.match(r3.message.content, /04\/12/);
});

test("exame: número inexistente repete opções e preserva o estado", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-exam-invalid";
  await flowStates.set(flowKey(conv), examsSlotState());
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "9" }, deps);
  assert.match(r.message.content, /horários são/);
  assert.match(r.message.content, /Endoscopia/);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.activeFlow, "exams");
  assert.equal(saved?.step, 2);
  assert.equal(saved?.data.slotOptions?.length, 2);
});

test("exame: troca de exame por texto continua funcionando", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-exam-switch";
  await flowStates.set(flowKey(conv), examsSlotState());
  // "colonoscopia" não está no catálogo do teste (store não configurado →
  // catálogo vazio): o fluxo deve tratar como texto livre e repetir as
  // opções do exame atual, sem quebrar o estado.
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "prefiro outro dia" }, deps);
  assert.match(r.message.content, /horários são|informe outro exame/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.activeFlow, "exams");
});
