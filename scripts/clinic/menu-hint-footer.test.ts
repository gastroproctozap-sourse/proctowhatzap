import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import { ensureMenuHint, MENU_HINT_SUFFIX, isExitCommand } from "../../src/lib/clinic/conversation-style";
import type { KnowledgeSource } from "../../src/lib/knowledge/rag";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";

// Rodapé padrão "(Digite menu ... ou sair ...)" — aplicado uma única vez
// na camada de envio (runtime.generate → ensureMenuHint). Estes testes
// exercitam o funil real: saída do attend() + ensureMenuHint, o mesmo
// texto que o paciente recebe no WhatsApp.

const CLINIC = "menu-hint-footer-test";
const OWNER = "footer-owner";
const FOOTER = "para voltar ao início";

type StoredMessage = { role: string; content: string; request_id?: string; sources?: unknown[]; created_at?: string };

const PRICE_SOURCE: KnowledgeSource = {
  document_id: "doc-price",
  version: 1,
  title: "VALOR DE EXAMES",
  source: "tabela aprovada",
  content: "Manometria Anorretal particular: R$ 1.650,00.",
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
    commitTurn: async (ownerId: string, conversationId: string, requestId: string, _expectedVersion: number, question: string, answer: string, sources: unknown[]) => {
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
      return {
        message: {
          role: "assistant" as const,
          content: priceish
            ? "O valor da Manometria Anorretal é R$ 1.650,00 [1]."
            : "O preparo exige jejum de 8 horas [1].",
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
const nextRequest = () => `req-footer-${++seq}`;
// Simula o funil de envio do runtime: toda resposta passa por
// ensureMenuHint, exceto quando o attend marca noMenuHint (despedida,
// confirmação de saída, mensagens pós-encerramento).
const send = async (conv: string, message: string, deps: typeof attendanceDependencies) => {
  const r = await attend({ ownerId: OWNER, conversationId: conv, requestId: nextRequest(), message }, deps);
  const suppress = "noMenuHint" in r && r.noMenuHint === true;
  return { ...r, sentText: suppress ? r.message.content : ensureMenuHint(r.message.content) };
};

const hasFooter = (text: string) => text.includes(FOOTER);
const footerCount = (text: string) => text.split(FOOTER).length - 1;

test("ensureMenuHint: adiciona, não duplica e ignora vazio", () => {
  assert.equal(ensureMenuHint(""), "");
  assert.equal(ensureMenuHint("   "), "   ");
  const once = ensureMenuHint("Olá!");
  assert.ok(once.endsWith(MENU_HINT_SUFFIX));
  assert.equal(footerCount(ensureMenuHint(once)), 1, "não pode duplicar");
  assert.equal(ensureMenuHint(once), once);
});

test("menu principal já traz orientação de navegação (sem rodapé duplicado)", async () => {
  const { deps } = fakeDeps();
  const r = await send("conv-f1", "menu", deps);
  // MAIN_MENU_REPLY já instrui "menu"/"sair" na própria redação — o
  // ensureMenuHint reconhece e não acrescenta o sufixo padrão de novo.
  assert.match(r.sentText, /sair.*encerrar/i);
  assert.equal(footerCount(r.sentText), 0);
});

test("saudação inicial carrega o rodapé", async () => {
  const { deps } = fakeDeps();
  const r = await send("conv-f2", "oi", deps);
  assert.ok(hasFooter(r.sentText));
});

test("rodapé presente na etapa de exames (lista numerada)", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-f3";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 1,
    data: { examOptions: [{ id: "p-1", name: "Exame Um" }] },
  } as ConversationFlowState);
  const r = await send(conv, "exame que não existe xyz", deps);
  assert.ok(hasFooter(r.sentText));
});

test("rodapé presente na etapa de modalidade aguardando", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-f4";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 3,
    data: { examProcedureId: "p-man", examType: "Manometria Anorretal", awaitingModality: true },
  } as ConversationFlowState);
  const r = await send(conv, "agendar", deps);
  assert.ok(hasFooter(r.sentText));
  assert.match(r.sentText, /convênio ou particular/i);
});

