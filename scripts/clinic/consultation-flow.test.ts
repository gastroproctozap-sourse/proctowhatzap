import { test } from "node:test";
import assert from "node:assert/strict";
import {
  handleConsultationMessage,
  type ConsultationAgendaDeps,
  type ConsultationContext,
} from "../../src/lib/clinic/consultation-flow";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";
import { detectMenuOption, handleMenuOption } from "../../src/lib/clinic/menu-router";

// Teste unitário do fluxo de consultas com deps fake — sem rede/Supabase.

const CTX: ConsultationContext = {
  ownerId: "owner1",
  conversationId: "conv-1",
  requestId: "req-1",
  sessionId: "sess-1",
  phone: "5511999990000",
};

const SPEC = { id: "spec-gastro", name: "Gastroenterologia" };
// Modalidade AMBAS: o médico de teste aceita convênio e particular —
// a regra de modalidade (attributes.modalidade) é obrigatória no fluxo.
const PROF = { id: "prof-1", name: "Dr. Teste", modality: "AMBAS" as const };
const SLOT = { id: "slot-1", startsAt: "2026-11-20T11:00:00.000Z", professionalName: "Dr. Teste", professionalId: PROF.id };

function makeDeps(overrides: Partial<ConsultationAgendaDeps> = {}): ConsultationAgendaDeps {
  return {
    listSpecialties: async () => [SPEC],
    listProfessionals: async () => [PROF],
    listSlots: async () => [SLOT],
    findPatientsByPhone: async () => [],
    upsertPatient: async () => ({ id: "pat-new" }),
    requestAppointment: async () => ({ id: "req-abc-123", status: "PENDING", idempotent: false }),
    recordResult: async () => ({ id: "res-1", idempotent: false }),
    ...overrides,
  };
}

function state(step: number, data: Record<string, unknown> = {}): ConversationFlowState {
  return { activeFlow: "consultations", data: data as ConversationFlowState["data"], step };
}

test("fluxo completo: novo paciente → solicitação PENDING com protocolo", async () => {
  const calls: string[] = [];
  const deps = makeDeps({
    requestAppointment: async input => {
      calls.push(`request:${input.slotId}:${input.patientId}`);
      return { id: "req-abc-123", status: "PENDING", idempotent: false };
    },
    recordResult: async input => {
      calls.push(`result:${input.requestedSlotId}`);
      return {};
    },
  });

  // step1 modalidade particular
  let r = await handleConsultationMessage(state(1), "2", CTX, deps);
  assert.match(r.response, /Primeira Consulta/);
  assert.equal(r.newState.step, 2);

  // step2 tipo → especialidades
  r = await handleConsultationMessage(r.newState, "1", CTX, deps);
  assert.match(r.response, /Gastroenterologia/);
  assert.equal(r.newState.step, 3);

  // step3 especialidade
  r = await handleConsultationMessage(r.newState, "1", CTX, deps);
  assert.match(r.response, /Dr. Teste/);
  assert.equal(r.newState.step, 4);

  // step4 profissional "qualquer"
  r = await handleConsultationMessage(r.newState, "qualquer", CTX, deps);
  assert.match(r.response, /Horários disponíveis/);
  assert.equal(r.newState.step, 5);

  // step5 slot número 1 → paciente novo (sem candidatos)
  r = await handleConsultationMessage(r.newState, "1", CTX, deps);
  assert.match(r.response, /nome completo/);
  assert.equal(r.newState.step, 6);

  // step6 nome → pede CPF + nascimento
  r = await handleConsultationMessage(r.newState, "Maria Silva", CTX, deps);
  assert.match(r.response, /CPF e data de nascimento/);
  assert.equal(r.newState.step, 6);
  assert.equal(r.newState.data.patientStage, "documents");
  assert.equal(r.newState.data.patientId, undefined);

  // step6 documentos → confirmação
  r = await handleConsultationMessage(r.newState, "CPF 529.982.247-25, nascimento 01/02/1990", CTX, deps);
  assert.match(r.response, /Confirme sua solicitação/);
  assert.equal(r.newState.step, 7);
  assert.equal(r.newState.data.patientId, "pat-new");

  // step7 confirma → registro + protocolo
  r = await handleConsultationMessage(r.newState, "1", CTX, deps);
  assert.match(r.response, /Recebemos sua solicitação de atendimento/);
  assert.match(r.response, /ainda não está confirmado/);
  assert.match(r.response, /Protocolo: REQ-ABC-/);
  assert.equal(r.newState.activeFlow, null);
  assert.deepEqual(calls, ["request:slot-1:pat-new", "result:slot-1"]);
});

