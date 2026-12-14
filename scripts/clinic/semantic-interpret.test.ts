import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";
import { validateSemanticInterpretation, interpretClinicMessage, type SemanticInterpretation } from "../../src/lib/llm/interpret";
import { HUMAN_ACCEPT_REPLY } from "../../src/lib/clinic/conversation-style";
import type { KnowledgeSource } from "../../src/lib/knowledge/rag";

const CLINIC = "sem-test-clinic";
const OWNER = "sem-owner";

// ---------- validateSemanticInterpretation ----------

test("validate: JSON válido vira SemanticInterpretation", () => {
  const r = validateSemanticInterpretation({
    primaryIntent: "schedule", service: "exam", infoTopic: null,
    entity: "colonoscopia", referenceEntity: null,
    needsClarification: false, confidence: "high",
  });
  assert.equal(r?.primaryIntent, "schedule");
  assert.equal(r?.service, "exam");
  assert.equal(r?.entity, "colonoscopia");
});

test("validate: 'null' em string é coagido para null (modelo devolve literal)", () => {
  const r = validateSemanticInterpretation({
    primaryIntent: "info", service: "null", infoTopic: "null",
    entity: "null", referenceEntity: "NULL",
    needsClarification: false, confidence: "high",
  });
  assert.equal(r?.primaryIntent, "info");
  assert.equal(r?.service, null);
  assert.equal(r?.infoTopic, null);
  assert.equal(r?.entity, null);
  assert.equal(r?.referenceEntity, null);
});

test("validate: rejeita schema inválido, enums fora da lista e campos extras", () => {
  assert.equal(validateSemanticInterpretation(null), null);
  assert.equal(validateSemanticInterpretation({ primaryIntent: "delete_database" }), null);
  assert.equal(validateSemanticInterpretation({
    primaryIntent: "info", service: "surgery", infoTopic: null,
    entity: null, referenceEntity: null, needsClarification: false, confidence: "high",
    extra: "field",
  }), null);
  assert.equal(validateSemanticInterpretation({
    primaryIntent: "info", service: null, infoTopic: "invented_topic",
    entity: null, referenceEntity: null, needsClarification: false, confidence: "high",
  }), null);
});

test("validate: referenceEntity só é aceita ancorada em entidade conhecida", () => {
  const known = ["colonoscopia", "gastroenterologia"];
  const ok = validateSemanticInterpretation({
    primaryIntent: "info", service: null, infoTopic: "preparo",
    entity: null, referenceEntity: "esse exame de colonoscopia",
    needsClarification: false, confidence: "high",
  }, { knownEntities: known });
  assert.equal(ok?.referenceEntity, "esse exame de colonoscopia");

  const hallucinated = validateSemanticInterpretation({
    primaryIntent: "info", service: null, infoTopic: "preparo",
    entity: null, referenceEntity: "ressonância magnética de crânio",
    needsClarification: false, confidence: "high",
  }, { knownEntities: known });
  assert.equal(hallucinated?.referenceEntity, null);

  const noContext = validateSemanticInterpretation({
    primaryIntent: "info", service: null, infoTopic: "preco",
    entity: null, referenceEntity: "colonoscopia",
    needsClarification: false, confidence: "high",
  });
  assert.equal(noContext?.referenceEntity, null);
});

// ---------- interpretClinicMessage ----------

function fakeFetchResponse(payload: unknown, ok = true) {
  return (async () => ({
    ok,
    json: async () => ({
      status: "completed",
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: JSON.stringify(payload) }] }],
    }),
  })) as unknown as typeof fetch;
}

test("interpret: desabilitado retorna null sem chamar fetch", async () => {
  const prev = process.env.LLM_ENABLED;
  process.env.LLM_ENABLED = "false";
  let called = false;
  const r = await interpretClinicMessage({ message: "oi" }, (async () => { called = true; return { ok: true, json: async () => ({}) }; }) as unknown as typeof fetch);
  assert.equal(r, null);
  assert.equal(called, false);
  process.env.LLM_ENABLED = prev;
});

