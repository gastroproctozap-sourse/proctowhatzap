import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  INTERACTIVE_MENU_ACTIONS,
  buildMainMenuButtonsMessage,
  buildMainMenuListMessage,
  interactiveMenuPayload,
  parseInteractiveMenuAction,
} from "../../src/lib/clinic/interactive-menu";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";
import {
  HUMAN_ACCEPT_REPLY,
  MAIN_MENU_REPLY,
} from "../../src/lib/clinic/conversation-style";
import type { KnowledgeSource } from "../../src/lib/knowledge/rag";

const CLINIC = "interactive-menu-test";
const OWNER = "menu-owner";

type StoredMessage = { role: string; content: string; request_id?: string; sources?: unknown[]; created_at?: string };

function fakeDeps() {
  const conversations = new Map<string, { messages: StoredMessage[]; version: number }>();
  const retrievalQuestions: string[] = [];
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
    retrieveKnowledge: async (question: string) => {
      retrievalQuestions.push(question);
      return [
        { document_id: "d1", version: 1, title: "Médicos", source: "base", content: "Dr. Acácio — Gastroenterologia", similarity: 0.9 } as KnowledgeSource,
      ];
    },
    generateClinicReply: async () => ({ message: { role: "assistant" as const, content: "Resposta do RAG." } }),
    clinicQuery: async () => ({}),
    consultationAgenda: null,
  } as unknown as typeof attendanceDependencies;
  return { deps, conversations, retrievalQuestions };
}

const flowStates = getFlowStateStore();
const flowKey = (conversationId: string) => `${CLINIC}:${OWNER}:${conversationId}`;

const consultationsState = (): ConversationFlowState => ({
  activeFlow: "consultations",
  data: { specialty: "Gastroenterologia" },
  step: 4,
  lastQuestion: "slot_selection",
});

let seq = 0;
const nextRequest = () => `req-menu-${++seq}`;

test("builder de botões: 3 botões rápidos com ids determinísticos", () => {
  const payload = buildMainMenuButtonsMessage();
  const buttons = payload.buttonsMessage?.buttons ?? [];
  assert.equal(buttons.length, 3);
  assert.deepEqual(
    buttons.map(b => b.buttonId),
    [INTERACTIVE_MENU_ACTIONS.consultations, INTERACTIVE_MENU_ACTIONS.exams, INTERACTIVE_MENU_ACTIONS.more],
  );
  assert.ok(buttons.every(b => b.type === 1)); // RESPONSE
  assert.equal(buttons[2].buttonText?.displayText, "Ver opções");
});

test("builder de lista: 6 opções cobrindo todos os atendimentos", () => {
  const payload = buildMainMenuListMessage();
  const rows = payload.listMessage?.sections?.[0]?.rows ?? [];
  assert.equal(rows.length, 6);
  assert.deepEqual(
    rows.map(r => r.rowId),
    [
      INTERACTIVE_MENU_ACTIONS.consultations,
      INTERACTIVE_MENU_ACTIONS.exams,
      INTERACTIVE_MENU_ACTIONS.procedures,
      INTERACTIVE_MENU_ACTIONS.knowledgeMedicos,
      INTERACTIVE_MENU_ACTIONS.knowledgeConvenios,
      INTERACTIVE_MENU_ACTIONS.human,
    ],
  );
  assert.equal(payload.listMessage?.buttonText, "Ver opções");
});

test("interactiveMenuPayload despacha buttons/list", () => {
  assert.ok(interactiveMenuPayload("buttons").buttonsMessage);
  assert.ok(interactiveMenuPayload("list").listMessage);
});

test("parseInteractiveMenuAction aceita só tokens menu:", () => {
  assert.equal(parseInteractiveMenuAction("menu:exams"), "menu:exams");
  assert.equal(parseInteractiveMenuAction("  menu:human  "), "menu:human");
  assert.equal(parseInteractiveMenuAction("menu:"), null);
  assert.equal(parseInteractiveMenuAction("Menu:Exams"), null);
  assert.equal(parseInteractiveMenuAction("quero exames"), null);
  assert.equal(parseInteractiveMenuAction("menu:exams extra"), null);
  assert.equal(parseInteractiveMenuAction("menu:UPPER"), null);
});

