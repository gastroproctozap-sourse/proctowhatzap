import { proto } from "@whiskeysockets/baileys";
import type { BinaryNode, WAMessageContent } from "@whiskeysockets/baileys";
import { GREETING_REPLY, MAIN_MENU_REPLY, MENU_OPTIONS_REPLY } from "./conversation-style";

// Menu inicial interativo do WhatsApp — camada de apresentação sobre o
// roteador existente. Os identificadores são determinísticos e trafegam
// como texto ("menu:<acao>") desde o clique até o attend, que os traduz
// para os mesmos caminhos dos fluxos atuais. Nenhuma regra de negócio
// vive aqui.
//
// Formatos que o WhatsApp renderiza de verdade (verificado contra o
// comportamento do cliente oficial):
// - Botões: interactiveMessage native_flow (quick_reply) embrulhado em
//   viewOnceMessage com messageContextInfo DENTRO do wrapper — um
//   buttonsMessage legado é descartado silenciosamente pelo cliente.
// - Lista: listMessage clássico (proto) com o nó biz->list no relay —
//   compatível com iOS e Android.
// Ambos exigem nós binários adicionais no relayMessage (interactiveMenuRelayNodes),
// senão o WhatsApp aceita o envio mas não exibe a mensagem.

export const INTERACTIVE_MENU_ACTIONS = {
  consultations: "menu:consultations",
  exams: "menu:exams",
  procedures: "menu:procedures",
  knowledgeMedicos: "menu:knowledge:medicos",
  knowledgeConvenios: "menu:knowledge:convenios",
  human: "menu:human",
  more: "menu:more",
} as const;

export type InteractiveMenuKind = "buttons" | "list";

const ACTION_PATTERN = /^menu:[a-z][a-z:]*$/;

export function parseInteractiveMenuAction(text: string): string | null {
  const trimmed = text.trim();
  return ACTION_PATTERN.test(trimmed) ? trimmed : null;
}

// Perguntas canônicas enviadas ao RAG quando o paciente toca em opções de
// conhecimento — mesma pipeline de grounding de uma pergunta digitada.
export const MENU_KNOWLEDGE_QUERIES: Record<string, string> = {
  [INTERACTIVE_MENU_ACTIONS.knowledgeMedicos]: "quais médicos e especialidades a clínica tem?",
  [INTERACTIVE_MENU_ACTIONS.knowledgeConvenios]: "quais convênios e valores a clínica trabalha?",
};

const MENU_BODY = "Como posso ajudar você hoje? Toque em uma opção ou escreva sua dúvida.";
const MENU_FOOTER = "Procto Gastro — assistente virtual";

function quickReplyButton(id: string, displayText: string) {
  return {
    name: "quick_reply",
    buttonParamsJson: JSON.stringify({ display_text: displayText, id }),
  };
}

// Botões rápidos (máx. 3): duas ações diretas + "Ver opções" que abre a
// lista completa. Enviado como interactiveMessage native_flow dentro de
// viewOnceMessage — o formato que o cliente oficial usa e renderiza.
export function buildMainMenuButtonsMessage(): WAMessageContent {
  return {
    viewOnceMessage: {
      message: {
        messageContextInfo: {
          deviceListMetadata: {},
          deviceListMetadataVersion: 2,
        },
        interactiveMessage: proto.Message.InteractiveMessage.create({
          header: proto.Message.InteractiveMessage.Header.create({
            hasMediaAttachment: false,
          }),
          body: proto.Message.InteractiveMessage.Body.create({ text: MENU_BODY }),
          footer: proto.Message.InteractiveMessage.Footer.create({ text: MENU_FOOTER }),
          nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
            buttons: [
              quickReplyButton(INTERACTIVE_MENU_ACTIONS.consultations, "Agendar consulta"),
              quickReplyButton(INTERACTIVE_MENU_ACTIONS.exams, "Exames e preparos"),
              quickReplyButton(INTERACTIVE_MENU_ACTIONS.more, "Ver opções"),
            ],
          }),
        }),
      },
    },
  };
}