test("paciente existente é reutilizado após confirmação de identidade", async () => {
  const existing = { id: "pat-1", fullName: "João Existente", document: null, source: "XCLINIC_DEMO" };
  let upserted = false;
  const deps = makeDeps({
    findPatientsByPhone: async () => [existing],
    upsertPatient: async () => { upserted = true; return { id: "x" }; },
  });

  const s = state(5, {
    specialtyId: SPEC.id, specialty: SPEC.name, professionalId: PROF.id,
    professionalName: PROF.name, modality: "particular", consultationType: "primeira",
    slotOptions: [SLOT], slotView: [SLOT.id], slotOptionsAt: Date.now(),
  });
  let r = await handleConsultationMessage(s, "1", CTX, deps);
  assert.match(r.response, /João Existente/);
  assert.equal(r.newState.step, 6);

  r = await handleConsultationMessage(r.newState, "1", CTX, deps);
  // Candidato sem documento → etapa de CPF obrigatória antes do vínculo.
  assert.equal(r.newState.data.patientStage, "cpf");
  assert.match(r.response, /CPF/);
  r = await handleConsultationMessage(r.newState, "529.982.247-25", CTX, deps);
  assert.equal(r.newState.data.patientId, "pat-1");
  assert.equal(r.newState.step, 7);
  assert.equal(upserted, false);
});

test("telefone compartilhado: não confirmado vira paciente novo WA_AKG", async () => {
  const candidates = [
    { id: "p1", fullName: "Ana Souza", document: null, source: "WA_AKG" },
    { id: "p2", fullName: "Bruno Lima", document: null, source: "WA_AKG" },
  ];
  const deps = makeDeps({ findPatientsByPhone: async () => candidates });

  const s = state(5, {
    specialtyId: SPEC.id, specialty: SPEC.name, professionalId: PROF.id,
    professionalName: PROF.name, modality: "particular", consultationType: "primeira",
    slotOptions: [SLOT], slotView: [SLOT.id], slotOptionsAt: Date.now(),
  });
  let r = await handleConsultationMessage(s, "1", CTX, deps);
  assert.match(r.response, /nome completo/);
  assert.equal(r.newState.data.patientStage, "choose");

  // nome que não casa com nenhum candidato → cadastro novo
  r = await handleConsultationMessage(r.newState, "Carla Nova", CTX, deps);
  assert.equal(r.newState.step, 6);
  assert.equal(r.newState.data.patientStage, "documents");
  r = await handleConsultationMessage(r.newState, "111.444.777-35 12/05/1988", CTX, deps);
  assert.equal(r.newState.data.patientId, "pat-new");
  assert.equal(r.newState.step, 7);
});

test("vaga que ficou indisponível volta para seleção de horário", async () => {
  const deps = makeDeps({
    // Revalidação não encontra mais o slot escolhido
    listSlots: async () => [],
  });
  const s = state(7, {
    specialtyId: SPEC.id, specialty: SPEC.name, professionalId: PROF.id,
    professionalName: PROF.name, modality: "particular", consultationType: "primeira",
    slotId: SLOT.id, slotLabel: "20/11 08:00", patientId: "pat-1", patientName: "X",
  });
  const r = await handleConsultationMessage(s, "1", CTX, deps);
  assert.match(r.response, /indisponível|horários atuais/i);
  assert.equal(r.newState.step, 5);
});

test("falha do Supabase não informa sucesso falso", async () => {
  const deps = makeDeps({
    requestAppointment: async () => { throw new Error("supabase down"); },
  });
  const s = state(7, {
    specialtyId: SPEC.id, specialty: SPEC.name, professionalId: PROF.id,
    professionalName: PROF.name, modality: "particular", consultationType: "primeira",
    slotId: SLOT.id, slotLabel: "20/11 08:00", patientId: "pat-1", patientName: "X",
  });
  const r = await handleConsultationMessage(s, "1", CTX, deps);
  assert.doesNotMatch(r.response, /Recebemos sua solicitação de atendimento/);
  assert.match(r.response, /Não consegui registrar/);
  assert.equal(r.newState.step, 7);
});

