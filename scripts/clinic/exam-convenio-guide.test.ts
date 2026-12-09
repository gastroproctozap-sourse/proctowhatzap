import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { handleMenuOption } from "../../src/lib/clinic/menu-router";
import type { ConversationFlowState, MenuOption } from "../../src/lib/clinic/menu-router";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import type { KnowledgeSource } from "../../src/lib/knowledge/rag";

const CLINIC = "exam-guide-test-clinic";
const OWNER = "exam-guide-owner";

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
    // Catálogo fake configurado: a regra de modalidade exige exame e
    // médico com attributes.modalidade — sem isso o fluxo faz handoff.
    examAgenda: {
      listCatalog: async () => [
        { id: "p-colon", name: "Colonoscopia", modalidade: "AMBAS" as const },
        { id: "p-endo", name: "Endoscopia", modalidade: "AMBAS" as const },
      ],
      // Agenda fake: slots oferecidos continuam disponíveis — a
      // revalidação P2 consulta listSlots antes de registrar.
      listSlots: async (procedureId: string) => procedureId === "p-endo"
        ? [{ id: "slot-a", startsAt: "2026-12-04T19:00:00+00:00", professionalName: "Dr. Obesidade DEMO", professionalId: "prof-acacio" }]
        : [],
      listProfessionals: async () => [
        { id: "prof-acacio", name: "Dr. Acácio", modalidade: "AMBAS" as const },
      ],
    },
  } as unknown as typeof attendanceDependencies;
  return { deps, conversations };
}

const flowStates = getFlowStateStore();
const flowKey = (conversationId: string) => `${CLINIC}:${OWNER}:${conversationId}`;

let seq = 0;
const nextRequest = () => `req-guide-${++seq}`;

const examsOption: MenuOption = { id: "exams", name: "Exames", via: "text" };
// attend() retorna união de formatos; humanHandoff só existe em alguns.
const handoffOf = (r: unknown) => (r as { humanHandoff?: boolean }).humanHandoff;
const emptyQuery = <T,>(_payload: Record<string, unknown>): Promise<T> => Promise.resolve({} as T);

// Estado persistido após a IA solicitar a guia (convênio declarado).
const awaitingGuideState = (): ConversationFlowState => ({
  activeFlow: "exams",
  step: 3,
  data: {
    modality: "convenio",
    convenioName: "Unimed",
    examGuideStatus: "awaiting",
    examProcedureId: "p-colon",
    examType: "Colonoscopia",
    professionalName: "Dr. Acácio",
  },
});

test("convênio na abertura: guia obrigatória, sem oferta de horários", async () => {
  const r = await handleMenuOption(
    examsOption, [], null, emptyQuery, undefined,
    "quero marcar exame de colonoscopia com dr acacio pelo convênio unimed",
  );
  assert.match(r.response, /guia médica/i);
  assert.match(r.response, /plano de saúde/i);
  assert.match(r.response, /unimed/i);
  assert.match(r.response, /foto ou PDF/i);
  // Não oferece horários nem confirma nada — vai direto para a guia.
  assert.doesNotMatch(r.response, /horários|1️⃣|2️⃣|confirmad|agendad/i);
  assert.equal(r.newState.activeFlow, "exams");
  assert.equal(r.newState.step, 3);
  assert.equal(r.newState.data.modality, "convenio");
  assert.equal(r.newState.data.convenioName?.toLowerCase(), "unimed");
  assert.equal(r.newState.data.examGuideStatus, "awaiting");
  // Exame e médico informados ficam preservados para a recepção.
  assert.equal(r.newState.data.examProcedureId, undefined); // catálogo vazio no teste
  assert.equal(handoffOf(r), undefined);
});

test("particular: fluxo normal não exige guia", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-guide-particular";
  // Estado de horários já exibidos (particular — modalidade já respondida).
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 2,
    data: {
      examProcedureId: "p-endo",
      examType: "Endoscopia",
      modality: "particular",
      slotOptions: [
        { id: "slot-a", startsAt: "2026-12-04T19:00:00+00:00", professionalName: "Dr. Obesidade DEMO" },
      ],
      slotOptionsAt: Date.now(),
    },
  });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "1" }, deps);
  // Horário escolhido → coleta de nome + CPF antes de registrar.
  assert.match(r.message.content, /nome completo e CPF/);
  assert.doesNotMatch(r.message.content, /guia|convênio|plano de saúde/i);
  const r2 = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "Maria Silva Souza 529.982.247-25" }, deps);
  assert.match(r2.message.content, /Endoscopia/);
  assert.equal(handoffOf(r), undefined);
});

