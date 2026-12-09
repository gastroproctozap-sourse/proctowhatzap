import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";
import type { ConsultationAgendaDeps } from "../../src/lib/clinic/consultation-flow";
import type { KnowledgeSource } from "../../src/lib/knowledge/rag";

// Regresión P0/P1/P2 — ciclo de vida dos fluxos de atendimento:
//  P0: handoff encerra definitivamente o fluxo (flowKey + hints).
//  P1: nova intenção de agenda no MESMO serviço reinicia o fluxo —
//      nunca é interpretada como resposta de etapa.
//  P2: slotOptions têm validade curta e o slot é revalidado contra a
//      agenda antes de gerar solicitação.

const CLINIC = "flow-lifecycle-clinic";
const OWNER = "flow-lifecycle-owner";

type StoredMessage = { role: string; content: string; request_id?: string; sources?: unknown[]; created_at?: string };

const SLOT_A = { id: "slot-a", startsAt: "2026-12-10T13:00:00+00:00", professionalName: "Dra. Ana", professionalId: "prof-1" };
const SLOT_B = { id: "slot-b", startsAt: "2026-12-11T13:00:00+00:00", professionalName: "Dra. Ana", professionalId: "prof-1" };

function fakeConsultationAgenda(overrides: Partial<ConsultationAgendaDeps> = {}): ConsultationAgendaDeps {
  return {
    listSpecialties: async () => [{ id: "spec-1", name: "Gastroenterologia" }],
    listProfessionals: async () => [{ id: "prof-1", name: "Dra. Ana", modality: "AMBAS" as const }],
    listSlots: async () => [SLOT_A, SLOT_B],
    findPatientsByPhone: async () => [],
    upsertPatient: async () => ({ id: "pat-1" }),
    requestAppointment: async () => ({ id: "req-test-1", status: "PENDING", idempotent: false }),
    recordResult: async () => ({}),
    listConvenios: async () => [],
    ...overrides,
  };
}

function fakeExamAgenda() {
  return {
    listCatalog: async () => [
      { id: "p-colon", name: "Colonoscopia", modalidade: "AMBAS" as const },
      { id: "p-endo", name: "Endoscopia", modalidade: "AMBAS" as const },
    ],
    listSlots: async (procedureId: string) => procedureId === "p-colon"
      ? [{ id: "exam-slot-1", startsAt: "2026-12-10T13:00:00+00:00", professionalName: "Dr. Acácio", professionalId: "prof-1" }]
      : [],
    listProfessionals: async () => [
      { id: "prof-1", name: "Dr. Acácio", modalidade: "AMBAS" as const },
    ],
  };
}

function fakeDeps(opts: { agenda?: ConsultationAgendaDeps | null; exams?: unknown } = {}) {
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
    consultationAgenda: opts.agenda ?? null,
    examAgenda: opts.exams ?? null,
  } as unknown as typeof attendanceDependencies;
  return { deps, conversations };
}

const flowStates = getFlowStateStore();
const flowKey = (conversationId: string) => `${CLINIC}:${OWNER}:${conversationId}`;
const hintsKey = (conversationId: string) => `${flowKey(conversationId)}:hints`;

let seq = 0;
const nextRequest = () => `req-lifecycle-${++seq}`;

// Estado de consultas como ficaria no passo de horários — reproduz o
// cenário real da divergência (dados stale de um fluxo anterior).
const staleConsultationsState = (): ConversationFlowState => ({
  activeFlow: "consultations",
  step: 5,
  lastQuestion: "slot_selection",
  data: {
    modality: "convenio",
    convenioName: "UNIMED",
    consultationType: "primeira",
    specialtyId: "spec-stale",
    specialty: "Proctologia / Coloproctologia",
    specialtyQuery: "proctologia",
    professionalName: "Primeiro horário disponível",
    slotOptions: [
      { id: "demo-slot-1", startsAt: "2026-12-04T19:00:00+00:00", professionalName: "Dra. Proctologista DEMO" },
    ],
    slotView: ["demo-slot-1"],
    slotOptionsAt: Date.now(),
  },
});