test("sem deps (Supabase offline) responde indisponibilidade honesta", async () => {
  const r = await handleConsultationMessage(state(2), "1", CTX, null);
  assert.match(r.response, /Não consegui consultar a agenda/);
});

test("nome + nascimento na mesma mensagem ainda pedem o CPF", async () => {
  let captured: { birthDate?: string; document?: string; fullName: string } | null = null;
  const deps = makeDeps({
    upsertPatient: async input => { captured = input; return { id: "pat-new" }; },
  });
  const s = state(6, { patientStage: "name" });
  let r = await handleConsultationMessage(s, "Maria Silva 01/02/1990", CTX, deps);
  assert.equal(r.newState.data.birthDate, "1990-02-01");
  assert.match(r.response, /CPF/);
  assert.equal(r.newState.step, 6);

  r = await handleConsultationMessage(r.newState, "529.982.247-25", CTX, deps);
  assert.ok(captured);
  assert.equal(captured.fullName, "Maria Silva");
  assert.equal(captured.birthDate, "1990-02-01");
  assert.equal(captured.document, "52998224725");
  assert.equal(r.newState.step, 7);
});

test("CPF inválido é rejeitado e o fluxo pede correção", async () => {
  const deps = makeDeps();
  const s = state(6, { patientStage: "name", fullName: "Maria Silva" });
  const named = await handleConsultationMessage(s, "Maria Silva", CTX, deps);
  const r = await handleConsultationMessage(named.newState, "123.456.789-00", CTX, deps);
  assert.match(r.response, /não parece válido/i);
  assert.equal(r.newState.data.cpf, undefined);
  assert.equal(r.newState.step, 6);
});

test("nome + CPF + nascimento completos seguem direto para confirmação", async () => {
  let captured: { document?: string; birthDate?: string } | null = null;
  const deps = makeDeps({
    upsertPatient: async input => { captured = input; return { id: "pat-new" }; },
  });
  const s = state(6, { patientStage: "name" });
  const r = await handleConsultationMessage(s, "Maria Silva CPF 529.982.247-25 nascimento 01/02/1990", CTX, deps);
  assert.match(r.response, /Confirme sua solicitação/);
  assert.equal(r.newState.step, 7);
  assert.equal(captured?.document, "52998224725");
  assert.equal(captured?.birthDate, "1990-02-01");
});

test("opt-out explícito conclui cadastro sem CPF/nascimento", async () => {
  let captured: { document?: string; birthDate?: string } | null = null;
  const deps = makeDeps({
    upsertPatient: async input => { captured = input; return { id: "pat-new" }; },
  });
  const s = state(6, { patientStage: "name", fullName: "Maria Silva" });
  const named = await handleConsultationMessage(s, "Maria Silva", CTX, deps);
  const r = await handleConsultationMessage(named.newState, "prefiro não informar", CTX, deps);
  assert.match(r.response, /Confirme sua solicitação/);
  assert.equal(r.newState.step, 7);
  assert.equal(captured?.document, undefined);
});

test("dica de especialidade mais recente sobrescreve a anterior", async () => {
  const deps = makeProctoDeps();
  const s = state(1, { specialtyQuery: "gastroenterologia" });
  const r = await handleConsultationMessage(s, "na verdade quero proctologia, particular", CTX, deps);
  assert.equal(r.newState.data.specialtyQuery, "proctologia");
});

test("cancelamento na confirmação encerra o fluxo", async () => {
  const deps = makeDeps();
  const s = state(7, {
    specialtyId: SPEC.id, specialty: SPEC.name, patientId: "pat-1",
    slotId: SLOT.id, slotLabel: "x", modality: "particular", consultationType: "primeira",
  });
  const r = await handleConsultationMessage(s, "2", CTX, deps);
  assert.equal(r.newState.activeFlow, null);
  assert.match(r.response, /cancelada/i);
});

// ---------- Etapa 6 — linguagem natural ----------

