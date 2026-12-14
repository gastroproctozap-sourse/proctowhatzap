import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";
import {
  GREETING_REPLY,
  FAREWELL_REPLY,
  SIDE_QUESTION_FLOW_REMINDER,
  NEXT_NEED_REPLY,
  HUMAN_ACCEPT_REPLY,
  EXIT_CONFIRM_REPLY,
  EXIT_DECLINE_REPLY,
  MAIN_MENU_REPLY,
} from "../../src/lib/clinic/conversation-style";
import type { KnowledgeSource } from "../../src/lib/knowledge/rag";

const CLINIC = "style-test-clinic";
const OWNER = "style-owner";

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
    retrieveKnowledge: async () => [
      { document_id: "d1", version: 1, title: "Preços", source: "base", content: "Consulta particular: R$ 350,00", similarity: 0.9 } as KnowledgeSource,
    ],
    generateClinicReply: async () => ({ message: { role: "assistant" as const, content: "A consulta particular custa R$ 350,00 [1]." } }),
    clinicQuery: async () => ({}),
    consultationAgenda: null,
  } as unknown as typeof attendanceDependencies;
  return { deps, conversations };
}

const flowStates = getFlowStateStore();
const flowKey = (conversationId: string) => `${CLINIC}:${OWNER}:${conversationId}`;

const consultationsState = (overrides: Partial<ConversationFlowState> = {}): ConversationFlowState => ({
  activeFlow: "consultations",
  data: { specialty: "Gastroenterologia" },
  step: 4,
  lastQuestion: "slot_selection",
  ...overrides,
});

let seq = 0;
const nextRequest = () => `req-style-${++seq}`;

test("saudação pura recebe acolhimento com opções, sem menu", async () => {
  const { deps } = fakeDeps();
  const r = await attend({ ownerId: OWNER, conversationId: "conv-greet", requestId: nextRequest(), message: "Bom dia" }, deps);
  assert.equal(r.message.content, GREETING_REPLY);
  assert.match(r.message.content, /Procto Gastro/);
  assert.match(r.message.content, /Como posso ajudar/);
});

test("despedida recebe encerramento cordial e limpa fluxo ativo", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-bye";
  await flowStates.set(flowKey(cid), consultationsState());
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Não, obrigado." }, deps);
  assert.equal(r.message.content, FAREWELL_REPLY);
  assert.equal(await flowStates.get(flowKey(cid)), null);
});

test("pergunta lateral durante consulta é respondida via RAG e fluxo é preservado", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-side";
  await flowStates.set(flowKey(cid), consultationsState());

  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quanto custa uma consulta com gastro?" }, deps);
  assert.match(r.message.content, /R\$ 350,00/);
  assert.ok(r.message.content.includes(SIDE_QUESTION_FLOW_REMINDER.trim().slice(0, 30)));

  // Fluxo continua ativo — próxima mensagem de fluxo não vira RAG
  const after = await flowStates.get(flowKey(cid));
  assert.equal(after?.activeFlow, "consultations");
  const r2 = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "de manhã?" }, deps);
  assert.doesNotMatch(r2.message.content, /R\$ 350,00/);
});

test("pergunta lateral sem fonte aprovada não inventa preço e preserva fluxo", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-side-nokb";
  await flowStates.set(flowKey(cid), consultationsState({ step: 2 }));
  const noKb = {
    ...deps,
    retrieveKnowledge: async () => [],
    generateClinicReply: async () => { throw new Error("LLM não deveria ser chamado sem fontes"); },
  } as typeof attendanceDependencies;
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Vocês têm estacionamento gratuito?" }, noKb);
  assert.match(r.message.content, /fontes aprovadas/);
  assert.ok(!/R\$|gratuito confirmado/i.test(r.message.content.replace(/estacionamento gratuito\?/i, "")));
  assert.ok(r.message.content.includes("Continuamos no seu agendamento"));
  assert.equal((await flowStates.get(flowKey(cid)))?.activeFlow, "consultations");
});

test("pergunta lateral composta captura preferência de horário no fluxo", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-side-pref";
  await flowStates.set(flowKey(cid), consultationsState({ step: 5 }));
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quanto custa a consulta? Só posso pela manhã." }, deps);
  assert.match(r.message.content, /R\$ 350,00/);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.data.slotPreference?.period, "manha");
});

test("pergunta informativa durante fluxo de exames vai ao RAG sem encerrar o fluxo", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-side-exams";
  await flowStates.set(flowKey(cid), { activeFlow: "exams", data: {}, step: 1 });

  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quanto custa esse exame?" }, deps);
  assert.match(r.message.content, /R\$ 350,00/);
  // O fluxo de exames NÃO foi encerrado pela pergunta lateral — antes da
  // correção, qualquer continuação caía no stub que mandava à recepção.
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "exams");
});