const freshSlotState = (): ConversationFlowState => ({
  activeFlow: "consultations",
  step: 5,
  lastQuestion: "slot_selection",
  data: {
    modality: "particular",
    consultationType: "primeira",
    specialtyId: "spec-1",
    specialty: "Gastroenterologia",
    professionalId: "prof-1",
    professionalName: "Dra. Ana",
    professionalOptions: [{ id: "prof-1", name: "Dra. Ana", modality: "AMBAS" }],
    slotOptions: [SLOT_A],
    slotView: [SLOT_A.id],
    slotOptionsAt: Date.now(),
  },
});

// ---------- P0: handoff encerra definitivamente o fluxo ----------

test("P0: '0' na etapa de especialidade limpa fluxo E dicas guardadas", async () => {
  const { deps } = fakeDeps();
  const cid = "lc-p0-zero";
  await flowStates.set(flowKey(cid), {
    activeFlow: "consultations",
    step: 3,
    data: { specialtyOptions: [{ id: "s1", name: "Gastroenterologia" }], awaitingSpecHelp: true },
  });
  await flowStates.set(hintsKey(cid), { activeFlow: "consultations", data: { specialtyQuery: "gastro" }, step: 1 });
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "0" }, deps);
  assert.equal("humanHandoff" in r && r.humanHandoff === true, true);
  assert.equal(await flowStates.get(flowKey(cid)), null);
  assert.equal(await flowStates.get(hintsKey(cid)), null);
});

test("P0: pedido de atendimento humano sem fluxo ativo limpa dicas guardadas", async () => {
  const { deps } = fakeDeps();
  const cid = "lc-p0-handoff-hints";
  await flowStates.set(hintsKey(cid), { activeFlow: "consultations", data: { specialtyQuery: "gastro", slotPreference: { period: "manha" } }, step: 1 });
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "quero falar com a recepção" }, deps);
  assert.equal("humanHandoff" in r && r.humanHandoff === true, true);
  assert.equal(await flowStates.get(hintsKey(cid)), null);
});

test("P0: handoff vindo da continuação do fluxo encerra estado e dicas", async () => {
  const { deps } = fakeDeps({ agenda: fakeConsultationAgenda() });
  const cid = "lc-p0-continuation-handoff";
  // Convênio declarado + profissional PARTICULAR configurado → gate de
  // modalidade retorna humanHandoff dentro da continuação.
  await flowStates.set(flowKey(cid), {
    activeFlow: "consultations",
    step: 4,
    data: {
      modality: "convenio",
      specialtyId: "spec-1",
      specialty: "Gastroenterologia",
      professionalOptions: [{ id: "prof-1", name: "Dra. Ana", modality: "PARTICULAR" }],
    },
  });
  await flowStates.set(hintsKey(cid), { activeFlow: "consultations", data: { specialtyQuery: "gastro" }, step: 1 });
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "1" }, deps);
  assert.equal("humanHandoff" in r && r.humanHandoff === true, true);
  assert.equal(await flowStates.get(flowKey(cid)), null);
  assert.equal(await flowStates.get(hintsKey(cid)), null);
});

// ---------- P1: nova intenção de agenda no mesmo serviço reinicia ----------

test("P1: 'marcar consulta com dr X' na etapa de horários reinicia o fluxo sem dados antigos", async () => {
  const { deps } = fakeDeps();
  const cid = "lc-p1-restart-slot";
  await flowStates.set(flowKey(cid), staleConsultationsState());
  await flowStates.set(hintsKey(cid), { activeFlow: "consultations", data: { convenioName: "UNIMED" }, step: 1 });

  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Marcar consulta com dr acacio" }, deps);

  // Fluxo novo do zero: pergunta a modalidade — nunca reapresenta os
  // horários DEMO nem herda UNIMED/primeira consulta/Proctologia.
  assert.match(r.message.content, /Convênio|Particular|modalidade/i);
  assert.doesNotMatch(r.message.content, /UNIMED|Proctologista|16:00|Horários disponíveis/i);

  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.data.specialtyId, undefined);
  assert.equal(st?.data.convenioName, undefined);
  assert.equal(st?.data.slotOptions, undefined);
  assert.equal(st?.data.professionalName, undefined);
  assert.equal(await flowStates.get(hintsKey(cid)), null);
});

