import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import type { ConversationFlowState, ExamOptionRef } from "../../src/lib/clinic/menu-router";
import type { ConsultationAgendaDeps } from "../../src/lib/clinic/consultation-flow";
import type { KnowledgeSource } from "../../src/lib/knowledge/rag";
import type { ExamCatalogEntry } from "../../src/lib/clinic/exam-agenda";

// Regressão do bug de produção: paciente no fluxo de exames seleciona o
// exame e digita "Agendar" — o bot respondia "Você selecionou Consulta."
// e reiniciava o fluxo de consultas, perdendo o exame. Estes testes
// cobrem a preservação do contexto e a seleção confiável de exames.

const CLINIC = "exam-schedule-context-test-clinic";
const OWNER = "exam-schedule-context-owner";

type StoredMessage = { role: string; content: string; request_id?: string; sources?: unknown[]; created_at?: string };

function fakeDeps(catalog: ExamCatalogEntry[]) {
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
    examAgenda: {
      listCatalog: async () => catalog,
      listSlots: async (procedureId: string) => [{
        id: `slot-${procedureId}`,
        startsAt: "2026-12-10T13:00:00+00:00",
        professionalName: "Dr. Acácio",
        professionalId: "prof-acacio",
      }],
      listProfessionals: async () => [
        { id: "prof-acacio", name: "Dr. Acácio", modalidade: "AMBAS" as const },
      ],
    },
  } as unknown as typeof attendanceDependencies;
  return { deps };
}

const CATALOG: ExamCatalogEntry[] = [
  { id: "p-phm", name: "IMPENDANCIOPHMETRIA DE 24H", modalidade: "AMBAS" },
  { id: "p-man", name: "Manometria Anorretal", modalidade: "AMBAS" },
];

const flowStates = getFlowStateStore();
const flowKey = (conversationId: string) => `${CLINIC}:${OWNER}:${conversationId}`;

let seq = 0;
const nextRequest = () => `req-esc-${++seq}`;

// Estado após a lista de exames e a escolha do exame — aguardando a
// modalidade (convênio/particular), exatamente como no bug reportado.
const awaitingModalityState = (exam: { id: string; name: string }): ConversationFlowState => ({
  activeFlow: "exams",
  step: 3,
  data: {
    examProcedureId: exam.id,
    examType: exam.name,
    professionalId: "prof-acacio",
    professionalName: "Dr. Acácio",
    awaitingModality: true,
  },
});

const PHM = { id: "p-phm", name: "Impedanciometria de 24h" };

test("A1: 'Agendar' com exame selecionado continua o exame — não vira Consulta", async () => {
  const { deps } = fakeDeps(CATALOG);
  const conv = "conv-esc-agendar";
  await flowStates.set(flowKey(conv), awaitingModalityState(PHM));
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "Agendar" }, deps);
  assert.match(r.message.content, /Vamos continuar com o agendamento de Impedanciometria de 24h/i);
  assert.match(r.message.content, /convênio ou particular/i);
  assert.doesNotMatch(r.message.content, /Você selecionou Consulta/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.activeFlow, "exams");
  assert.equal(saved?.data.examProcedureId, "p-phm");
  assert.equal(saved?.data.awaitingModality, true);
});

test("A2: 'Quero marcar' também preserva o exame selecionado", async () => {
  const { deps } = fakeDeps(CATALOG);
  const conv = "conv-esc-marcar";
  await flowStates.set(flowKey(conv), awaitingModalityState(PHM));
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "quero marcar" }, deps);
  assert.match(r.message.content, /Vamos continuar com o agendamento de/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.activeFlow, "exams");
  assert.equal(saved?.data.examProcedureId, "p-phm");
});

test("A3: 'Agendar' na etapa de horários repete os horários sem perder o exame", async () => {
  const { deps } = fakeDeps(CATALOG);
  const conv = "conv-esc-slots";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 2,
    data: {
      examProcedureId: "p-phm",
      examType: "Impedanciometria de 24h",
      modality: "particular",
      slotOptions: [
        { id: "slot-p-phm", startsAt: "2026-12-10T13:00:00+00:00", professionalName: "Dr. Acácio", professionalId: "prof-acacio" },
      ],
      slotOptionsAt: Date.now(),
    },
  });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "Agendar" }, deps);
  assert.match(r.message.content, /Vamos continuar com o agendamento de Impedanciometria/i);
  assert.match(r.message.content, /horários são|horários disponíveis|1️⃣/);
  assert.doesNotMatch(r.message.content, /Você selecionou Consulta/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.activeFlow, "exams");
  assert.equal(saved?.data.examProcedureId, "p-phm");
});

test("A4: intenção explícita de consulta troca o fluxo normalmente", async () => {
  const { deps } = fakeDeps(CATALOG);
  const conv = "conv-esc-consulta";
  await flowStates.set(flowKey(conv), awaitingModalityState(PHM));
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "quero agendar consulta" }, deps);
  assert.match(r.message.content, /Você selecionou Consulta/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.activeFlow, "consultations");
});

// ---------- Lista numerada e seleção ----------

test("B1: entrada em Exames exibe lista numerada com instrução", async () => {
  const { deps } = fakeDeps(CATALOG);
  const r = await attend({ ownerId: OWNER, conversationId: "conv-esc-list", requestId: nextRequest(), message: "menu:exams" }, deps);
  assert.match(r.message.content, /estes são os exames que podemos verificar/i);
  assert.match(r.message.content, /1️⃣ IMPENDANCIOPHMETRIA DE 24H/);
  assert.match(r.message.content, /2️⃣ Manometria Anorretal/);
  assert.match(r.message.content, /Digite o número ou o nome do exame/i);
});