test("fluxo de exames residual não sequestra pedido explícito de consulta composta", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-stale-exams";
  // Estado residual: paciente abriu fluxo de exames dentro do TTL de 24h.
  await flowStates.set(flowKey(cid), { activeFlow: "exams", data: {}, step: 1 });

  const r = await attend({
    ownerId: OWNER, conversationId: cid, requestId: nextRequest(),
    message: "Quero marcar uma consulta com gastro amanhã de manhã, mas antes queria saber quanto custa.",
  }, deps);
  // Responde o preço via RAG + oferece agenda — NUNCA o stub de exames.
  assert.doesNotMatch(r.message.content, /entre em contato com a recepção/i);
  assert.match(r.message.content, /R\$ 350,00/);
  assert.match(r.message.content, /horários disponíveis/);
  // Fluxo de exames obsoleto foi encerrado; dicas de agenda preservadas.
  assert.equal(await flowStates.get(flowKey(cid)), null);
  const hints = await flowStates.get(`${flowKey(cid)}:hints`);
  assert.equal(hints?.data.specialtyQuery, "gastroenterologia");
  assert.equal(hints?.data.slotPreference?.period, "manha");
});

test("fluxo de exames residual não sequestra novo pedido de exames", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-stale-exams2";
  await flowStates.set(flowKey(cid), { activeFlow: "exams", data: {}, step: 1 });
  const r = await attend({
    ownerId: OWNER, conversationId: cid, requestId: nextRequest(),
    message: "Quero agendar colonoscopia.",
  }, deps);
  // Reinicia o fluxo de exames (consulta disponibilidade real) — não o stub.
  assert.doesNotMatch(r.message.content, /orientações de preparo específicas/);
});

test("resposta 'colonoscopia' durante fluxo de exames é continuação, não reinício", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-exams-colono";
  // Estado como ficaria após a pergunta inicial sobre exames.
  await flowStates.set(flowKey(cid), { activeFlow: "exams", data: {}, step: 1 });
  const r = await attend({
    ownerId: OWNER, conversationId: cid, requestId: nextRequest(),
    message: "colonoscopia",
  }, deps);
  // Continuação do fluxo de exames — NUNCA a resposta inicial repetida
  // ("não foi possível consultar os exames disponíveis...").
  assert.doesNotMatch(r.message.content, /não foi possível consultar os exames/i);
  assert.doesNotMatch(r.message.content, /tipos de exames disponíveis são/i);
});

test("nome de exame seguido de horário escolhido conclui com orientação de recepção", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-exams-pick";
  await flowStates.set(flowKey(cid), {
    activeFlow: "exams",
    data: {
      examType: "Colonoscopia",
      examProcedureId: "proc-colono",
      modality: "particular",
      slotOptions: [{ id: "slot-1", startsAt: "2026-12-08T09:30:00-03:00", professionalName: "Dr. Demo" }],
      slotOptionsAt: Date.now(),
    },
    step: 2,
  });
  const r = await attend({
    ownerId: OWNER, conversationId: cid, requestId: nextRequest(),
    message: "1",
  }, deps);
  assert.match(r.message.content, /Colonoscopia/);
  assert.match(r.message.content, /08\/12.*09:30/);
  assert.match(r.message.content, /nome completo e CPF/);
  const r2 = await attend({
    ownerId: OWNER, conversationId: cid, requestId: nextRequest(),
    message: "Maria Silva Souza 529.982.247-25",
  }, deps);
  assert.match(r2.message.content, /recepção|protocolo/i);
  assert.equal(await flowStates.get(flowKey(cid)), null);
});

test("fluxo de exames é encerrado por intenção de consulta", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-exams-switch";
  await flowStates.set(flowKey(cid), { activeFlow: "exams", data: {}, step: 1 });
  const r = await attend({
    ownerId: OWNER, conversationId: cid, requestId: nextRequest(),
    message: "quero agendar uma consulta com gastro",
  }, deps);
  assert.equal((await flowStates.get(flowKey(cid)))?.activeFlow, "consultations");
});

test("intenção composta responde via RAG, oferece agenda e guarda dicas", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-compound";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quero agendar uma consulta, mas antes: qual o valor da consulta de gastro?" }, deps);
  assert.match(r.message.content, /R\$ 350,00/);
  assert.match(r.message.content, /horários disponíveis/);
  const hints = await flowStates.get(`${flowKey(cid)}:hints`);
  assert.equal(hints?.data.specialtyQuery, "gastroenterologia");
});

test("dicas guardadas entram no fluxo de consultas e são consumidas", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-hints";
  await flowStates.set(`${flowKey(cid)}:hints`, {
    activeFlow: "consultations",
    data: { slotPreference: { period: "manha" }, specialtyQuery: "gastroenterologia" },
    step: 1,
  });
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "quero agendar uma consulta" }, deps);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.data.specialtyQuery, "gastroenterologia");
  assert.equal(st?.data.slotPreference?.period, "manha");
  assert.equal(await flowStates.get(`${flowKey(cid)}:hints`), null);
});

test("despedida limpa dicas guardadas", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-bye-hints";
  await flowStates.set(`${flowKey(cid)}:hints`, { activeFlow: "consultations", data: { slotPreference: { period: "tarde" } }, step: 1 });
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "tchau, obrigado" }, deps);
  assert.equal(await flowStates.get(`${flowKey(cid)}:hints`), null);
});