const SPEC_PROCTO = { id: "spec-procto", name: "Proctologia / Coloproctologia" };
const SLOT_MON = { id: "slot-mon", startsAt: "2026-11-23T13:00:00.000Z", professionalName: "Dr. Teste", professionalId: PROF.id }; // seg 10h SP

function makeProctoDeps(overrides: Partial<ConsultationAgendaDeps> = {}): ConsultationAgendaDeps {
  return makeDeps({
    listSpecialties: async () => [SPEC_PROCTO],
    listSlots: async () => [SLOT, SLOT_MON],
    ...overrides,
  });
}

test("NL: 'consulta particular de proctologia' avança sem repetir dados", async () => {
  const deps = makeProctoDeps();
  // Mensagem inicial já traz modalidade + especialidade; falta só o tipo.
  let r = await handleConsultationMessage(state(1), "Quero marcar uma consulta particular de proctologia.", CTX, deps);
  assert.equal(r.newState.data.modality, "particular");
  assert.equal(r.newState.data.specialtyQuery, "proctologia");
  assert.match(r.response, /Primeira Consulta|Retorno/);
  assert.equal(r.newState.step, 2);

  // Resposta natural ao tipo → especialidade já resolvida pela pista,
  // pergunta apenas o que falta (profissional).
  r = await handleConsultationMessage(r.newState, "É minha primeira consulta.", CTX, deps);
  assert.equal(r.newState.data.consultationType, "primeira");
  assert.equal(r.newState.data.specialtyId, "spec-procto");
  assert.match(r.response, /Dr\. Teste/);
  assert.equal(r.newState.step, 4);

  r = await handleConsultationMessage(r.newState, "Pode ser com qualquer médico.", CTX, deps);
  assert.match(r.response, /Horários disponíveis/);
  assert.equal(r.newState.step, 5);
});

test("NL: mensagem única com tudo avança direto até horários", async () => {
  const deps = makeProctoDeps();
  const r = await handleConsultationMessage(
    state(1),
    "Quero uma consulta particular de proctologia, é minha primeira consulta, pode ser com qualquer médico",
    CTX, deps,
  );
  assert.equal(r.newState.data.modality, "particular");
  assert.equal(r.newState.data.consultationType, "primeira");
  assert.equal(r.newState.data.specialtyId, "spec-procto");
  assert.equal(r.newState.step, 5);
  assert.match(r.response, /Horários disponíveis/);
});

test("NL: 'já fui atendido antes' → retorno", async () => {
  const deps = makeProctoDeps();
  const r = await handleConsultationMessage(state(2), "Já fui atendido antes, é retorno.", CTX, deps);
  assert.equal(r.newState.data.consultationType, "retorno");
  assert.equal(r.newState.step, 3);
});

test("NL: preferência 'segunda de manhã' filtra horários reais", async () => {
  const deps = makeProctoDeps();
  const s = state(5, {
    specialtyId: SPEC_PROCTO.id, specialty: SPEC_PROCTO.name,
    professionalName: "Primeiro horário disponível", modality: "particular",
    consultationType: "primeira",
    slotOptions: [SLOT, SLOT_MON], slotView: [SLOT.id, SLOT_MON.id], slotOptionsAt: Date.now(),
  });
  const r = await handleConsultationMessage(s, "Prefiro segunda-feira de manhã.", CTX, deps);
  assert.equal(r.newState.step, 5);
  assert.match(r.response, /segunda-feira/);
  // Apenas o slot de segunda (10h) permanece na visão
  assert.deepEqual(r.newState.data.slotView, [SLOT_MON.id]);
});

test("NL: 'primeiro horário disponível' pula direto para identificação", async () => {
  const deps = makeProctoDeps();
  const s = state(5, {
    specialtyId: SPEC_PROCTO.id, specialty: SPEC_PROCTO.name,
    professionalName: "Primeiro horário disponível", modality: "particular",
    consultationType: "primeira",
    slotOptions: [SLOT, SLOT_MON], slotView: [SLOT.id, SLOT_MON.id], slotOptionsAt: Date.now(),
  });
  const r = await handleConsultationMessage(s, "Quero o primeiro horário disponível.", CTX, deps);
  assert.equal(r.newState.step, 6);
  assert.equal(r.newState.data.slotId, SLOT.id);
  assert.match(r.response, /nome completo/);
});

