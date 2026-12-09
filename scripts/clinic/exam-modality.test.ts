import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";
import type { ConsultationAgendaDeps } from "../../src/lib/clinic/consultation-flow";
import type { KnowledgeSource } from "../../src/lib/knowledge/rag";

const CLINIC = "exam-modality-test-clinic";
const OWNER = "exam-modality-owner";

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
    // Catálogo fake configurado: exame e médico com modalidade AMBAS —
    // a regra exame∩médico exige configuração para não fazer handoff.
    examAgenda: {
      listCatalog: async () => [
        { id: "p-colon", name: "Colonoscopia", modalidade: "AMBAS" as const },
        { id: "p-endo", name: "Endoscopia", modalidade: "AMBAS" as const },
      ],
      // Agenda fake: o slot oferecido continua disponível — a
      // revalidação P2 consulta listSlots antes de registrar.
      listSlots: async (procedureId: string) => procedureId === "p-colon"
        ? [{ id: "slot-exam-1", startsAt: "2026-12-10T13:00:00+00:00", professionalName: "Dr. Acácio", professionalId: "prof-acacio" }]
        : [],
      listProfessionals: async () => [
        { id: "prof-acacio", name: "Dr. Acácio", modalidade: "AMBAS" as const },
      ],
    },
  } as unknown as typeof attendanceDependencies;
  return { deps };
}

const flowStates = getFlowStateStore();
const flowKey = (conversationId: string) => `${CLINIC}:${OWNER}:${conversationId}`;

let seq = 0;
const nextRequest = () => `req-mod-${++seq}`;
const handoffOf = (r: unknown) => (r as { humanHandoff?: boolean }).humanHandoff;

// Estado após a IA perguntar "convênio ou particular?" — exame e médico
// já identificados e preservados.
const awaitingModalityState = (): ConversationFlowState => ({
  activeFlow: "exams",
  step: 3,
  data: {
    examProcedureId: "p-colon",
    examType: "Colonoscopia",
    professionalId: "prof-acacio",
    professionalName: "Dr. Acácio",
    awaitingModality: true,
  },
});

test("C: resposta 'convênio' recupera exame/médico, consulta agenda e exige guia", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-mod-convenio";
  await flowStates.set(flowKey(conv), awaitingModalityState());
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "convênio unimed" }, deps);
  assert.match(r.message.content, /guia médica/i);
  assert.match(r.message.content, /unimed/i);
  // Agenda consultada: nota de disponibilidade presente (slots vazios
  // no ambiente de teste => indisponibilidade informada, nunca vaga).
  assert.match(r.message.content, /não encontrei horários|não consegui verificar|encontrei horário/i);
  // Nenhum horário numerado para escolha antes da validação da guia.
  assert.doesNotMatch(r.message.content, /1️⃣|2️⃣/);
  assert.equal(handoffOf(r), undefined);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.modality, "convenio");
  assert.equal(saved?.data.convenioName?.toLowerCase(), "unimed");
  assert.equal(saved?.data.examGuideStatus, "awaiting");
  assert.equal(saved?.data.awaitingModality, undefined);
  assert.equal(saved?.data.examProcedureId, "p-colon");
  assert.equal(saved?.data.professionalName, "Dr. Acácio");
});

test("D: resposta 'particular' libera fluxo sem guia", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-mod-particular";
  await flowStates.set(flowKey(conv), awaitingModalityState());
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "particular" }, deps);
  // Sem guia de convênio — fluxo particular (agenda sem slots no teste
  // => indisponibilidade, mesmo comportamento do particular homologado).
  assert.doesNotMatch(r.message.content, /guia médica|convênio|plano de saúde/i);
  assert.match(r.message.content, /horários|recepção|encontrei/i);
  assert.equal(handoffOf(r), undefined);
});

test("H: resposta fora do esperado repete a pergunta sem perder o estado", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-mod-repeat";
  await flowStates.set(flowKey(conv), awaitingModalityState());
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "2" }, deps);
  assert.match(r.message.content, /convênio ou particular/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.awaitingModality, true);
  assert.equal(saved?.data.examProcedureId, "p-colon");
  assert.equal(saved?.data.professionalName, "Dr. Acácio");
});

test("B: escolher horário sem modalidade nunca registra solicitação", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-mod-noskip";
  // Estado legado/edge: horários exibidos sem modalidade conhecida.
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 2,
    data: {
      examProcedureId: "p-endo",
      examType: "Endoscopia",
      slotOptions: [
        { id: "slot-a", startsAt: "2026-12-04T19:00:00+00:00", professionalName: "Dr. X" },
      ],
      slotOptionsAt: Date.now(),
    },
  });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "1" }, deps);
  // Não confirma nem registra — pergunta a modalidade.
  assert.match(r.message.content, /convênio ou particular/i);
  assert.doesNotMatch(r.message.content, /Você escolheu|solicitação foi registrada/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.awaitingModality, true);
  assert.equal(saved?.data.slotOptions?.length, 1);
});