test("novo assunto após despedida funciona normalmente", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-newtopic";
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Não, obrigado." }, deps);
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "quero agendar" }, deps);
  // Sem fluxo ativo e sem opção de menu por texto, cai no caminho normal
  // (identificação/RAG) — o importante é não repetir saudação/despedida.
  assert.notEqual(r.message.content, GREETING_REPLY);
  assert.notEqual(r.message.content, FAREWELL_REPLY);
});

const CONTINUE_OFFER_TEXT = "Recebemos sua solicitação. Protocolo: CDA6C45A.\n\nPosso ajudar você com mais alguma coisa?";

function seedOfferConversation(cid: string) {
  const { deps, conversations } = fakeDeps();
  conversations.set(OWNER + ":" + cid, {
    messages: [
      { role: "user", content: "quero agendar consulta" },
      { role: "assistant", content: CONTINUE_OFFER_TEXT },
    ],
    version: 2,
  });
  return deps;
}

test("\"sim\" após oferta de continuidade gera próxima necessidade, não RAG", async () => {
  const deps = seedOfferConversation("conv-offer-sim");
  const r = await attend({ ownerId: OWNER, conversationId: "conv-offer-sim", requestId: nextRequest(), message: "sim" }, deps);
  assert.match(r.message.content, /Como posso ajudar agora/);
  assert.doesNotMatch(r.message.content, /R$|fontes aprovadas/);
});

test("\"não\" após oferta de continuidade encerra cordialmente", async () => {
  const deps = seedOfferConversation("conv-offer-nao");
  const r = await attend({ ownerId: OWNER, conversationId: "conv-offer-nao", requestId: nextRequest(), message: "não" }, deps);
  assert.equal(r.message.content, FAREWELL_REPLY);
});

test("pedido de alteração de horário vai ao contexto operacional, não ao RAG", async () => {
  const deps = seedOfferConversation("conv-offer-change");
  const r = await attend({ ownerId: OWNER, conversationId: "conv-offer-change", requestId: nextRequest(), message: "Quero o horário das 10h do dia 25." }, deps);
  assert.match(r.message.content, /recepção/);
  assert.match(r.message.content, /não posso trocar automaticamente/);
  assert.doesNotMatch(r.message.content, /R$|fontes aprovadas/);
});

test("alteração de agenda sem fluxo ativo também vai ao operacional", async () => {
  const { deps } = fakeDeps();
  const r = await attend({ ownerId: OWNER, conversationId: "conv-change-free", requestId: nextRequest(), message: "quero remarcar minha consulta" }, deps);
  assert.match(r.message.content, /recepção/);
  assert.doesNotMatch(r.message.content, /R$|fontes aprovadas/);
});

test("nova pergunta após oferta segue o atendimento normal", async () => {
  const deps = seedOfferConversation("conv-offer-q");
  const r = await attend({ ownerId: OWNER, conversationId: "conv-offer-q", requestId: nextRequest(), message: "Quanto custa a consulta?" }, deps);
  assert.match(r.message.content, /R\$ 350,00/);
});

// ---------- WA-AKG P0 — "sim" após oferta de atendente ----------

const HUMAN_OFFER_TEXT = NEXT_NEED_REPLY;

function seedHumanOfferConversation(cid: string) {
  const { deps, conversations } = fakeDeps();
  conversations.set(OWNER + ":" + cid, {
    messages: [
      { role: "user", content: "quero agendar consulta" },
      { role: "assistant", content: HUMAN_OFFER_TEXT },
    ],
    version: 2,
  });
  return deps;
}

test("\"sim\" após oferta de atendente aceita transferência (humanHandoff)", async () => {
  const deps = seedHumanOfferConversation("conv-human-sim");
  const r = await attend({ ownerId: OWNER, conversationId: "conv-human-sim", requestId: nextRequest(), message: "sim" }, deps);
  assert.match(r.message.content, /encaminhar para um atendente/i);
  assert.equal((r as { humanHandoff?: boolean }).humanHandoff, true);
});

test("\"sim\" duplicado na mesma requisição é idempotente", async () => {
  const deps = seedHumanOfferConversation("conv-human-dupe");
  const rid = nextRequest();
  const r1 = await attend({ ownerId: OWNER, conversationId: "conv-human-dupe", requestId: rid, message: "sim" }, deps);
  const r2 = await attend({ ownerId: OWNER, conversationId: "conv-human-dupe", requestId: rid, message: "sim" }, deps);
  assert.equal(r1.message.content, r2.message.content);
});

test("\"não\" após oferta de atendente recusa cordialmente", async () => {
  const deps = seedHumanOfferConversation("conv-human-nao");
  const r = await attend({ ownerId: OWNER, conversationId: "conv-human-nao", requestId: nextRequest(), message: "não" }, deps);
  assert.match(r.message.content, /Seguimos por aqui/);
  assert.equal((r as { humanHandoff?: boolean }).humanHandoff, undefined);
});