test("NL: paciente já identificado não tem nome pedido de novo", async () => {
  const deps = makeDeps();
  const s = state(6, {
    patientId: "pat-1", patientName: "Maria Silva",
    specialtyId: SPEC.id, specialty: SPEC.name, professionalName: PROF.name,
    slotId: SLOT.id, slotLabel: "x", modality: "particular", consultationType: "primeira",
  });
  const r = await handleConsultationMessage(s, "pode confirmar", CTX, deps);
  assert.equal(r.newState.step, 7);
  assert.match(r.response, /Confirme sua solicitação/);
});

test("NL: 'quero mudar o horário' volta à seleção sem perder paciente", async () => {
  const deps = makeDeps();
  const s = state(7, {
    specialtyId: SPEC.id, specialty: SPEC.name, professionalId: PROF.id,
    professionalName: PROF.name, modality: "particular", consultationType: "primeira",
    professionalOptions: [PROF],
    slotId: SLOT.id, slotLabel: "x", patientId: "pat-1", patientName: "Maria",
  });
  const r = await handleConsultationMessage(s, "Quero mudar o horário.", CTX, deps);
  assert.equal(r.newState.step, 5);
  assert.equal(r.newState.data.patientId, "pat-1");
  assert.equal(r.newState.data.slotId, undefined);
  assert.match(r.response, /Horários disponíveis/);
});

test("NL: 'prefiro outro médico' volta à escolha de profissional", async () => {
  const deps = makeDeps();
  const s = state(7, {
    specialtyId: SPEC.id, specialty: SPEC.name, professionalId: PROF.id,
    professionalName: PROF.name, modality: "particular", consultationType: "primeira",
    slotId: SLOT.id, slotLabel: "x", patientId: "pat-1", patientName: "Maria",
  });
  const r = await handleConsultationMessage(s, "Prefiro outro médico.", CTX, deps);
  assert.equal(r.newState.step, 4);
  assert.equal(r.newState.data.professionalName, undefined);
  assert.equal(r.newState.data.patientId, "pat-1");
});

test("NL: número fora de contexto não é interpretado como opção", async () => {
  const deps = makeProctoDeps();
  // No passo 2, "20" não é 1 nem 2 → repete a pergunta de tipo
  const r = await handleConsultationMessage(state(2), "20", CTX, deps);
  assert.equal(r.newState.step, 2);
  assert.match(r.response, /Primeira Consulta/);
});

// ---------- WA-AKG P0 — integridade de identidade do paciente ----------

const LEONARDO = { id: "pat-leonardo", fullName: "Leonardo da Silva Cardoso", document: null, birthDate: null, source: "XCLINIC" };
const IVANEIA_MSG = "Ivaneia Pereira da Silva";

function step5State(extra: Record<string, unknown> = {}) {
  return state(5, {
    specialtyId: SPEC.id, specialty: SPEC.name, professionalId: PROF.id,
    professionalName: PROF.name, modality: "particular", consultationType: "primeira",
    slotOptions: [SLOT], slotView: [SLOT.id], slotOptionsAt: Date.now(),
    ...extra,
  });
}

test("P0: sobrenome comum NÃO vincula terceiro paciente ao cadastro errado", async () => {
  // Cenário CDA6C45A: telefone compartilhado com Leonardo; Ivaneia informa
  // o próprio nome — o vínculo com Leonardo é proibido.
  const candidates = [
    LEONARDO,
    { id: "pat-maria", fullName: "Maria Souza", document: null, source: "WA_AKG" },
  ];
  let requestedPatient: string | undefined;
  const deps = makeDeps({
    findPatientsByPhone: async () => candidates,
    requestAppointment: async input => { requestedPatient = input.patientId; return { id: "req-x", status: "PENDING", idempotent: false }; },
  });

  let r = await handleConsultationMessage(step5State(), "1", CTX, deps);
  assert.equal(r.newState.data.patientStage, "choose");

  // Nome de terceiro com sobrenome em comum ("Silva") não pode casar.
  r = await handleConsultationMessage(r.newState, IVANEIA_MSG, CTX, deps);
  assert.notEqual(r.newState.data.patientId, "pat-leonardo");
  assert.equal(r.newState.data.patientId, undefined);
  assert.equal(r.newState.data.patientStage, "documents");

  // Cadastro próprio conclui com o nome declarado — nunca com o alheio.
  r = await handleConsultationMessage(r.newState, "111.444.777-35 12/05/1988", CTX, deps);
  assert.equal(r.newState.data.patientId, "pat-new");
  assert.equal(r.newState.data.patientName, IVANEIA_MSG);
  assert.equal(r.newState.data.patientVerification, "pendente");

  r = await handleConsultationMessage(r.newState, "1", CTX, deps);
  assert.equal(requestedPatient, "pat-new");
});