test("interpret: resposta JSON válida é validada; inválida retorna null", async () => {
  const prevEnabled = process.env.LLM_ENABLED;
  const prevKey = process.env.OPENAI_API_KEY;
  const prevModel = process.env.OPENAI_MODEL;
  process.env.LLM_ENABLED = "true";
  process.env.OPENAI_API_KEY = "test-key";
  process.env.OPENAI_MODEL = "test-model";
  try {
    const good = await interpretClinicMessage({ message: "quanto custa?" }, fakeFetchResponse({
      primaryIntent: "info", service: null, infoTopic: "preco",
      entity: null, referenceEntity: null, needsClarification: false, confidence: "high",
    }));
    assert.equal(good?.infoTopic, "preco");

    const bad = await interpretClinicMessage({ message: "quanto custa?" }, fakeFetchResponse({ nonsense: true }));
    assert.equal(bad, null);

    const notJson = await interpretClinicMessage({ message: "oi" }, (async () => ({
      ok: true, json: async () => ({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "não é json" }] }] }),
    })) as unknown as typeof fetch);
    assert.equal(notJson, null);
  } finally {
    process.env.LLM_ENABLED = prevEnabled;
    process.env.OPENAI_API_KEY = prevKey;
    process.env.OPENAI_MODEL = prevModel;
  }
});

// ---------- attend() + interpret dep ----------

type StoredMessage = { role: string; content: string; request_id?: string; sources?: unknown[] };

function fakeDeps(interpret?: (input: unknown) => Promise<SemanticInterpretation | null>) {
  const conversations = new Map<string, { messages: StoredMessage[]; version: number }>();
  const retrievalCalls: string[] = [];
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
      saved.messages.push({ role: "user", content: question, request_id: requestId });
      saved.messages.push({ role: "assistant", content: answer, request_id: requestId, sources });
      saved.version++;
      return { conversationId, message: { role: "assistant" as const, content: answer }, sources };
    },
    lookup: async () => ({ outcome: "not_found" as const }),
    availability: async () => ({}),
    retrieveKnowledge: async (q: string) => {
      retrievalCalls.push(q);
      return [
        { document_id: "d1", version: 1, title: "Preços", source: "base", content: "Consulta particular: R$ 350,00", similarity: 0.9 } as KnowledgeSource,
      ];
    },
    generateClinicReply: async () => ({ message: { role: "assistant" as const, content: "A consulta custa R$ 350,00 [1]." } }),
    clinicQuery: async () => ({}),
    consultationAgenda: null,
    ...(interpret ? { interpret: interpret as never } : {}),
  } as unknown as typeof attendanceDependencies;
  return { deps, conversations, retrievalCalls };
}

const flowStates = getFlowStateStore();
const flowKey = (conversationId: string) => `${CLINIC}:${OWNER}:${conversationId}`;
let seq = 0;
const nextRequest = () => `req-sem-${++seq}`;

const consultationsState = (overrides: Partial<ConversationFlowState> = {}): ConversationFlowState => ({
  activeFlow: "consultations",
  data: { specialty: "Gastroenterologia" },
  step: 4,
  lastQuestion: "slot_selection",
  ...overrides,
});

test("semântico: 'Tem para outro dia?' em fluxo não cai no RAG de preço", async () => {
  const { deps } = fakeDeps(async () => ({
    primaryIntent: "schedule", service: "consultation", infoTopic: null,
    entity: null, referenceEntity: null, needsClarification: false, confidence: "high",
  }));
  const cid = "sem-other-day";
  await flowStates.set(flowKey(cid), consultationsState());
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Tem para outro dia?" }, deps);
  // Não deve ser a resposta de preço do RAG.
  assert.doesNotMatch(r.message.content, /R\$ 350/);
});

test("semântico: handoff determinístico vai ao aceite homologado", async () => {
  const { deps } = fakeDeps();
  const r = await attend({ ownerId: OWNER, conversationId: "sem-handoff-det", requestId: nextRequest(), message: "quero falar com o atendente" }, deps);
  assert.equal(r.message.content, HUMAN_ACCEPT_REPLY);
  assert.equal((r as { humanHandoff?: boolean }).humanHandoff, true);
});

test("semântico: variante de handoff detectada pelo LLM usa o mesmo caminho", async () => {
  const { deps } = fakeDeps(async () => ({
    primaryIntent: "handoff", service: null, infoTopic: null,
    entity: null, referenceEntity: null, needsClarification: false, confidence: "high",
  }));
  const r = await attend({ ownerId: OWNER, conversationId: "sem-handoff-llm", requestId: nextRequest(), message: "gostaria de conversar com alguém da equipe" }, deps);
  assert.equal(r.message.content, HUMAN_ACCEPT_REPLY);
  assert.equal((r as { humanHandoff?: boolean }).humanHandoff, true);
});