test("resposta fora de sim/não após oferta de atendente segue fluxo normal", async () => {
  const deps = seedHumanOfferConversation("conv-human-other");
  const r = await attend({ ownerId: OWNER, conversationId: "conv-human-other", requestId: nextRequest(), message: "Quanto custa a consulta?" }, deps);
  assert.match(r.message.content, /R\$ 350,00/);
});

// ---------- Roteamento de agendamento em linguagem natural ----------

const DEMO_IDENTIFICATION = /ambiente demo|identifica[cç][aã]o no ambiente/i;

test("NL: 'Quero agendar com o gastro.' entra no fluxo de consultas, não na identificação demo", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-nl-gastro";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quero agendar com o gastro." }, deps);
  assert.doesNotMatch(r.message.content, DEMO_IDENTIFICATION);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.data.specialtyQuery, "gastroenterologia");
});

test("NL: 'Marcar gastro.' entra no fluxo de consultas", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-nl-marcar-gastro";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Marcar gastro." }, deps);
  assert.doesNotMatch(r.message.content, DEMO_IDENTIFICATION);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.data.specialtyQuery, "gastroenterologia");
});

test("NL: 'Quero marcar uma consulta.' entra no fluxo de consultas", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-nl-consulta";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quero marcar uma consulta." }, deps);
  assert.doesNotMatch(r.message.content, DEMO_IDENTIFICATION);
  assert.equal((await flowStates.get(flowKey(cid)))?.activeFlow, "consultations");
});

test("NL: 'Quero agendar um exame.' entra no fluxo de exames", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-nl-exame";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quero agendar um exame." }, deps);
  assert.doesNotMatch(r.message.content, DEMO_IDENTIFICATION);
  assert.equal((await flowStates.get(flowKey(cid)))?.activeFlow, "exams");
});

test("NL: 'Quero fazer uma pHmetria.' entra no fluxo de exames", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-nl-phmetria";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quero fazer uma pHmetria." }, deps);
  assert.doesNotMatch(r.message.content, DEMO_IDENTIFICATION);
  assert.equal((await flowStates.get(flowKey(cid)))?.activeFlow, "exams");
});

test("NL: 'Preciso agendar uma colonoscopia.' vai para exames, não para consultas", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-nl-colono";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Preciso agendar uma colonoscopia." }, deps);
  assert.doesNotMatch(r.message.content, DEMO_IDENTIFICATION);
  assert.equal((await flowStates.get(flowKey(cid)))?.activeFlow, "exams");
});

test("NL: pergunta de preço NÃO inicia agendamento nem identificação", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-nl-preco";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quanto custa a consulta de gastro?" }, deps);
  assert.match(r.message.content, /R\$ 350,00/);
  assert.doesNotMatch(r.message.content, DEMO_IDENTIFICATION);
  assert.equal(await flowStates.get(flowKey(cid)), null);
});

test("NL: 'Preparo de pHmetria.' vai ao RAG, não ao fluxo de agenda", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-nl-preparo";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Preparo de pHmetria." }, deps);
  assert.doesNotMatch(r.message.content, DEMO_IDENTIFICATION);
  assert.equal(await flowStates.get(flowKey(cid)), null);
});

test("NL: 'quero saber o valor da consulta' é informativo, não pedido de agenda", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-nl-saber-valor";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "quero saber o valor da consulta" }, deps);
  assert.doesNotMatch(r.message.content, DEMO_IDENTIFICATION);
  assert.equal(await flowStates.get(flowKey(cid)), null);
});

test("NL: erro/variação — 'Quero agendar consulta com o gastroenterologista'", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-nl-gastro-full";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quero agendar consulta com o gastroenterologista" }, deps);
  assert.doesNotMatch(r.message.content, DEMO_IDENTIFICATION);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.data.specialtyQuery, "gastroenterologia");
});

test("NL: 'Quero marcar um retorno.' preserva tipo retorno no fluxo", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-nl-retorno";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quero marcar um retorno." }, deps);
  assert.doesNotMatch(r.message.content, DEMO_IDENTIFICATION);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.data.consultationType, "retorno");
});

test("NL: pedido de agenda com '?' final não vira pergunta composta", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-nl-q";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quero agendar com o gastro?" }, deps);
  assert.doesNotMatch(r.message.content, DEMO_IDENTIFICATION);
  assert.doesNotMatch(r.message.content, /horários disponíveis — é só me dizer/);
  assert.equal((await flowStates.get(flowKey(cid)))?.activeFlow, "consultations");
});

test("composta sem '?': preço respondido via RAG, dicas de agenda preservadas", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-compound-nq";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quero marcar com o gastro, mas antes queria saber o preço. Só posso pela manhã." }, deps);
  assert.match(r.message.content, /R\$ 350,00/);
  assert.match(r.message.content, /horários disponíveis/);
  const hints = await flowStates.get(`${flowKey(cid)}:hints`);
  assert.equal(hints?.data.specialtyQuery, "gastroenterologia");
  assert.equal(hints?.data.slotPreference?.period, "manha");
});

const SCHEDULE_OFFER_TEXT =
  "A consulta de gastroenterologia custa R$ 350,00.\n\nSe quiser, já posso verificar os horários disponíveis — é só me dizer a especialidade e sua preferência.";