test("P1: 'quero agendar colonoscopia' durante fluxo de exames reinicia sem herdar exame/médico", async () => {
  const { deps } = fakeDeps({ exams: fakeExamAgenda() });
  const cid = "lc-p1-restart-exams";
  await flowStates.set(flowKey(cid), {
    activeFlow: "exams",
    step: 2,
    data: {
      examProcedureId: "p-endo",
      examType: "Endoscopia",
      modality: "particular",
      professionalName: "Dr. Velho",
      slotOptions: [{ id: "old-ex", startsAt: "2026-12-04T19:00:00+00:00", professionalName: "Dr. Velho" }],
      slotOptionsAt: Date.now(),
    },
  });
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "quero agendar colonoscopia" }, deps);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "exams");
  // Nada do fluxo anterior é herdado — exame e médico recomeçam do zero.
  assert.equal(st?.data.professionalName, undefined);
  assert.equal(st?.data.examType === "Endoscopia", false);
  assert.doesNotMatch(r.message.content, /Dr\. Velho|Endoscopia/);
});

test("P1: resposta numérica '1' na etapa de horários continua sendo escolha de slot", async () => {
  const { deps } = fakeDeps({ agenda: fakeConsultationAgenda() });
  const cid = "lc-p1-numeric";
  await flowStates.set(flowKey(cid), freshSlotState());
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "1" }, deps);
  // Escolha legítima de etapa → identificação do paciente, não reinício.
  assert.match(r.message.content, /nome completo/i);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.step, 6);
  assert.equal(st?.data.slotId, SLOT_A.id);
});

test("P1: menção a profissional na etapa de escolha de profissional não reinicia", async () => {
  const { deps } = fakeDeps({ agenda: fakeConsultationAgenda() });
  const cid = "lc-p1-prof-step";
  await flowStates.set(flowKey(cid), {
    activeFlow: "consultations",
    step: 4,
    data: {
      modality: "particular",
      consultationType: "primeira",
      specialtyId: "spec-1",
      specialty: "Gastroenterologia",
      professionalOptions: [
        { id: "prof-1", name: "Dra. Ana", modality: "AMBAS" },
        { id: "prof-2", name: "Dr. Bruno", modality: "AMBAS" },
      ],
    },
  });
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "bruno" }, deps);
  const st = await flowStates.get(flowKey(cid));
  // Continuação da etapa 4: profissional escolhido, fluxo NÃO reiniciado
  // (modalidade/especialidade preservadas, etapa avançou para horários).
  assert.equal(st?.data.professionalId, "prof-2");
  assert.equal(st?.data.specialtyId, "spec-1");
  assert.equal(st?.data.modality, "particular");
  assert.equal(st?.step, 5);
});

test("P1: 'quero mudar o horário' é pedido de alteração, não novo fluxo", async () => {
  const { deps } = fakeDeps({ agenda: fakeConsultationAgenda() });
  const cid = "lc-p1-change";
  await flowStates.set(flowKey(cid), freshSlotState());
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "quero mudar o horário" }, deps);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.step, 5);
  assert.equal(st?.data.specialtyId, "spec-1");
});

// ---------- P2: revalidação de horários ----------

test("P2: opções de consulta expiradas (>10min) são reconsultadas, não reapresentadas", async () => {
  const listSlotsCalls: unknown[] = [];
  const agenda = fakeConsultationAgenda({
    listSlots: async (input: { specialtyId: string; professionalId?: string | null }) => {
      listSlotsCalls.push(input);
      return [{ id: "slot-novo", startsAt: "2026-12-15T13:00:00+00:00", professionalName: "Dra. Ana", professionalId: "prof-1" }];
    },
  });
  const { deps } = fakeDeps({ agenda });
  const cid = "lc-p2-stale-consult";
  const stale = freshSlotState();
  stale.data.slotOptionsAt = Date.now() - 11 * 60 * 1000;
  await flowStates.set(flowKey(cid), stale);

  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "1" }, deps);

  // A agenda foi reconsultada e a lista NOVA foi exibida — o slot antigo
  // nunca foi confirmado nem apresentado como atual.
  assert.ok(listSlotsCalls.length >= 1, "agenda deve ser reconsultada");
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.step, 5);
  assert.equal(st?.data.slotOptions?.[0]?.id, "slot-novo");
  assert.notEqual(st?.data.slotId, SLOT_A.id);
});