// Lista completa (6 opções) exibida após o clique em "Ver opções".
// ListMessage clássico: renderiza em iOS e Android; o toque retorna o
// rowId em listResponseMessage.singleSelectReply.selectedRowId.
export function buildMainMenuListMessage(): WAMessageContent {
  return {
    listMessage: proto.Message.ListMessage.create({
      title: "Menu principal",
      description: "Toque em uma opção ou escreva sua dúvida.",
      buttonText: "Ver opções",
      footerText: "Ou escreva livremente — também respondo dúvidas.",
      listType: proto.Message.ListMessage.ListType.SINGLE_SELECT,
      sections: [
        {
          title: "Atendimento",
          rows: [
            { title: "Agendar consulta", rowId: INTERACTIVE_MENU_ACTIONS.consultations },
            { title: "Exames e preparos", rowId: INTERACTIVE_MENU_ACTIONS.exams },
            { title: "Procedimentos", rowId: INTERACTIVE_MENU_ACTIONS.procedures },
            { title: "Médicos e especialidades", rowId: INTERACTIVE_MENU_ACTIONS.knowledgeMedicos },
            { title: "Convênios e valores", rowId: INTERACTIVE_MENU_ACTIONS.knowledgeConvenios },
            { title: "Falar com atendente", rowId: INTERACTIVE_MENU_ACTIONS.human },
          ],
        },
      ],
    }),
  };
}

export function interactiveMenuPayload(kind: InteractiveMenuKind): WAMessageContent {
  return kind === "list" ? buildMainMenuListMessage() : buildMainMenuButtonsMessage();
}

// Textos de apresentação legados que nunca mais são transmitidos quando
// há payload interativo — saudação, menu numerado e "ver opções". Todos
// continuam persistidos no histórico para contexto da conversa.
const MENU_PRESENTATION_TEXTS = new Set([GREETING_REPLY, MAIN_MENU_REPLY, MENU_OPTIONS_REPLY]);

export type MenuPresentationDecision = {
  // Tipo de payload interativo a enviar (null = nenhum).
  interactiveKind: InteractiveMenuKind | null;
  // Texto a transmitir ("" quando a apresentação é só o card/lista).
  replyText: string;
  // Logo da clínica: exclusivamente a janela de 3h (firstContact =
  // conversa vazia ou inatividade >=3h), nunca por comando MENU.
  sendLogo: boolean;
};

// Decisão pura de apresentação — separa a lógica do menu da lógica do
// logo, como exigido: o menu aparece nos gatilhos de entrada/comando e
// o logo apenas na primeira interação ou retorno após 3h.
export function resolveMenuPresentation(input: {
  text: string;
  interactiveMenu?: InteractiveMenuKind | null;
  firstContact: boolean;
  handoff?: boolean;
}): MenuPresentationDecision {
  const interactiveKind =
    input.interactiveMenu ?? (input.firstContact && !input.handoff ? "buttons" : null);
  const bareMenu = Boolean(interactiveKind) && MENU_PRESENTATION_TEXTS.has(input.text);
  const replyText = bareMenu ? "" : input.text;
  // Legenda do WhatsApp tem limite (~1024 chars): respostas longas vão
  // só como texto para não truncar a legenda.
  const sendLogo = input.firstContact && replyText.length <= 1024;
  return { interactiveKind, replyText, sendLogo };
}

// Nós binários que o WhatsApp exige em volta de mensagens interativas.
// Sem eles o relay aceita o envio (retorna "sent") mas o cliente
// descarta a mensagem silenciosamente — foi o que aconteceu em produção.
// Referência: formato emitido pelo cliente oficial (biz/interactive/
// native_flow + bot em conversas privadas; biz/list para listas).
export function interactiveMenuRelayNodes(
  payload: WAMessageContent,
  jid: string,
): BinaryNode[] | undefined {
  if (payload?.listMessage) {
    return [
      {
        tag: "biz",
        attrs: {},
        content: [{ tag: "list", attrs: { type: "product_list", v: "2" } }],
      },
    ];
  }
  const isInteractive = Boolean(
    payload?.viewOnceMessage || payload?.interactiveMessage,
  );
  if (!isInteractive) return undefined;
  const nodes: BinaryNode[] = [
    {
      tag: "biz",
      attrs: {},
      content: [
        {
          tag: "interactive",
          attrs: { type: "native_flow", v: "1" },
          content: [
            { tag: "native_flow", attrs: { v: "9", name: "mixed" } },
          ],
        },
      ],
    },
  ];
  // Conversas privadas recebem o nó bot (selo de IA); grupos não.
  if (!jid.endsWith("@g.us")) {
    nodes.push({ tag: "bot", attrs: { biz_bot: "1" } });
  }
  return nodes;
}