test("semântico: schedule recuperado pelo LLM entra no fluxo de consultas", async () => {
  const { deps } = fakeDeps(async () => ({
    primaryIntent: "schedule", service: "consultation", infoTopic: null,
    entity: null, referenceEntity: null, needsClarification: false, confidence: "high",
  }));
  const r = await attend({ ownerId: OWNER, conversationId: "sem-sched-llm", requestId: nextRequest(), message: "será que tem como eu ser atendida semana que vem" }, deps);
  const fs = await flowStates.get(flowKey("sem-sched-llm"));
  assert.equal(fs?.activeFlow, "consultations");
  assert.match(r.message.content, /Convênio|Particular|opção/i);
});

test("semântico: ambiguidade determinística de serviço prevalece sobre o LLM", async () => {
  // "service_unclear" é sinal determinístico: mesmo com schedule+serviço do
  // LLM, a recepcionista esclarece em vez de rotear por inferência.
  const { deps } = fakeDeps(async () => ({
    primaryIntent: "schedule", service: "consultation", infoTopic: null,
    entity: null, referenceEntity: null, needsClarification: false, confidence: "high",
  }));
  const r = await attend({ ownerId: OWNER, conversationId: "sem-ambig", requestId: nextRequest(), message: "pode verificar um horário pra mim?" }, deps);
  assert.match(r.message.content, /consulta|exame|procedimento/i);
  const fs = await flowStates.get(flowKey("sem-ambig"));
  assert.ok(!fs?.activeFlow);
});

test("semântico: confiança low não altera o roteamento", async () => {
  const { deps } = fakeDeps(async () => ({
    primaryIntent: "handoff", service: null, infoTopic: null,
    entity: null, referenceEntity: null, needsClarification: false, confidence: "low",
  }));
  const r = await attend({ ownerId: OWNER, conversationId: "sem-low", requestId: nextRequest(), message: "xyzzy mensagem sem sentido" }, deps);
  assert.notEqual(r.message.content, HUMAN_ACCEPT_REPLY);
});

test("semântico: falha do interpret (null) preserva comportamento determinístico", async () => {
  const { deps } = fakeDeps(async () => null);
  const r = await attend({ ownerId: OWNER, conversationId: "sem-null", requestId: nextRequest(), message: "quanto custa a consulta?" }, deps);
  assert.match(r.message.content, /R\$ 350/);
});

test("semântico: entidade resolvida enriquece o contexto de retrieval", async () => {
  const { deps, retrievalCalls } = fakeDeps(async () => ({
    primaryIntent: "info", service: null, infoTopic: "preco",
    entity: "colonoscopia", referenceEntity: null,
    needsClarification: false, confidence: "high",
  }));
  await attend({ ownerId: OWNER, conversationId: "sem-entity", requestId: nextRequest(), message: "Quanto custa esse exame?" }, deps);
  assert.ok(retrievalCalls.length > 0);
  // Recuperação em duas vias: a mensagem atual sozinha e a consulta
  // contextual — a entidade resolvida precisa chegar a pelo menos uma.
  assert.ok(retrievalCalls.some(q => /colonoscopia/.test(q)));
});

test("semântico: never semeia fluxo quando análise determinística já decidiu", async () => {
  // Mensagem com kind=schedule determinístico: semanticInconclusive é false,
  // interpret nem é chamado.
  let called = 0;
  const { deps } = fakeDeps(async () => { called++; return null; });
  await attend({ ownerId: OWNER, conversationId: "sem-decisivo", requestId: nextRequest(), message: "quero agendar consulta com gastro" }, deps);
  assert.equal(called, 0);
});

test("semântico: pergunta informativa aberta em fluxo ativo vai ao RAG sem perder o estado", async () => {
  // Incidente real: "Sobre a clínica" durante agendamento caía na
  // continuação do fluxo e repetia o menu — sem "?" e sem marcador
  // lexical, os detectores não viam a pergunta informativa.
  const { deps, retrievalCalls } = fakeDeps(async () => ({
    primaryIntent: "info", service: null, infoTopic: null,
    entity: "clínica", referenceEntity: null,
    needsClarification: false, confidence: "high",
  }));
  const cid = "sem-clinic-flow";
  await flowStates.set(flowKey(cid), consultationsState());
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Sobre a clínica" }, deps);
  assert.ok(retrievalCalls.length > 0, "RAG deveria ter sido consultado");
  assert.doesNotMatch(r.message.content, /Convênio \(Plano de Saúde\)|selecione uma opção/i);
  const fs = await flowStates.get(flowKey(cid));
  assert.equal(fs?.activeFlow, "consultations", "fluxo de agendamento deve ser preservado");
});