test("P0: nome exato do candidato sem documento exige CPF antes de vincular", async () => {
  const candidates = [LEONARDO, { id: "pat-maria", fullName: "Maria Souza", document: null, source: "WA_AKG" }];
  const deps = makeDeps({ findPatientsByPhone: async () => candidates });
  let r = await handleConsultationMessage(step5State(), "1", CTX, deps);
  r = await handleConsultationMessage(r.newState, "Leonardo da Silva Cardoso", CTX, deps);
  // Sem documento/nascimento no cadastro, o vínculo exige CPF.
  assert.equal(r.newState.data.patientStage, "cpf");
  assert.equal(r.newState.data.patientId, undefined);
  r = await handleConsultationMessage(r.newState, "111.444.777-35", CTX, deps);
  assert.equal(r.newState.data.patientId, "pat-leonardo");
  assert.equal(r.newState.data.patientVerification, "pendente");
  assert.equal(r.newState.step, 7);
});

test("P0: 'pular' na verificação NÃO vincula ao cadastro encontrado", async () => {
  const candidate = { ...LEONARDO, document: "12345678901" };
  let upsertedName: string | undefined;
  const deps = makeDeps({
    findPatientsByPhone: async () => [candidate],
    upsertPatient: async input => { upsertedName = input.fullName; return { id: "pat-new" }; },
  });
  let r = await handleConsultationMessage(step5State(), "1", CTX, deps);
  assert.equal(r.newState.data.patientStage, "confirm");
  r = await handleConsultationMessage(r.newState, "1", CTX, deps); // sim → verify (tem CPF)
  assert.equal(r.newState.data.patientStage, "verify");
  r = await handleConsultationMessage(r.newState, "pular", CTX, deps);
  assert.notEqual(r.newState.data.patientId, "pat-leonardo");
  assert.equal(r.newState.data.patientStage, "name");
  // Nome declarado diferente gera paciente próprio WA_AKG.
  r = await handleConsultationMessage(r.newState, IVANEIA_MSG, CTX, deps);
  r = await handleConsultationMessage(r.newState, "111.444.777-35 12/05/1988", CTX, deps);
  assert.equal(upsertedName, IVANEIA_MSG);
  assert.equal(r.newState.data.patientId, "pat-new");
});

test("P0: CPF divergente do cadastro volta à coleta de nome", async () => {
  const candidate = { ...LEONARDO, document: "12345678901" };
  const deps = makeDeps({ findPatientsByPhone: async () => [candidate] });
  let r = await handleConsultationMessage(step5State(), "1", CTX, deps);
  r = await handleConsultationMessage(r.newState, "1", CTX, deps);
  assert.equal(r.newState.data.patientStage, "verify");
  r = await handleConsultationMessage(r.newState, "529.982.247-25", CTX, deps);
  assert.equal(r.newState.data.patientId, undefined);
  assert.equal(r.newState.data.patientStage, "name");
});

test("P0: nascimento divergente do cadastro volta à coleta de nome", async () => {
  const candidate = { ...LEONARDO, birthDate: "1980-01-01" };
  const deps = makeDeps({ findPatientsByPhone: async () => [candidate] });
  let r = await handleConsultationMessage(step5State(), "1", CTX, deps);
  r = await handleConsultationMessage(r.newState, "1", CTX, deps);
  r = await handleConsultationMessage(r.newState, "15/06/1990", CTX, deps);
  assert.equal(r.newState.data.patientId, undefined);
  assert.equal(r.newState.data.patientStage, "name");
});

