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
  resolveMenuPresentation,
} from "../../src/lib/clinic/interactive-menu";
import { GREETING_REPLY, MAIN_MENU_REPLY, MENU_OPTIONS_REPLY } from "../../src/lib/clinic/conversation-style";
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

test("builder de botões: interactiveMessage nativo, messageVersion 1, sem viewOnce", () => {
  const payload = buildMainMenuButtonsMessage();
  // Formato oficial (Baileys PR #3031): interactiveMessage direto —
  // viewOnceMessage degrada para texto puro no cliente do WhatsApp.
  assert.equal(payload.viewOnceMessage, undefined, "não pode ter wrapper viewOnceMessage");
  const interactive = payload.interactiveMessage as {
    body?: { text?: string | null } | null;
    footer?: { text?: string | null } | null;
    nativeFlowMessage?: {
      messageVersion?: number | null;
      buttons?: Array<{ name?: string | null; buttonParamsJson?: string | null }> | null;
    } | null;
  } | undefined;
  assert.ok(interactive, "payload deve ser interactiveMessage direto");
  assert.equal(interactive?.nativeFlowMessage?.messageVersion, 1, "WA Web exige messageVersion=1");
  const buttons = interactive?.nativeFlowMessage?.buttons ?? [];
  assert.equal(buttons.length, 3);
  assert.deepEqual(
    buttons.map(b => JSON.parse(b.buttonParamsJson ?? "{}").id),
    [INTERACTIVE_MENU_ACTIONS.consultations, INTERACTIVE_MENU_ACTIONS.exams, INTERACTIVE_MENU_ACTIONS.more],
  );
  assert.ok(buttons.every(b => b.name === "quick_reply"));
  assert.equal(JSON.parse(buttons[2].buttonParamsJson ?? "{}").display_text, "Ver opções");
  assert.equal(interactive?.body?.text, "Como posso ajudar você hoje? Toque em uma opção ou escreva sua dúvida.");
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
  assert.ok(interactiveMenuPayload("buttons").interactiveMessage);
  assert.ok(interactiveMenuPayload("list").listMessage);
});