test("semântico: info com confiança low também desvia durante fluxo (pergunta vaga)", async () => {
  // "Sobre a clínica" real: o modelo classificou info/low por vaguidão —
  // a confiança low não pode impedir o desvio lateral; o RAG decide.
  const { deps, retrievalCalls } = fakeDeps(async () => ({
    primaryIntent: "info", service: null, infoTopic: "funcionamento",
    entity: null, referenceEntity: null,
    needsClarification: true, confidence: "low",
  }));
  const cid = "sem-clinic-low";
  await flowStates.set(flowKey(cid), consultationsState());
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Sobre a clínica" }, deps);
  assert.ok(retrievalCalls.length > 0, "RAG deveria ter sido consultado");
  const fs = await flowStates.get(flowKey(cid));
  assert.equal(fs?.activeFlow, "consultations");
  assert.doesNotMatch(r.message.content, /selecione uma opção/i);
});

test("fluxo ativo: 'quero agendar exame' troca para exames em vez de continuar consulta", async () => {
  // Incidente real: nova intenção de agenda explícita para outro serviço
  // era engolida pela continuação do fluxo de consultas.
  const { deps } = fakeDeps();
  const cid = "flow-switch-exam";
  await flowStates.set(flowKey(cid), consultationsState());
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Quero agendar exame" }, deps);
  const fs = await flowStates.get(flowKey(cid));
  assert.equal(fs?.activeFlow, "exams", "deveria trocar para o fluxo de exames");
  assert.doesNotMatch(r.message.content, /Convênio \(Plano de Saúde\)|selecione uma opção/i);
});

test("fluxo ativo: mesmo serviço explícito não reinicia — continua o fluxo", async () => {
  const { deps } = fakeDeps();
  const cid = "flow-same-service";
  await flowStates.set(flowKey(cid), consultationsState());
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "quero agendar consulta" }, deps);
  const fs = await flowStates.get(flowKey(cid));
  assert.equal(fs?.activeFlow, "consultations");
});

test("fluxo ativo: resposta de etapa com menção a consulta não troca de fluxo", async () => {
  // "consulta com a dra. Amanda" não tem verbo de agenda — é resposta de
  // etapa, não nova intenção; detectSchedulingIntent não deve disparar.
  const { deps } = fakeDeps();
  const cid = "flow-step-answer";
  await flowStates.set(flowKey(cid), consultationsState());
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "consulta com a dra. Amanda" }, deps);
  const fs = await flowStates.get(flowKey(cid));
  assert.equal(fs?.activeFlow, "consultations");
});

test("semântico: resposta de fluxo não é desviado pelo intent info", async () => {
  // Resposta numérica/opção de fluxo continua na continuação mesmo que o
  // interpretador devolva info — guarda de mensagem tipo resposta.
  const { deps, retrievalCalls } = fakeDeps(async () => ({
    primaryIntent: "info", service: null, infoTopic: null,
    entity: null, referenceEntity: null,
    needsClarification: false, confidence: "high",
  }));
  const cid = "sem-flow-answer";
  await flowStates.set(flowKey(cid), consultationsState());
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "2" }, deps);
  assert.equal(retrievalCalls.length, 0, "resposta numérica de fluxo não deve consultar RAG");
});

test("fluxo ativo: pergunta sobre médico vai ao RAG e preserva a agenda", async () => {
  // Incidente real: "Gostaria de informações sobre o Dr. Acácio" durante
  // seleção de horário era engolida pela continuação e devolvia a lista de
  // horários de um profissional DEMO. kind=info + isInformationalIntent
  // desviam para o RAG; o estado do fluxo é preservado.
  const { deps, retrievalCalls } = fakeDeps(async () => ({
    primaryIntent: "info", service: null, infoTopic: null,
    entity: "Dr. Acácio", referenceEntity: null,
    needsClarification: false, confidence: "high",
  }));
  const cid = "sem-dr-question";
  await flowStates.set(flowKey(cid), consultationsState());
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Gostaria de informações sobre o Dr. Acácio" }, deps);
  assert.ok(retrievalCalls.length > 0, "RAG deveria ter sido consultado");
  assert.doesNotMatch(r.message.content, /Convênio \(Plano de Saúde\)|selecione uma opção|horários? disponíveis/i);
  const fs = await flowStates.get(flowKey(cid));
  assert.equal(fs?.activeFlow, "consultations", "fluxo de agendamento deve ser preservado");
});