function seedScheduleOfferConversation(cid: string) {
  const { deps, conversations } = fakeDeps();
  conversations.set(OWNER + ":" + cid, {
    messages: [
      { role: "user", content: "Quero marcar com o gastro, mas antes queria saber o preço. Só posso pela manhã." },
      { role: "assistant", content: SCHEDULE_OFFER_TEXT },
    ],
    version: 2,
  });
  return deps;
}

test("\"sim\" após oferta de agendamento retoma o fluxo de consultas", async () => {
  const deps = seedScheduleOfferConversation("conv-sched-offer-sim");
  const cid = "conv-sched-offer-sim";
  await flowStates.set(`${flowKey(cid)}:hints`, {
    activeFlow: "consultations",
    data: { specialtyQuery: "gastroenterologia", slotPreference: { period: "manha" } },
    step: 1,
  });
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "sim" }, deps);
  assert.doesNotMatch(r.message.content, /R\$|fontes aprovadas/);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.data.specialtyQuery, "gastroenterologia");
  assert.equal(st?.data.slotPreference?.period, "manha");
  assert.equal(await flowStates.get(`${flowKey(cid)}:hints`), null);
});

test("\"sim\" duplicado após oferta de agendamento é idempotente", async () => {
  const deps = seedScheduleOfferConversation("conv-sched-offer-dupe");
  const rid = nextRequest();
  const r1 = await attend({ ownerId: OWNER, conversationId: "conv-sched-offer-dupe", requestId: rid, message: "sim" }, deps);
  const r2 = await attend({ ownerId: OWNER, conversationId: "conv-sched-offer-dupe", requestId: rid, message: "sim" }, deps);
  assert.equal(r1.message.content, r2.message.content);
});

test("\"não\" após oferta de agendamento recusa cordialmente", async () => {
  const deps = seedScheduleOfferConversation("conv-sched-offer-nao");
  const r = await attend({ ownerId: OWNER, conversationId: "conv-sched-offer-nao", requestId: nextRequest(), message: "não" }, deps);
  assert.match(r.message.content, /Sem problema/);
  assert.equal(await flowStates.get(flowKey("conv-sched-offer-nao")), null);
});

// ---------- Aceite composto da oferta de agenda (incidente real) ----------

for (const [label, acceptMsg] of [
  ["sim composto real", "Sim, pode verificar os horários."],
  ["pode procurar", "Pode procurar para mim."],
  ["tem horário", "Tem algum horário?"],
  ["quero ver", "Quero ver."],
  ["pode ser", "Pode ser."],
  ["veja para mim", "Veja para mim."],
] as const) {
  test(`aceite "${label}" retoma consultas com contexto, sem fallback genérico`, async () => {
    const cid = `conv-sched-accept-${label.replace(/\W+/g, "-")}`;
    const deps = seedScheduleOfferConversation(cid);
    await flowStates.set(`${flowKey(cid)}:hints`, {
      activeFlow: "consultations",
      data: { specialtyQuery: "gastroenterologia", slotPreference: { period: "manha", date: "2026-11-27" } },
      step: 1,
    });
    const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: acceptMsg }, deps);
    assert.doesNotMatch(r.message.content, /financeiro|localiza[cç][aã]o|hor[aá]rios de funcionamento/i);
    const st = await flowStates.get(flowKey(cid));
    assert.equal(st?.activeFlow, "consultations");
    assert.equal(st?.data.specialtyQuery, "gastroenterologia");
    assert.equal(st?.data.slotPreference?.period, "manha");
    assert.equal(st?.data.slotPreference?.date, "2026-11-27");
  });
}

test("sequência real: composta → oferta contextual → aceite com ack humanizado", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-real-sequence";
  const r1 = await attend({
    ownerId: OWNER, conversationId: cid, requestId: nextRequest(),
    message: "Quero marcar uma consulta com gastro amanhã de manhã, mas antes queria saber quanto custa.",
  }, deps);
  assert.match(r1.message.content, /R\$ 350,00/);
  // Oferta contextualizada — não pede de novo o que já foi informado.
  assert.match(r1.message.content, /horários disponíveis de gastroenterologia/i);
  assert.doesNotMatch(r1.message.content, /me dizer a especialidade/i);

  const r2 = await attend({
    ownerId: OWNER, conversationId: cid, requestId: nextRequest(),
    message: "Sim, pode verificar os horários.",
  }, deps);
  assert.match(r2.message.content, /Vou verificar os horários de gastroenterologia/i);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
});

