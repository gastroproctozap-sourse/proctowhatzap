import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  INTERACTIVE_MENU_ACTIONS,
  buildMainMenuButtonsMessage,
  buildMainMenuListMessage,
  interactiveMenuPayload,
  interactiveMenuRelayNodes,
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

test("builder de botões: 3 quick_reply nativos com ids determinísticos", () => {
  const payload = buildMainMenuButtonsMessage();
  // Formato que o WhatsApp renderiza: interactiveMessage native_flow
  // dentro de viewOnceMessage com messageContextInfo no wrapper interno.
  const inner = payload.viewOnceMessage?.message as {
    messageContextInfo?: unknown;
    interactiveMessage?: {
      body?: { text?: string | null } | null;
      nativeFlowMessage?: { buttons?: Array<{ name?: string | null; buttonParamsJson?: string | null }> | null } | null;
    } | null;
  } | undefined;
  assert.ok(inner?.messageContextInfo, "messageContextInfo deve estar dentro do wrapper");
  const buttons = inner?.interactiveMessage?.nativeFlowMessage?.buttons ?? [];
  assert.equal(buttons.length, 3);
  assert.deepEqual(
    buttons.map(b => JSON.parse(b.buttonParamsJson ?? "{}").id),
    [INTERACTIVE_MENU_ACTIONS.consultations, INTERACTIVE_MENU_ACTIONS.exams, INTERACTIVE_MENU_ACTIONS.more],
  );
  assert.ok(buttons.every(b => b.name === "quick_reply"));
  assert.equal(JSON.parse(buttons[2].buttonParamsJson ?? "{}").display_text, "Ver opções");
  assert.equal(inner?.interactiveMessage?.body?.text, "Como posso ajudar você hoje? Toque em uma opção ou escreva sua dúvida.");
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
  assert.ok(interactiveMenuPayload("buttons").viewOnceMessage);
  assert.ok(interactiveMenuPayload("list").listMessage);
});

test("interactiveMenuRelayNodes: lista leva biz/list; botões levam biz/interactive+bot", () => {
  const listNodes = interactiveMenuRelayNodes(buildMainMenuListMessage(), "5591999999999@s.whatsapp.net");
  assert.equal(listNodes?.length, 1);
  assert.equal(listNodes?.[0].tag, "biz");
  const listChild = Array.isArray(listNodes?.[0].content) ? listNodes[0].content[0] : undefined;
  assert.equal(listChild?.tag, "list");

  const jid = "5591999999999@s.whatsapp.net";
  const btnNodes = interactiveMenuRelayNodes(buildMainMenuButtonsMessage(), jid);
  assert.equal(btnNodes?.[0].tag, "biz");
  const bizContent = Array.isArray(btnNodes?.[0].content) ? btnNodes[0].content : [];
  const interactive = bizContent[0];
  assert.equal(interactive?.tag, "interactive");
  assert.equal(interactive?.attrs?.type, "native_flow");
  const interactiveContent = Array.isArray(interactive?.content) ? interactive.content : [];
  assert.equal(interactiveContent[0]?.tag, "native_flow");
  // Conversa privada recebe o nó bot; grupo não.
  assert.equal(btnNodes?.[1]?.tag, "bot");
  const groupNodes = interactiveMenuRelayNodes(buildMainMenuButtonsMessage(), "120363000@g.us");
  assert.equal(groupNodes?.length, 1);
  // Payload não interativo não recebe nós.
  assert.equal(interactiveMenuRelayNodes({ text: "oi" }, jid), undefined);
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