test("comando MENU responde texto do menu + flag de botões interativos", async () => {
  const { deps } = fakeDeps();
  const r = await attend({ ownerId: OWNER, conversationId: "conv-menu", requestId: nextRequest(), message: "menu" }, deps);
  assert.equal(r.message.content, MAIN_MENU_REPLY);
  assert.equal("interactiveMenu" in r && r.interactiveMenu, "buttons");
});

test("menu:exams inicia fluxo de exames e encerra fluxo anterior", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-click-exams";
  await flowStates.set(flowKey(cid), consultationsState());
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: INTERACTIVE_MENU_ACTIONS.exams }, deps);
  assert.notEqual(r.message.content, MAIN_MENU_REPLY);
  const after = await flowStates.get(flowKey(cid));
  assert.equal(after?.activeFlow, "exams");
});

test("menu:consultations inicia fluxo de consultas", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-click-consult";
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: INTERACTIVE_MENU_ACTIONS.consultations }, deps);
  assert.notEqual(r.message.content, MAIN_MENU_REPLY);
  const after = await flowStates.get(flowKey(cid));
  assert.equal(after?.activeFlow, "consultations");
});

test("menu:more responde texto + flag de lista interativa", async () => {
  const { deps } = fakeDeps();
  const r = await attend({ ownerId: OWNER, conversationId: "conv-more", requestId: nextRequest(), message: INTERACTIVE_MENU_ACTIONS.more }, deps);
  assert.match(r.message.content, /opções do menu/);
  assert.equal("interactiveMenu" in r && r.interactiveMenu, "list");
});

test("menu:human usa o handoff existente e encerra fluxo", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-click-human";
  await flowStates.set(flowKey(cid), consultationsState());
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: INTERACTIVE_MENU_ACTIONS.human }, deps);
  assert.equal(r.message.content, HUMAN_ACCEPT_REPLY);
  assert.equal("humanHandoff" in r && r.humanHandoff, true);
  assert.equal(await flowStates.get(flowKey(cid)), null);
});

test("menu:knowledge:medicos vai ao RAG com pergunta canônica", async () => {
  const { deps, retrievalQuestions } = fakeDeps();
  const r = await attend({ ownerId: OWNER, conversationId: "conv-knowledge", requestId: nextRequest(), message: INTERACTIVE_MENU_ACTIONS.knowledgeMedicos }, deps);
  assert.ok(retrievalQuestions.some(q => q.includes("médicos e especialidades")));
  assert.doesNotMatch(r.message.content, /menu:knowledge/);
});

test("menu:knowledge:convenios usa a query canônica de convênios", async () => {
  const { deps, retrievalQuestions } = fakeDeps();
  await attend({ ownerId: OWNER, conversationId: "conv-knowledge2", requestId: nextRequest(), message: INTERACTIVE_MENU_ACTIONS.knowledgeConvenios }, deps);
  assert.ok(retrievalQuestions.some(q => q.includes("convênios e valores")));
});

test("token menu: desconhecido não quebra — segue fluxo normal", async () => {
  const { deps } = fakeDeps();
  const r = await attend({ ownerId: OWNER, conversationId: "conv-unknown", requestId: nextRequest(), message: "menu:inexistente" }, deps);
  // Não é menu nem fluxo — cai no caminho normal (RAG/identificação).
  assert.ok(r.message.content.length > 0);
});

test("clique de menu durante fluxo ativo troca de serviço explicitamente", async () => {
  const { deps } = fakeDeps();
  const cid = "conv-switch";
  await flowStates.set(flowKey(cid), consultationsState());
  await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: INTERACTIVE_MENU_ACTIONS.procedures }, deps);
  const after = await flowStates.get(flowKey(cid));
  assert.equal(after?.activeFlow, "procedures");
});