test("rodapé presente na etapa de horários", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-f5";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 2,
    data: {
      examProcedureId: "p-man",
      examType: "Manometria Anorretal",
      modality: "PARTICULAR",
      slotOptions: [{ id: "s-1", label: "10/12 (quinta-feira) às 10:00 — Dr. Acácio" }],
    },
  } as ConversationFlowState);
  const r = await send(conv, "qualquer coisa", deps);
  assert.ok(hasFooter(r.sentText));
});

test("rodapé presente em pergunta de preço (com apresentação institucional)", async () => {
  const { deps } = fakeDeps();
  const r = await send("conv-f6", "quanto custa a manometria?", deps);
  assert.ok(hasFooter(r.sentText));
  assert.equal(footerCount(r.sentText), 1);
  // Ordem preservada: instituição → pergunta → preço → rodapé.
  const tagIdx = r.sentText.indexOf("CONHEÇA A PROCTO GASTRO");
  const priceIdx = r.sentText.indexOf("R$ 1.650,00");
  const footerIdx = r.sentText.indexOf(FOOTER);
  assert.ok(tagIdx < priceIdx && priceIdx < footerIdx);
});

test("rodapé presente em pergunta informativa/preparo", async () => {
  const { deps } = fakeDeps();
  const r = await send("conv-f7", "qual o preparo da manometria?", deps);
  assert.ok(hasFooter(r.sentText));
});

test("rodapé presente em resposta sem fonte / esclarecimento", async () => {
  const { deps } = fakeDeps();
  const noSource = {
    ...deps,
    retrieveKnowledge: async () => [],
  } as unknown as typeof attendanceDependencies;
  const r = await send("conv-f8", "xyzzy plugin arquibaldico", noSource);
  assert.ok(hasFooter(r.sentText));
});

test("'sair' pede confirmação em qualquer etapa e 'menu' retorna ao início", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-f9";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 3,
    data: { examProcedureId: "p-man", examType: "Manometria Anorretal", awaitingModality: true },
  } as ConversationFlowState);
  // sair durante fluxo → confirmação (não erro, não fluxo)
  const r1 = await send(conv, "sair", deps);
  assert.match(r1.sentText, /encerrar/i);
  // Confirmação de saída NÃO recebe o rodapé de navegação.
  assert.equal(hasFooter(r1.sentText), false);
  // "SAIR" maiúsculo também é comando
  assert.ok(isExitCommand("SAIR"));
  assert.ok(isExitCommand("quero sair"));
  assert.ok(!isExitCommand("quero sair da reunião de amanhã"));
  // menu continua funcionando — e já traz a própria orientação de saída
  const r2 = await send(conv, "menu", deps);
  assert.match(r2.sentText, /Menu principal/i);
  assert.match(r2.sentText, /sair.*encerrar/i);
});

test("despedida final não recebe o rodapé de navegação", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-f12";
  await send(conv, "sair", deps);
  const r = await send(conv, "1", deps);
  assert.match(r.sentText, /prazer atender/i);
  assert.equal(hasFooter(r.sentText), false, "despedida não pode ter rodapé");
});

test("confirmação de saída limpa o fluxo sem tocar agendamentos", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-f10";
  await flowStates.set(flowKey(conv), {
    activeFlow: "exams",
    step: 3,
    data: { examProcedureId: "p-man", examType: "Manometria Anorretal", awaitingModality: true },
  } as ConversationFlowState);
  await send(conv, "sair", deps);
  const r = await send(conv, "1", deps);
  assert.match(r.sentText, /prazer atender|despedida|até/i);
  const saved = await flowStates.get(flowKey(conv));
  assert.ok(!saved?.activeFlow, "fluxo deve ser encerrado após aceite");
});

test("sem duplicação: mensagem que já traz o rodapé não ganha outro", async () => {
  const { deps } = fakeDeps();
  const conv = "conv-f11";
  // Menu numerado já sai de attend com withMenuHint — ensureMenuHint não repete.
  const r = await send(conv, "exames", deps);
  assert.ok(hasFooter(r.sentText));
  assert.equal(footerCount(r.sentText), 1);
});