test("convênio mencionado no meio do fluxo suspende e exige guia", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-guide-midflow";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 1,
    data: { professionalName: "Dr. Acácio" },
  });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "quero colonoscopia pelo convênio amil" }, deps);
  assert.match(r.message.content, /guia médica/i);
  assert.equal(handoffOf(r), undefined);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.modality, "convenio");
  assert.equal(saved?.data.convenioName?.toLowerCase(), "amil");
  assert.equal(saved?.data.examGuideStatus, "awaiting");
});

test("guia recebida: confirma recebimento e transfere para humano", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-guide-received";
  await flowStates.set(flowKey(conv), awaitingGuideState());
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "segue a guia médica em anexo" }, deps);
  assert.match(r.message.content, /Recebemos sua documentação/i);
  assert.match(r.message.content, /validar a cobertura junto ao seu plano/i);
  // Nunca declara aprovação do convênio.
  assert.doesNotMatch(r.message.content, /aprovad|autorizad|confirmad/i);
  // Handoff humano propagado — recepção assume a continuidade.
  assert.equal(handoffOf(r), true);
  // Fluxo automático encerrado: IA não retoma para concluir o agendamento.
  assert.equal(await flowStates.get(flowKey(conv)), null);
});

test("pergunta durante espera da guia não é tratada como documento", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-guide-question";
  await flowStates.set(flowKey(conv), awaitingGuideState());
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "como funciona a validação do convênio?" }, deps);
  // Pergunta lateral responde via RAG sem avançar o fluxo — a IA nunca
  // trata pergunta como envio da guia nem declara aprovação.
  assert.doesNotMatch(r.message.content, /Recebemos sua documentação/i);
  assert.equal(handoffOf(r), undefined);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.examGuideStatus, "awaiting");
});

test("repetir a menção ao convênio não conta como envio da guia", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-guide-repeat";
  await flowStates.set(flowKey(conv), awaitingGuideState());
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "é pelo convênio unimed mesmo" }, deps);
  assert.equal(handoffOf(r), undefined);
  assert.doesNotMatch(r.message.content, /Recebemos sua documentação/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.examGuideStatus, "awaiting");
});

test("convênio com horários já exibidos: informa disponibilidade e exige guia", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-guide-avail";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 2,
    data: {
      examProcedureId: "p-colon",
      examType: "Colonoscopia",
      professionalName: "Dr. Acácio",
      slotOptions: [
        { id: "slot-a", startsAt: "2026-12-04T19:00:00+00:00", professionalName: "Dr. Acácio" },
      ],
      slotOptionsAt: Date.now(),
    },
  });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "pelo convênio unimed" }, deps);
  assert.match(r.message.content, /guia médica/i);
  // Evidência de consulta à agenda: horário mais próximo informado.
  assert.match(r.message.content, /encontrei horário|mais próximo/i);
  assert.match(r.message.content, /validação da guia/i);
  // Não oferece numeração de horários nem promete vaga.
  assert.doesNotMatch(r.message.content, /1️⃣|2️⃣/);
  assert.equal(handoffOf(r), undefined);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.examGuideStatus, "awaiting");
});

test("convênio sem horários: informa indisponibilidade e ainda exige guia", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-guide-unavail";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 1,
    data: {
      examProcedureId: "p-colon",
      examType: "Colonoscopia",
      professionalName: "Dr. Acácio",
    },
  });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "pelo convênio unimed" }, deps);
  assert.match(r.message.content, /guia médica/i);
  // Agenda consultada: sem horários ou falha de consulta — nunca inventa vaga.
  assert.match(r.message.content, /não encontrei horários|não consegui verificar/i);
  assert.doesNotMatch(r.message.content, /1️⃣|vaga garantida|confirmado/i);
  assert.equal(handoffOf(r), undefined);
});

test("convênio sem exame identificado: coleta o exame antes de exigir a guia", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-guide-noexam";
  await flowStates.set(flowKey(conv), { activeFlow: "exams", step: 1, data: {} });
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "pelo convênio unimed" }, deps);
  // Pergunta o exame que falta — guia ainda não é exigida.
  assert.match(r.message.content, /Qual exame/i);
  assert.doesNotMatch(r.message.content, /guia médica/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.equal(saved?.data.modality, "convenio");
  assert.equal(saved?.data.convenioName?.toLowerCase(), "unimed");
  assert.equal(saved?.data.examGuideStatus, undefined);
  assert.equal(saved?.step, 1);
});

test("nenhuma resposta do fluxo declara aprovação do plano", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-guide-noconfirm";
  await flowStates.set(flowKey(conv), awaitingGuideState());
  const r1 = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message: "minha guia já foi aprovada pelo plano" }, deps);
  // Mesmo alegando aprovação, a IA não confirma agendamento — transfere ao humano.
  assert.equal(handoffOf(r1), true);
  assert.doesNotMatch(r1.message.content, /agendamento confirmado|vaga confirmada|está confirmado/i);
});