test("memória: 'Tem para dia 20/12?' em fluxo de consultas muda a preferência de data, não vai ao RAG", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-memory-date-change";
  await flowStates.set(flowKey(cid), consultationsState({
    step: 5,
    lastQuestion: "slot_selection",
    data: {
      specialty: "Gastroenterologia",
      specialtyQuery: "gastroenterologia",
      slotPreference: { date: "2026-11-27", period: "manha" },
      slotOptions: [
        { id: "s1", startsAt: "2026-12-20T12:00:00Z", professionalName: "Dra. Ana" }, // 09:00 Belém, 20/12
        { id: "s2", startsAt: "2026-12-21T12:00:00Z", professionalName: "Dr. Bia" }, // outro dia
      ],
      slotOptionsAt: Date.now(),
      slotView: ["s1", "s2"],
    },
  }));
  const r = await attend({
    ownerId: OWNER, conversationId: cid, requestId: nextRequest(),
    message: "Tem para dia 20/12?",
  }, deps);
  // Agenda, não RAG de preço/preparo.
  assert.doesNotMatch(r.message.content, /R\$|preparo|custa/i);
  assert.match(r.message.content, /Horários conforme sua preferência/i);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  // Última preferência prevalece: data atualizada, período preservado.
  assert.equal(st?.data.slotPreference?.date, "2026-12-20");
  assert.equal(st?.data.slotPreference?.period, "manha");
});

test("memória: 'Quanto custa?' durante fluxo de consultas responde via RAG e preserva o estado", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-memory-side-question";
  await flowStates.set(flowKey(cid), consultationsState({
    step: 5,
    data: {
      specialtyQuery: "gastroenterologia",
      slotPreference: { date: "2026-12-20", period: "manha" },
      slotOptions: [{ id: "s1", startsAt: "2026-12-20T12:00:00Z", professionalName: "Dra. Ana" }],
      slotView: ["s1"],
    },
  }));
  const r = await attend({
    ownerId: OWNER, conversationId: cid, requestId: nextRequest(),
    message: "Quanto custa?",
  }, deps);
  assert.match(r.message.content, /R\$ 350,00/);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.data.slotPreference?.date, "2026-12-20");
});

test("oferta expirada (>24h) não é reativada por 'sim' tardio", async () => {
  const cid = "conv-sched-offer-expired";
  const { deps, conversations } = fakeDeps();
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
  conversations.set(OWNER + ":" + cid, {
    messages: [
      { role: "user", content: "quero marcar com o gastro, mas antes queria saber o preço." },
      { role: "assistant", content: SCHEDULE_OFFER_TEXT, created_at: old } as StoredMessage,
    ],
    version: 2,
  });
  await flowStates.set(`${flowKey(cid)}:hints`, {
    activeFlow: "consultations",
    data: { specialtyQuery: "gastroenterologia" },
    step: 1,
  });
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "sim" }, deps);
  // Oferta vencida: "sim" não retoma o fluxo — segue o caminho normal.
  const st = await flowStates.get(flowKey(cid));
  assert.notEqual(st?.activeFlow, "consultations");
});

// ---------- Motor de interpretação semântica (intent-engine) ----------

test("ambiguidade 'quero fazer gastro' → esclarecimento, sem fluxo nem RAG", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-ambig-gastro";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quero fazer gastro." }, deps);
  assert.match(r.message.content, /consulta com gastroenterologia|exame ou procedimento/);
  assert.equal(await flowStates.get(flowKey(cid)), null);
});

test("'quero consulta gastro amanhã cedo' entra no fluxo com data e período semeados", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-nl-date";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quero consulta gastro amanhã cedo" }, deps);
  // Sem agenda deps → fluxo responde etapa de modalidade, mas o estado
  // carrega as preferências extraídas.
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.data.specialtyQuery, "gastroenterologia");
  assert.equal(st?.data.slotPreference?.period, "manha");
  assert.match(String(st?.data.slotPreference?.date), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(r.message.content, /Convênio|Particular|modalidade/i);
});

test("'quero agendar para minha mãe' roteia para consultas sem perder o contexto", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-third-party";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quero agendar para minha mãe" }, deps);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.doesNotMatch(r.message.content, /não encontrei|fontes aprovadas/i);
});

test("pergunta de preço após exame usa contexto da entidade", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-price-context";
  let retrievedQuestion = "";
  const spyDeps = {
    ...deps,
    retrieveKnowledge: async (q: string) => { retrievedQuestion = q; return deps.retrieveKnowledge(q); },
  } as unknown as typeof deps;
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "me explica sobre a phmetria" }, spyDeps);
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "quanto custa?" }, spyDeps);
  assert.match(retrievedQuestion.toLowerCase(), /phmetria|ph metria/);
  assert.doesNotMatch(r.message.content, /modalidade|convênio \(plano/i);
});

test("'Tem médico quinta de manhã?' → agenda de consultas com dia e período", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-avail-doc";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Tem médico quinta de manhã?" }, deps);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.data.slotPreference?.weekday, 4);
  assert.equal(st?.data.slotPreference?.period, "manha");
});

test("'tem gastro amanhã?' → agenda com data de amanhã", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-avail-gastro";
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "tem gastro amanhã?" }, deps);
  const st = await flowStates.get(flowKey(cid));
  assert.equal(st?.activeFlow, "consultations");
  assert.equal(st?.data.specialtyQuery, "gastroenterologia");
  assert.match(String(st?.data.slotPreference?.date), /^\d{4}-\d{2}-\d{2}$/);
});

// ---------- P0: contaminação de contexto entre exames e perguntas institucionais ----------