test("P2: slot de consulta removido da agenda não gera solicitação — lista renovada", async () => {
  const requests: unknown[] = [];
  const agenda = fakeConsultationAgenda({
    listSlots: async () => [SLOT_B], // SLOT_A saiu da agenda
    requestAppointment: async (input: unknown) => {
      requests.push(input);
      return { id: "req-x", status: "PENDING", idempotent: false };
    },
  });
  const { deps } = fakeDeps({ agenda });
  const cid = "lc-p2-slot-gone";
  await flowStates.set(flowKey(cid), freshSlotState());

  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "1" }, deps);

  assert.match(r.message.content, /não está mais disponível/i);
  assert.equal(requests.length, 0, "nenhuma solicitação pode ser criada para slot indisponível");
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.step, 5);
  assert.equal(st?.data.slotOptions?.[0]?.id, SLOT_B.id);
});

test("P2: opções de exame expiradas são reconsultadas antes de reapresentar", async () => {
  const exams = {
    listCatalog: async () => [{ id: "p-colon", name: "Colonoscopia", modalidade: "AMBAS" as const }],
    listSlots: async () => [{ id: "exam-novo", startsAt: "2026-12-15T13:00:00+00:00", professionalName: "Dr. Acácio", professionalId: "prof-1" }],
    listProfessionals: async () => [{ id: "prof-1", name: "Dr. Acácio", modalidade: "AMBAS" as const }],
  };
  const { deps } = fakeDeps({ exams });
  const cid = "lc-p2-stale-exam";
  await flowStates.set(flowKey(cid), {
    activeFlow: "exams",
    step: 2,
    data: {
      examProcedureId: "p-colon",
      examType: "Colonoscopia",
      modality: "particular",
      slotOptions: [{ id: "exam-velho", startsAt: "2026-12-04T19:00:00+00:00", professionalName: "Dr. Velho" }],
      slotOptionsAt: Date.now() - 11 * 60 * 1000,
    },
  });
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "manda a lista de novo" }, deps);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.data.slotOptions?.[0]?.id, "exam-novo");
  assert.match(r.message.content, /horários|1️⃣/);
});

test("P2: slot de exame removido da agenda não registra solicitação", async () => {
  const requests: unknown[] = [];
  const exams = {
    listCatalog: async () => [{ id: "p-colon", name: "Colonoscopia", modalidade: "AMBAS" as const }],
    // O slot escolhido sumiu; resta outro horário.
    listSlots: async () => [{ id: "exam-outro", startsAt: "2026-12-15T13:00:00+00:00", professionalName: "Dr. Acácio", professionalId: "prof-1" }],
    listProfessionals: async () => [{ id: "prof-1", name: "Dr. Acácio", modalidade: "AMBAS" as const }],
  };
  const agenda = fakeConsultationAgenda({
    requestAppointment: async (input: unknown) => {
      requests.push(input);
      return { id: "req-x", status: "PENDING", idempotent: false };
    },
  });
  const { deps } = fakeDeps({ agenda, exams });
  const cid = "lc-p2-exam-gone";
  await flowStates.set(flowKey(cid), {
    activeFlow: "exams",
    step: 2,
    data: {
      examProcedureId: "p-colon",
      examType: "Colonoscopia",
      modality: "particular",
      slotOptions: [{ id: "exam-gone", startsAt: "2026-12-10T13:00:00+00:00", professionalName: "Dr. Acácio", professionalId: "prof-1" }],
      slotOptionsAt: Date.now(),
    },
  });
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "1" }, deps);
  assert.match(r.message.content, /não está mais disponível/i);
  assert.equal(requests.length, 0);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "exams");
  assert.equal(st?.data.slotOptions?.[0]?.id, "exam-outro");
});