test("fluxo ativo: pergunta sobre médico sem interpretador ainda vai ao RAG", async () => {
  // Caminho determinístico: isInformationalIntent cobre a frase de pedido
  // de informação mesmo quando o interpretador falha (null).
  const { deps, retrievalCalls } = fakeDeps(async () => null);
  const cid = "sem-dr-question-null";
  await flowStates.set(flowKey(cid), consultationsState());
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "gostaria de saber sobre o dr acacio" }, deps);
  assert.ok(retrievalCalls.length > 0, "RAG deveria ter sido consultado");
  const fs = await flowStates.get(flowKey(cid));
  assert.equal(fs?.activeFlow, "consultations");
});

test("sem fluxo ativo: pergunta sobre médico não inicia agenda", async () => {
  // Fora de fluxo, a mesma mensagem deve responder via RAG sem abrir o
  // fluxo de consultas (detectSchedulingIntent rejeita pedido de saber).
  const { deps, retrievalCalls } = fakeDeps(async () => null);
  const cid = "sem-dr-question-idle";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Gostaria de informações sobre o Dr. Acácio" }, deps);
  assert.ok(retrievalCalls.length > 0, "RAG deveria ter sido consultado");
  const fs = await flowStates.get(flowKey(cid));
  assert.ok(!fs?.activeFlow, "não deveria abrir fluxo de agendamento");
});

test("fluxo ativo: pedido real de agenda com profissional continua no fluxo", async () => {
  // Contrapeso: "quero agendar consulta com o dr acacio" tem verbo de ação
  // de agenda — não é desviado como pergunta informativa.
  const { deps, retrievalCalls } = fakeDeps();
  const cid = "sem-dr-schedule";
  await flowStates.set(flowKey(cid), consultationsState());
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "quero agendar consulta com o dr acacio" }, deps);
  assert.equal(retrievalCalls.length, 0, "pedido de agenda não deve consultar RAG");
  const fs = await flowStates.get(flowKey(cid));
  assert.equal(fs?.activeFlow, "consultations");
});

test("fluxo ativo: pergunta composta vai ao LLM com todas as fontes, não a item único", async () => {
  // "Tem estacionamento? Quanto custa a consulta?" — resposta direta de
  // item único descartaria metade da pergunta; o caminho é o LLM com as
  // fontes recuperadas (aqui o fakeDeps devolve o marcador [LLM]).
  const { deps, retrievalCalls } = fakeDeps(async () => null);
  const cid = "sem-compound";
  await flowStates.set(flowKey(cid), consultationsState());
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Tem estacionamento? Quanto custa a consulta?" }, deps);
  assert.ok(retrievalCalls.length > 0, "RAG deveria ter sido consultado");
  // Resposta do generateClinicReply fake — prova que o caminho foi o LLM,
  // não uma resposta direta de item único.
  assert.equal(r.message.content.startsWith("A consulta custa R$ 350,00"), true, "composta deve usar o caminho LLM");
  const fs = await flowStates.get(flowKey(cid));
  assert.equal(fs?.activeFlow, "consultations", "fluxo de agendamento deve ser preservado");
});

test("semântico: handoff do LLM não sequestra resposta de especialidade ('Gastro')", async () => {
  // Incidente real em produção: após atendimento humano, "Gastro" e
  // "Consulta" do paciente eram classificados como handoff pelo LLM
  // (contexto cheio de "recepção/atendente") e o bot reencaminhava à
  // recepção em loop. Sinal determinístico de cuidado prevalece.
  const { deps } = fakeDeps(async () => ({
    primaryIntent: "handoff", service: null, infoTopic: null,
    entity: null, referenceEntity: null, needsClarification: false, confidence: "high",
  }));
  const r = await attend({ ownerId: OWNER, conversationId: "sem-handoff-gastro", requestId: nextRequest(), message: "Gastro" }, deps);
  assert.notEqual(r.message.content, HUMAN_ACCEPT_REPLY);
  assert.equal((r as { humanHandoff?: boolean }).humanHandoff, undefined);
});

test("semântico: handoff do LLM não sequestra 'Consulta' — abre fluxo de consultas", async () => {
  const { deps } = fakeDeps(async () => ({
    primaryIntent: "handoff", service: null, infoTopic: null,
    entity: null, referenceEntity: null, needsClarification: false, confidence: "high",
  }));
  const cid = "sem-handoff-consulta";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "Consulta" }, deps);
  assert.notEqual(r.message.content, HUMAN_ACCEPT_REPLY);
  assert.equal((r as { humanHandoff?: boolean }).humanHandoff, undefined);
  const fs = await flowStates.get(flowKey(cid));
  assert.equal(fs?.activeFlow, "consultations");
});