test("interactiveMenuRelayNodes: interactive→biz/native_flow(quick_reply); lista→biz hospedado", () => {
  const listNodes = interactiveMenuRelayNodes(buildMainMenuListMessage());
  assert.equal(listNodes?.length, 1);
  const listBiz = listNodes?.[0];
  assert.equal(listBiz?.tag, "biz");
  // Nó biz hospedado exigido para listas renderizarem (formato oficial).
  assert.equal(listBiz?.attrs?.host_storage, "2");
  const listContent = Array.isArray(listBiz?.content) ? listBiz.content : [];
  assert.equal(listContent[0]?.tag, "list");
  assert.equal(listContent[0]?.attrs?.type, "product_list");
  assert.equal(listContent[1]?.tag, "quality_control");

  const btnNodes = interactiveMenuRelayNodes(buildMainMenuButtonsMessage());
  assert.equal(btnNodes?.length, 1);
  const biz = btnNodes?.[0];
  assert.equal(biz?.tag, "biz");
  const bizContent = Array.isArray(biz?.content) ? biz.content : [];
  const interactive = bizContent[0];
  assert.equal(interactive?.tag, "interactive");
  assert.equal(interactive?.attrs?.type, "native_flow");
  assert.equal(interactive?.attrs?.v, "1");
  const interactiveContent = Array.isArray(interactive?.content) ? interactive.content : [];
  assert.equal(interactiveContent[0]?.tag, "native_flow");
  // Flow name derivado do primeiro botão (quick_reply) — receptores
  // ignoram botões cujo flow name não bate com o nó.
  assert.equal(interactiveContent[0]?.attrs?.name, "quick_reply");
  // Payload não interativo não recebe nós.
  assert.equal(interactiveMenuRelayNodes({ text: "oi" }), undefined);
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

test("saudação ('oi') retorna menu interativo para apresentação", async () => {
  const { deps } = fakeDeps();
  const r = await attend({ ownerId: OWNER, conversationId: "conv-greet", requestId: nextRequest(), message: "oi" }, deps);
  assert.equal("interactiveMenu" in r && r.interactiveMenu, "buttons");
});

test("despedida não anexa menu interativo", async () => {
  const { deps } = fakeDeps();
  const r = await attend({ ownerId: OWNER, conversationId: "conv-bye", requestId: nextRequest(), message: "tchau, obrigado" }, deps);
  assert.ok(!("interactiveMenu" in r) || !r.interactiveMenu);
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

// --- resolveMenuPresentation: decisão pura de apresentação -------------

test("primeiro contato com saudação: menu + logo, sem texto", () => {
  const d = resolveMenuPresentation({ text: GREETING_REPLY, interactiveMenu: null, firstContact: true });
  assert.equal(d.interactiveKind, "buttons");
  assert.equal(d.replyText, "");
  assert.equal(d.sendLogo, true);
});

test("retorno antes de 3h (saudação, sem firstContact): menu sem logo", () => {
  const d = resolveMenuPresentation({ text: GREETING_REPLY, interactiveMenu: "buttons", firstContact: false });
  assert.equal(d.interactiveKind, "buttons");
  assert.equal(d.replyText, "");
  assert.equal(d.sendLogo, false);
});

test("retorno após 3h com MENU digitado: menu + logo (logo segue só a janela)", () => {
  const d = resolveMenuPresentation({ text: MAIN_MENU_REPLY, interactiveMenu: "buttons", firstContact: true });
  assert.equal(d.interactiveKind, "buttons");
  assert.equal(d.replyText, "");
  assert.equal(d.sendLogo, true);
});

test("MENU antes de 3h: somente o card, sem logo e sem menu numerado", () => {
  const d = resolveMenuPresentation({ text: MAIN_MENU_REPLY, interactiveMenu: "buttons", firstContact: false });
  assert.equal(d.interactiveKind, "buttons");
  assert.equal(d.replyText, "");
  assert.equal(d.sendLogo, false);
});

test("conversa em andamento: mensagem normal não reapresenta menu", () => {
  const d = resolveMenuPresentation({ text: "Claro! Qual convênio você usa?", interactiveMenu: null, firstContact: false });
  assert.equal(d.interactiveKind, null);
  assert.equal(d.replyText, "Claro! Qual convênio você usa?");
  assert.equal(d.sendLogo, false);
});

test("primeiro contato com pergunta direta: resposta + logo + menu", () => {
  const d = resolveMenuPresentation({ text: "Vamos agendar! Qual especialidade?", interactiveMenu: null, firstContact: true });
  assert.equal(d.interactiveKind, "buttons");
  assert.equal(d.replyText, "Vamos agendar! Qual especialidade?");
  assert.equal(d.sendLogo, true);
});

test("Ver opções: somente a lista, sem texto de apresentação", () => {
  const d = resolveMenuPresentation({ text: MENU_OPTIONS_REPLY, interactiveMenu: "list", firstContact: false });
  assert.equal(d.interactiveKind, "list");
  assert.equal(d.replyText, "");
  assert.equal(d.sendLogo, false);
});

test("handoff não recebe menu automático de primeiro contato", () => {
  const d = resolveMenuPresentation({ text: "Certo, vou chamar um atendente.", interactiveMenu: null, firstContact: true, handoff: true });
  assert.equal(d.interactiveKind, null);
  assert.equal(d.sendLogo, true); // logo segue a regra de 3h mesmo no handoff
});

test("textos legados nunca são transmitidos quando há interativo", () => {
  for (const legacy of [GREETING_REPLY, MAIN_MENU_REPLY, MENU_OPTIONS_REPLY]) {
    const d = resolveMenuPresentation({ text: legacy, interactiveMenu: "buttons", firstContact: false });
    assert.equal(d.replyText, "", `legado vazou: ${legacy.slice(0, 30)}`);
  }
});

// --- Janela de retorno de 30 minutos (última mensagem DO PACIENTE) -----

const MIN = 60 * 1000;
function seedHistory(conversations: Map<string, { messages: StoredMessage[]; version: number }>, cid: string, entries: Array<{ role: "user" | "assistant"; ageMs: number }>) {
  conversations.set(`${OWNER}:${cid}`, {
    messages: entries.map((e, i) => ({
      role: e.role,
      content: `historico ${i}`,
      request_id: `old-${cid}-${i}`,
      created_at: new Date(Date.now() - e.ageMs).toISOString(),
    })),
    version: entries.length,
  });
}

async function menuFlagFor(deps: typeof attendanceDependencies, cid: string) {
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "qual o endereço da clínica?" }, deps);
  return { interactiveMenu: "interactiveMenu" in r ? r.interactiveMenu ?? null : null, firstContact: "firstContact" in r ? r.firstContact : false };
}

test("retorno com 10min desde a última mensagem do paciente: sem menu", async () => {
  const { deps, conversations } = fakeDeps();
  seedHistory(conversations, "conv-10min", [
    { role: "user", ageMs: 12 * MIN }, { role: "assistant", ageMs: 11 * MIN },
    { role: "user", ageMs: 10 * MIN }, { role: "assistant", ageMs: 9 * MIN },
  ]);
  const r = await menuFlagFor(deps, "conv-10min");
  assert.equal(r.interactiveMenu, null);
  assert.equal(r.firstContact, false);
});

test("retorno com 29min59s: ainda sem menu (limite exclusivo)", async () => {
  const { deps, conversations } = fakeDeps();
  seedHistory(conversations, "conv-29m", [
    { role: "user", ageMs: 30 * MIN }, { role: "assistant", ageMs: 29 * MIN + 59 * 1000 },
    { role: "user", ageMs: 29 * MIN + 58 * 1000 }, { role: "assistant", ageMs: 29 * MIN + 57 * 1000 },
  ]);
  const r = await menuFlagFor(deps, "conv-29m");
  assert.equal(r.interactiveMenu, null);
});

test("retorno com 30min: menu sem logo", async () => {
  const { deps, conversations } = fakeDeps();
  seedHistory(conversations, "conv-30m", [
    { role: "user", ageMs: 32 * MIN }, { role: "assistant", ageMs: 31 * MIN },
    { role: "user", ageMs: 30 * MIN + 2000 }, { role: "assistant", ageMs: 30 * MIN + 1000 },
  ]);
  const r = await menuFlagFor(deps, "conv-30m");
  assert.equal(r.interactiveMenu, "buttons");
  assert.equal(r.firstContact, false); // <3h → sem logo
});

test("retorno com 1h e 2h59: menu sem logo", async () => {
  for (const [cid, ageMin] of [["conv-1h", 60], ["conv-2h59", 179]] as const) {
    const { deps, conversations } = fakeDeps();
    seedHistory(conversations, cid, [
      { role: "user", ageMs: (ageMin + 2) * MIN }, { role: "assistant", ageMs: (ageMin + 1) * MIN },
      { role: "user", ageMs: ageMin * MIN + 2000 }, { role: "assistant", ageMs: ageMin * MIN + 1000 },
    ]);
    const r = await menuFlagFor(deps, cid);
    assert.equal(r.interactiveMenu, "buttons", `${ageMin}min`);
    assert.equal(r.firstContact, false, `${ageMin}min <3h`);
  }
});

test("retorno após 3h: menu + firstContact (logo)", async () => {
  const { deps, conversations } = fakeDeps();
  seedHistory(conversations, "conv-3h", [
    { role: "user", ageMs: 200 * MIN }, { role: "assistant", ageMs: 199 * MIN },
    { role: "user", ageMs: 181 * MIN }, { role: "assistant", ageMs: 180 * MIN },
  ]);
  const r = await menuFlagFor(deps, "conv-3h");
  assert.equal(r.interactiveMenu, "buttons");
  assert.equal(r.firstContact, true);
});

test("exemplo obrigatório: IA respondeu há 2h, paciente ausente 3h30 → logo + menu", async () => {
  const { deps, conversations } = fakeDeps();
  // A última mensagem da IA é MAIS RECENTE que a do paciente — a janela
  // de 3h deve medir o paciente, não a resposta da IA.
  seedHistory(conversations, "conv-ia-2h", [
    { role: "user", ageMs: 211 * MIN }, { role: "assistant", ageMs: 120 * MIN },
  ]);
  const r = await menuFlagFor(deps, "conv-ia-2h");
  assert.equal(r.firstContact, true, "3h30 sem mensagem do paciente = firstContact");
  assert.equal(r.interactiveMenu, "buttons");
});

test("conversa só com mensagens da IA: primeira fala do paciente = firstContact", async () => {
  const { deps, conversations } = fakeDeps();
  seedHistory(conversations, "conv-so-ia", [
    { role: "assistant", ageMs: 10 * MIN }, { role: "assistant", ageMs: 5 * MIN },
  ]);
  const r = await menuFlagFor(deps, "conv-so-ia");
  // firstContact garante menu+logo no runtime (fallback firstContact→buttons);
  // o flag interactiveMenu do attend não é necessário nesse caminho.
  assert.equal(r.firstContact, true);
});

test("janela de 30min mede a última mensagem DO PACIENTE, não da IA", async () => {
  const { deps, conversations } = fakeDeps();
  // Paciente falou há 40min, mas a IA respondeu há 5min (ex.: resposta
  // atrasada) — a janela conta do paciente → menu deve aparecer.
  seedHistory(conversations, "conv-ia-recente", [
    { role: "user", ageMs: 41 * MIN }, { role: "assistant", ageMs: 5 * MIN },
  ]);
  const r = await menuFlagFor(deps, "conv-ia-recente");
  assert.equal(r.interactiveMenu, "buttons");
});

test("conversa ativa <30min durante fluxo: não reapresenta menu", async () => {
  const { deps, conversations } = fakeDeps();
  const cid = "conv-ativa";
  await flowStates.set(flowKey(cid), consultationsState());
  seedHistory(conversations, cid, [
    { role: "user", ageMs: 20 * MIN }, { role: "assistant", ageMs: 19 * MIN },
    { role: "user", ageMs: 8 * MIN }, { role: "assistant", ageMs: 7 * MIN },
  ]);
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: "unimed" }, deps);
  assert.ok(!("interactiveMenu" in r) || !r.interactiveMenu, "menu não deveria reaparecer em conversa ativa");
});