const PREP_DOCS = {
  phmetria: {
    document_id: "doc-phmetria", version: 1, title: "Preparo pHmetria", source: "base",
    content: "Preparo para pHmetria: jejum de 8 horas antes do exame. Suspender medicamentos conforme orientação médica.",
    similarity: 0.9,
  },
  manometria: {
    document_id: "doc-manometria", version: 1, title: "Preparo Manometria Anorretal", source: "base",
    content: "Preparo para manometria anorretal: jejum de 6 horas e duas doses de laxante na véspera.",
    similarity: 0.9,
  },
  address: {
    document_id: "doc-address", version: 1, title: "Contato e Endereço", source: "base",
    content: "A ProctoGastro fica na Avenida Presidente Vargas, 1234, sala 45, Belém.",
    similarity: 0.9,
  },
} as const;

function depsWithKnowledge() {
  const { deps } = fakeDeps();
  return {
    ...deps,
    retrieveKnowledge: async (q: string) => {
      const n = q.toLowerCase();
      if (n.includes("endereco") || n.includes("endereço")) return [PREP_DOCS.address];
      if (n.includes("manometria") || n.includes("anorretal")) return [PREP_DOCS.manometria];
      if (n.includes("phmetria") || n.includes("ph metria")) return [PREP_DOCS.phmetria];
      return [];
    },
  } as unknown as typeof deps;
}

test("P0: 'preparo de manometria anorretal' após phmetria retorna o documento da manometria", async () => {
  const deps = depsWithKnowledge();
  const cid = "conv-p0-manometria";
  const r1 = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "preparo de phmetria" }, deps);
  assert.match(r1.message.content, /pHmetria/i);

  const r2 = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "preparo de exame manometria anorretal" }, deps);
  assert.match(r2.message.content, /manometria anorretal/i);
  assert.doesNotMatch(r2.message.content, /pHmetria|phmetria/i);
});

test("P0: 'qual o endereço da clínica' não herda preparo de exame anterior", async () => {
  const deps = depsWithKnowledge();
  const cid = "conv-p0-address";
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "preparo de phmetria" }, deps);

  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "qual o endereço da clínica" }, deps);
  assert.match(r.message.content, /Avenida Presidente Vargas/i);
  assert.doesNotMatch(r.message.content, /jejum|preparo|pHmetria|phmetria/i);
});

test("P0: endereço sem fonte compatível não vaza protocolo de preparo", async () => {
  const { deps } = fakeDeps();
  // Vetor teimoso: retorna o protocolo de phmetria até para pergunta
  // institucional — a validação de relevância precisa rejeitar. O LLM é
  // emulado copiando a fonte com citação; a validação real de citações
  // (hasValidKnowledgeCitations) decide, como no service.ts.
  const poisoned = {
    ...deps,
    retrieveKnowledge: async () => [PREP_DOCS.phmetria],
    generateClinicReply: async (_m: unknown, _f: unknown, sources: KnowledgeSource[] | undefined, relevance: { question?: string }) => {
      const rag = await import("../../src/lib/knowledge/rag");
      const answer = sources?.length ? `${sources[0].content} [1].` : "não sei";
      const valid = !!sources?.length && rag.hasValidKnowledgeCitations(answer, sources, relevance?.question || "");
      return { message: { role: "assistant" as const, content: valid ? answer : rag.unsupportedKnowledgeFallback() } };
    },
  } as unknown as typeof deps;
  const cid = "conv-p0-address-poison";
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "preparo de phmetria" }, poisoned);
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "qual o endereço da clínica" }, poisoned);
  assert.doesNotMatch(r.message.content, /jejum|Suspender medicamentos/i);
  assert.match(r.message.content, /não encontrei|não consegui confirmar|recepção/i);
});

test("P0: 'qual o preparo desse exame?' usa a entidade do contexto", async () => {
  const deps = depsWithKnowledge();
  const cid = "conv-p0-followup-prep";
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "me explica sobre a manometria anorretal" }, deps);
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "qual o preparo desse exame?" }, deps);
  assert.match(r.message.content, /manometria anorretal/i);
  assert.doesNotMatch(r.message.content, /pHmetria|phmetria/i);
});

// ---------- P0: opção "0" para recepção no fluxo de consultas ----------

test("P0: '0' na etapa de especialidade aceita handoff para a recepção", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-zero-handoff";
  await flowStates.set(flowKey(cid), consultationsState({
    step: 3,
    lastQuestion: "specialty",
    data: {
      specialtyOptions: [
        { id: "s1", name: "Gastroenterologia" },
        { id: "s2", name: "Proctologia" },
      ],
      awaitingSpecHelp: true,
    },
  }));
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "0" }, deps);
  assert.equal(r.message.content, HUMAN_ACCEPT_REPLY);
  assert.equal("humanHandoff" in r && r.humanHandoff === true, true);
  assert.equal(await flowStates.get(flowKey(cid)), null);
});