test("P0: CPF+nascimento conferidos vinculam com verificação confirmada", async () => {
  const candidate = { ...LEONARDO, document: "12345678901", birthDate: "1980-01-01" };
  const deps = makeDeps({ findPatientsByPhone: async () => [candidate] });
  let r = await handleConsultationMessage(step5State(), "1", CTX, deps);
  r = await handleConsultationMessage(r.newState, "1", CTX, deps);
  r = await handleConsultationMessage(r.newState, "123.456.789-01", CTX, deps);
  assert.equal(r.newState.data.patientId, "pat-leonardo");
  assert.equal(r.newState.data.patientVerification, "confirmado");
});

test("P0: patient_id residual de outro telefone é descartado", async () => {
  const deps = makeDeps({ findPatientsByPhone: async () => [] });
  const s = state(6, {
    patientId: "pat-leonardo", patientName: "Leonardo da Silva Cardoso",
    patientPhone: "5511000000000", patientVerification: "confirmado",
    specialtyId: SPEC.id, specialty: SPEC.name, professionalName: PROF.name,
    slotId: SLOT.id, slotLabel: "x", modality: "particular", consultationType: "primeira",
  });
  // CTX.phone = 5511999990000 ≠ patientPhone → vínculo inválido.
  const r = await handleConsultationMessage(s, "qualquer coisa", CTX, deps);
  assert.equal(r.newState.data.patientId, undefined);
  assert.equal(r.newState.data.patientName, undefined);
  assert.equal(r.newState.data.patientVerification, undefined);
  assert.equal(r.newState.step, 6);
});

test("P0: confirmação exibe o paciente vinculado", async () => {
  const deps = makeDeps();
  const s = state(6, {
    patientId: "pat-1", patientName: "Maria Silva", patientPhone: "5511999990000",
    specialtyId: SPEC.id, specialty: SPEC.name, professionalName: PROF.name,
    slotId: SLOT.id, slotLabel: "x", modality: "particular", consultationType: "primeira",
  });
  const r = await handleConsultationMessage(s, "pode confirmar", CTX, deps);
  assert.match(r.response, /Paciente: Maria Silva/);
});

test("menu: mensagem NL dispara o fluxo de consultas já com pistas", async () => {
  const option = detectMenuOption("Quero marcar uma consulta particular de proctologia.");
  assert.equal(option?.id, "consultations");
  assert.equal(option?.via, "text");

  const deps = makeProctoDeps();
  const r = await handleMenuOption(
    option!,
    [],
    null,
    async () => { throw new Error("SQL Server não deve ser chamado neste fluxo"); },
    { context: CTX, agenda: deps },
    "Quero marcar uma consulta particular de proctologia.",
  );
  assert.equal(r.newState.activeFlow, "consultations");
  // Modalidade e especialidade já entendidas; falta apenas o tipo de consulta
  assert.equal(r.newState.data.modality, "particular");
  assert.equal(r.newState.step, 2);
  assert.match(r.response, /Primeira Consulta/);
});

test("convênio: plano fora da lista é recusado e o fluxo continua aguardando", async () => {
  const deps = makeDeps({
    listConvenios: async () => [
      { id: "c1", name: "Unimed DEMO" },
      { id: "c2", name: "Bradesco DEMO" },
      { id: "c3", name: "SulAmerica DEMO" },
    ],
  });
  const awaiting = state(1, { modality: "convenio", awaitingPlanName: true });

  // Plano não atendido → resposta de recusa; fluxo segue aguardando o nome
  let r = await handleConsultationMessage(awaiting, "Iasep", CTX, deps);
  assert.match(r.response, /não encontrei o plano/i);
  assert.match(r.response, /Unimed, Bradesco, SulAmerica/);
  assert.equal(r.newState.data.awaitingPlanName, true);
  assert.equal(r.newState.data.convenioName, undefined);

  // Plano válido → segue o fluxo com o nome canônico do catálogo
  r = await handleConsultationMessage(r.newState, "Unimed", CTX, deps);
  assert.equal(r.newState.data.convenioName, "Unimed");
  assert.equal(r.newState.data.awaitingPlanName, false);
  assert.match(r.response, /Primeira Consulta/);
});