// ---------- Persistência da solicitação de exame (P1) ----------
// Escolher horário de exame particular registra clinic_appointment_requests
// PENDING + evento REQUEST_REGISTERED — antes disso nada era persistido.

const examSlotState = (): ConversationFlowState => ({
  activeFlow: "exams",
  step: 2,
  data: {
    examProcedureId: "p-colon",
    examType: "Colonoscopia",
    modality: "particular",
    slotOptions: [
      { id: "slot-exam-1", startsAt: "2026-12-10T13:00:00+00:00", professionalName: "Dr. Acácio", professionalId: "prof-acacio" },
    ],
    slotOptionsAt: Date.now(),
  },
});

type ReqIn = Parameters<NonNullable<ConsultationAgendaDeps["requestAppointment"]>>[0];
type ResIn = Parameters<NonNullable<ConsultationAgendaDeps["recordResult"]>>[0];

function fakeConsultationAgenda(requests: ReqIn[], results: ResIn[]): ConsultationAgendaDeps {
  return {
    listSpecialties: async () => [],
    listProfessionals: async () => [],
    listSlots: async () => [],
    findPatientsByPhone: async () => [],
    upsertPatient: async () => ({ id: "pat-stub-1" }),
    requestAppointment: async (input: ReqIn) => {
      requests.push(input);
      return { id: "req-exam-12345678", status: "PENDING", idempotent: false };
    },
    recordResult: async (input: ResIn) => {
      results.push(input);
      return {};
    },
    listConvenios: async () => [],
  };
}

test("I: escolher horário particular registra solicitação PENDING com protocolo", async () => {
  const { deps } = fakeDeps();
  const requests: ReqIn[] = [];
  const results: ResIn[] = [];
  deps.consultationAgenda = fakeConsultationAgenda(requests, results);
  const conv = "conv-exam-register";
  await flowStates.set(flowKey(conv), examSlotState());
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "1", trustedPhone: "5511999887766" }, deps);
  // Horário escolhido → coleta de nome + CPF antes de registrar.
  assert.match(r.message.content, /nome completo e CPF/);
  assert.equal(requests.length, 0);
  const r2 = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "Maria Silva Souza 529.982.247-25", trustedPhone: "5511999887766" }, deps);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].patientId, "pat-stub-1");
  assert.equal(requests[0].slotId, "slot-exam-1");
  assert.equal(requests[0].modality, "PARTICULAR");
  assert.equal(requests[0].professionalId, "prof-acacio");
  assert.equal(requests[0].idempotencyKey, `wa-exam-req:${conv}:slot-exam-1`);
  assert.equal(requests[0].attendanceContext?.exam, true);
  assert.equal(requests[0].attendanceContext?.examProcedureId, "p-colon");
  assert.equal(requests[0].attendanceContext?.examName, "Colonoscopia");
  assert.equal(results.length, 1);
  assert.equal(results[0].result, "REQUEST_REGISTERED");
  assert.equal(results[0].menuOption, "exams");
  assert.equal(results[0].requestedSlotId, "slot-exam-1");
  assert.match(r2.message.content, /Protocolo: REQ-EXAM/i);
  assert.match(r2.message.content, /ainda não está confirmado/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.ok(!saved?.activeFlow, "fluxo deve estar encerrado após o registro");
});

test("J: telefone com paciente único reutiliza o cadastro em vez de criar stub", async () => {
  const { deps } = fakeDeps();
  const requests: ReqIn[] = [];
  const results: ResIn[] = [];
  const agenda = fakeConsultationAgenda(requests, results);
  agenda.findPatientsByPhone = async () => [
    { id: "pat-real-1", fullName: "Evaldo Rabelo Cardoso", document: null, source: "WA_AKG" },
  ];
  let upserts = 0;
  agenda.upsertPatient = async () => { upserts++; return { id: "nao-deveria" }; };
  deps.consultationAgenda = agenda;
  const conv = "conv-exam-existing-patient";
  await flowStates.set(flowKey(conv), examSlotState());
  await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "1", trustedPhone: "5511999887766" }, deps);
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "Evaldo Rabelo Cardoso", trustedPhone: "5511999887766" }, deps);
  assert.match(r.message.content, /CPF/);
  const r2 = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "529.982.247-25", trustedPhone: "5511999887766" }, deps);
  assert.equal(upserts, 0);
  assert.equal(requests[0].patientId, "pat-real-1");
  assert.match(r2.message.content, /protocolo/i);
});

test("K: sem telefone ou agenda o fluxo não afirma registro", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-exam-no-register";
  await flowStates.set(flowKey(conv), examSlotState());
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "1" }, deps);
  assert.match(r.message.content, /nome completo e CPF/);
  const r2 = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "Maria Silva Souza 529.982.247-25" }, deps);
  assert.match(r2.message.content, /Anotado/);
  assert.doesNotMatch(r2.message.content, /protocolo|Registramos sua solicitação|foi registrada/i);
});