test("P0: '0' duplicado na mesma requisição é idempotente", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-zero-handoff-replay";
  await flowStates.set(flowKey(cid), consultationsState({
    step: 3,
    data: { specialtyOptions: [{ id: "s1", name: "Gastroenterologia" }], awaitingSpecHelp: true },
  }));
  const req = nextRequest();
  const r1 = await attend({ ownerId: OWNER, conversationId: cid, requestId: req, message: "0" }, deps);
  const r2 = await attend({ ownerId: OWNER, conversationId: cid, requestId: req, message: "0" }, deps);
  assert.equal(r2.message.content, r1.message.content);
});

test("P0: '0' fora da etapa de especialidade não dispara handoff", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-zero-other-step";
  await flowStates.set(flowKey(cid), consultationsState({
    step: 5,
    lastQuestion: "slot_selection",
    data: {
      specialtyQuery: "gastroenterologia",
      slotOptions: [{ id: "s1", startsAt: "2026-12-20T12:00:00Z", professionalName: "Dra. Ana" }],
      slotOptionsAt: Date.now(),
      slotView: ["s1"],
    },
  }));
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "0" }, deps);
  assert.notEqual(r.message.content, HUMAN_ACCEPT_REPLY);
  assert.equal("humanHandoff" in r && r.humanHandoff === true, false);
});

test("primeira mensagem de conversa nova marca firstContact; seguintes não", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-first-contact";
  const r1 = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Bom dia" }, deps);
  assert.equal("firstContact" in r1 && r1.firstContact === true, true);
  const r2 = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quanto custa a consulta?" }, deps);
  assert.equal("firstContact" in r2, false);
});

test("conversa inativa há mais de 3h volta a marcar firstContact", async () => {
  const { deps, conversations } = fakeDeps();
  const cid = "conv-inactive-3h";
  const old = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
  conversations.set(`${OWNER}:${cid}`, {
    version: 2,
    messages: [
      { role: "user", content: "Bom dia", created_at: old },
      { role: "assistant", content: "Olá!", created_at: old },
    ],
  });
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Bom dia" }, deps);
  assert.equal("firstContact" in r && r.firstContact === true, true);
  // Segunda mensagem logo em seguida não repete o logo.
  const r2 = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quanto custa a consulta?" }, deps);
  assert.equal("firstContact" in r2, false);
});

test("conversa ativa há menos de 3h não marca firstContact", async () => {
  const { deps, conversations } = fakeDeps();
  const cid = "conv-active";
  const recent = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  conversations.set(`${OWNER}:${cid}`, {
    version: 2,
    messages: [
      { role: "user", content: "Bom dia", created_at: recent },
      { role: "assistant", content: "Olá!", created_at: recent },
    ],
  });
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Bom dia" }, deps);
  assert.equal("firstContact" in r, false);
});

// ---------- Encerramento e menu (regressão: confirmação "1" era comida pelo fluxo) ----------

test("sair em fluxo ativo pede confirmação e '1' encerra de verdade", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-exit-accept";
  await flowStates.set(flowKey(cid), consultationsState({ step: 5 }));

  const r1 = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "sair" }, deps);
  assert.equal(r1.message.content, EXIT_CONFIRM_REPLY);
  // O fluxo é preservado enquanto a confirmação está pendente
  assert.equal((await flowStates.get(flowKey(cid)))?.activeFlow, "consultations");

  const r2 = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "1" }, deps);
  assert.equal(r2.message.content, FAREWELL_REPLY);
  assert.equal(await flowStates.get(flowKey(cid)), null);
});

test("confirmação de saída: '2' recusa e preserva o fluxo", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-exit-decline";
  await flowStates.set(flowKey(cid), consultationsState({ step: 5 }));

  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "sair" }, deps);
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "2" }, deps);
  assert.equal(r.message.content, EXIT_DECLINE_REPLY);
  assert.equal((await flowStates.get(flowKey(cid)))?.activeFlow, "consultations");
});

test("confirmação de saída aceita formas compostas ('quero encerrar', 'pode sair')", async () => {
  const { deps } = fakeDeps();
  for (const [i, msg] of ["quero encerrar", "pode sair", "sim, encerrar"].entries()) {
    const cid = `conv-exit-compound-${i}`;
    await flowStates.set(flowKey(cid), consultationsState({ step: 5 }));
    await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "sair" }, deps);
    const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: msg }, deps);
    assert.equal(r.message.content, FAREWELL_REPLY, `"${msg}" deveria encerrar`);
    assert.equal(await flowStates.get(flowKey(cid)), null);
  }
});

test("'não quero sair' na confirmação é recusa, não aceite", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-exit-no";
  await flowStates.set(flowKey(cid), consultationsState({ step: 5 }));
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "sair" }, deps);
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "não quero sair" }, deps);
  assert.equal(r.message.content, EXIT_DECLINE_REPLY);
});

test("menu/voltar em fluxo ativo exibe menu principal e limpa fluxo", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-menu-back";
  await flowStates.set(flowKey(cid), consultationsState({ step: 5 }));
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "menu" }, deps);
  assert.equal(r.message.content, MAIN_MENU_REPLY);
  assert.equal(await flowStates.get(flowKey(cid)), null);
});