test("B2: seleção pelo número 2 escolhe o segundo exame real", async () => {
  const { deps } = fakeDeps(CATALOG);
  const conv = "conv-esc-num2";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 1,
    data: {
      examOptions: [
        { id: "p-phm", name: "Impedanciometria de 24h" },
        { id: "p-man", name: "Manometria Anorretal" },
      ] satisfies ExamOptionRef[],
    },
  });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "2" }, deps);
  assert.match(r.message.content, /Anotado: Manometria Anorretal/i);
  assert.match(r.message.content, /convênio ou particular/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.examProcedureId, "p-man");
  assert.equal(saved?.data.examType, "Manometria Anorretal");
});

test("C1: 'Impendaciophmetria' seleciona o exame pelo nome com erro", async () => {
  const { deps } = fakeDeps(CATALOG);
  const conv = "conv-esc-typo1";
  await flowStates.set(flowKey(conv), { activeFlow: "exams", step: 1, data: {} });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "Impendaciophmetria" }, deps);
  assert.match(r.message.content, /Anotado: IMPENDANCIOPHMETRIA DE 24H/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.examProcedureId, "p-phm");
});

test("C2: 'Impendanciophmetria' seleciona o exame pelo nome", async () => {
  const { deps } = fakeDeps(CATALOG);
  const conv = "conv-esc-typo2";
  await flowStates.set(flowKey(conv), { activeFlow: "exams", step: 1, data: {} });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "Impendanciophmetria" }, deps);
  assert.match(r.message.content, /Anotado: IMPENDANCIOPHMETRIA DE 24H/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.examProcedureId, "p-phm");
});

test("C3: 'ImpedanciopHmetria' seleciona o exame pelo nome", async () => {
  const { deps } = fakeDeps(CATALOG);
  const conv = "conv-esc-typo3";
  await flowStates.set(flowKey(conv), { activeFlow: "exams", step: 1, data: {} });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "ImpedanciopHmetria" }, deps);
  assert.match(r.message.content, /Anotado: IMPENDANCIOPHMETRIA DE 24H/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.examProcedureId, "p-phm");
});

test("C4: 'Impedanciometria' (grafia distante) não seleciona — pede escolha", async () => {
  const { deps } = fakeDeps(CATALOG);
  const conv = "conv-esc-typo4";
  await flowStates.set(flowKey(conv), { activeFlow: "exams", step: 1, data: {} });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "Impedanciometria" }, deps);
  assert.match(r.message.content, /Não identifiquei o exame/i);
  assert.match(r.message.content, /1️⃣ IMPENDANCIOPHMETRIA DE 24H/);
  assert.match(r.message.content, /2️⃣ Manometria Anorretal/);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.activeFlow, "exams");
  assert.equal(saved?.data.examProcedureId, undefined);
});

test("D1: correspondência ambígua apresenta opções numeradas para confirmar", async () => {
  const { deps } = fakeDeps([
    { id: "p-man", name: "Manometria Anorretal", modalidade: "AMBAS" },
    { id: "p-manes", name: "Manometria Esofágica", modalidade: "AMBAS" },
  ]);
  const conv = "conv-esc-ambig";
  await flowStates.set(flowKey(conv), { activeFlow: "exams", step: 1, data: {} });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "manometria" }, deps);
  assert.match(r.message.content, /mais de um exame/i);
  assert.match(r.message.content, /1️⃣ Manometria Anorretal/);
  assert.match(r.message.content, /2️⃣ Manometria Esofágica/);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.examProcedureId, undefined, "ambiguidade não pode escolher sozinha");
  assert.equal(saved?.data.examOptions?.length, 2);
  // Paciente confirma pelo número → exame real selecionado.
  const r2 = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "1" }, deps);
  assert.match(r2.message.content, /Anotado: Manometria Anorretal/i);
  const saved2 = await flowStates.get(flowKey(conv));
  assert.equal(saved2?.data.examProcedureId, "p-man");
});

test("D2: exame inexistente no catálogo pede escolha sem inventar", async () => {
  const { deps } = fakeDeps(CATALOG);
  const conv = "conv-esc-none";
  await flowStates.set(flowKey(conv), { activeFlow: "exams", step: 1, data: {} });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "raio x de tórax" }, deps);
  assert.match(r.message.content, /Não identifiquei o exame|não encontrei/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.activeFlow, "exams");
  assert.equal(saved?.data.examProcedureId, undefined);
});

test("E1: 'Agendar' logo após selecionar exame mantém o ID durante as etapas", async () => {
  const { deps } = fakeDeps(CATALOG);
  const conv = "conv-esc-chain";
  // Lista numerada apresentada (examOptions no estado).
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 1,
    data: {
      examOptions: [
        { id: "p-phm", name: "Impedanciometria de 24h" },
        { id: "p-man", name: "Manometria Anorretal" },
      ] satisfies ExamOptionRef[],
    },
  });
  await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "1" }, deps);
  let saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.examProcedureId, "p-phm");
  assert.equal(saved?.data.examType, "IMPENDANCIOPHMETRIA DE 24H");
  // "Agendar" → modalidade preservada.
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "Agendar" }, deps);
  assert.match(r.message.content, /convênio ou particular/i);
  saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.activeFlow, "exams");
  assert.equal(saved?.data.examProcedureId, "p-phm");
  // "particular" → agenda do exame consultada com o mesmo ID.
  const r2 = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "particular" }, deps);
  assert.doesNotMatch(r2.message.content, /Você selecionou Consulta/i);
  saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.examProcedureId, "p-phm");
  assert.equal(saved?.data.modality, "particular");
});