// ---------- Repro da divergência real (WhatsApp 04/12 14:00:35) ----------
// Após um fluxo de exame COMPLETO (solicitação registrada, estado limpo),
// "Quero marcar consulta" abre consultas e "1" (Convênio) deve perguntar o
// plano — nunca cair no catálogo de exames via detectMenuOption("1").
test("REPRO: exame completo → consulta → '1' não pode virar catálogo de exames", async () => {
  const phone = "5591999887766";
  const { deps } = fakeDeps({ agenda: fakeConsultationAgenda(), exams: fakeExamAgenda() });
  const cid = "lc-repro-exam-consult";
  const send = (message: string) => attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message, trustedPhone: phone }, deps);

  // Exame: colonoscopia → particular → escolhe horário → registra
  let r = await send("quero agendar colonoscopia");
  assert.match(r.message.content, /convênio|particular/i);
  r = await send("particular");
  assert.match(r.message.content, /Encontrei hor/i);
  r = await send("1");
  assert.match(r.message.content, /nome completo e CPF/);
  r = await send("Maria Silva Souza 529.982.247-25");
  assert.match(r.message.content, /protocolo|Anotado/i);
  assert.equal(await flowStates.get(flowKey(cid)), null, "estado deve estar limpo após registro de exame");

  // Nova intenção: consulta → modalidade
  r = await send("Quero marcar consulta");
  assert.match(r.message.content, /Convênio|Particular/i);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations", `estado após 'Quero marcar consulta': ${JSON.stringify(st)}`);

  // "1" = Convênio → deve perguntar o plano de saúde
  r = await send("1");
  console.log("RESP '1':", r.message.content.slice(0, 200));
  assert.doesNotMatch(r.message.content, /Na nossa agenda, estes são os exames/);
  assert.match(r.message.content, /plano/i);
});

// ---------- Regressão: "1" numérico nunca troca de serviço via semântica ----------
// Em produção o interpretador LLM classificou "1" (resposta Convênio na
// etapa de modalidade) como schedule+exam → switchFlow → catálogo de
// exames. Respostas de etapa numéricas são imunes à interpretação semântica.
test("REG: '1' na etapa de modalidade ignora semantic schedule+exam", async () => {
  const { deps } = fakeDeps({ agenda: fakeConsultationAgenda() });
  const badSemantic = {
    ...deps,
    interpret: async () => ({
      primaryIntent: "schedule" as const,
      service: "exam" as const,
      infoTopic: null,
      entity: null,
      referenceEntity: null,
      needsClarification: false,
      confidence: "high" as const,
    }),
  };
  const cid = "lc-reg-semantic-1";
  const send = (message: string) => attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message }, badSemantic);

  let r = await send("Quero marcar consulta");
  assert.match(r.message.content, /Convênio|Particular/i);
  assert.equal((await flowStates.get(flowKey(cid)))?.activeFlow, "consultations");

  // "1" = Convênio → pergunta do plano; NUNCA catálogo de exames.
  r = await send("1");
  assert.doesNotMatch(r.message.content, /Na nossa agenda, estes são os exames/);
  assert.match(r.message.content, /plano/i);
  assert.equal((await flowStates.get(flowKey(cid)))?.activeFlow, "consultations");
});

test("REG: '1' durante fluxo de exames não é sequestrado por semantic schedule+consultation", async () => {
  const { deps } = fakeDeps({ agenda: fakeConsultationAgenda(), exams: fakeExamAgenda() });
  const badSemantic = {
    ...deps,
    interpret: async () => ({
      primaryIntent: "schedule" as const,
      service: "consultation" as const,
      infoTopic: null,
      entity: null,
      referenceEntity: null,
      needsClarification: false,
      confidence: "high" as const,
    }),
  };
  const cid = "lc-reg-semantic-exams";
  const send = (message: string) => attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message, trustedPhone: "5591999887766" }, badSemantic);

  let r = await send("quero agendar colonoscopia");
  assert.match(r.message.content, /convênio|particular/i);
  r = await send("particular");
  assert.match(r.message.content, /Encontrei hor/i);

  // "1" = escolha de horário do exame — não pode virar consultas.
  r = await send("1");
  assert.doesNotMatch(r.message.content, /Convênio \(Plano de Saúde\)|selecionou Consulta/i);
  assert.match(r.message.content, /nome completo e CPF|protocolo|Anotado|não está mais disponível/i);
});
