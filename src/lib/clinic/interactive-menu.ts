import type { WAMessageContent } from "@whiskeysockets/baileys";

// Menu inicial interativo do WhatsApp — camada de apresentação sobre o
// roteador existente. Os identificadores são determinísticos e trafegam
// como texto ("menu:<acao>") desde o clique até o attend, que os traduz
// para os mesmos caminhos dos fluxos atuais. Nenhuma regra de negócio
// vive aqui.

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

const BUTTON_REPLY = 1; // ButtonsMessage.Button.Type.RESPONSE

// Botões rápidos (máx. 3): duas ações diretas + "Ver opções" que abre a
// lista completa. O texto de apoio repete as opções numeradas do menu
// textual para clientes que não renderizam interativos.
export function buildMainMenuButtonsMessage(): WAMessageContent {
  return {
    buttonsMessage: {
      contentText: "Como posso ajudar você hoje? Toque em uma opção ou escreva sua dúvida.",
      footerText: "Procto Gastro — assistente virtual",
      buttons: [
        {
          buttonId: INTERACTIVE_MENU_ACTIONS.consultations,
          buttonText: { displayText: "Agendar consulta" },
          type: BUTTON_REPLY,
        },
        {
          buttonId: INTERACTIVE_MENU_ACTIONS.exams,
          buttonText: { displayText: "Exames e preparos" },
          type: BUTTON_REPLY,
        },
        {
          buttonId: INTERACTIVE_MENU_ACTIONS.more,
          buttonText: { displayText: "Ver opções" },
          type: BUTTON_REPLY,
        },
      ],
    },
  };
}

// Lista completa (6 opções) exibida após o clique em "Ver opções".
export function buildMainMenuListMessage(): WAMessageContent {
  return {
    listMessage: {
      title: "Menu principal",
      description: "Toque em uma opção ou escreva sua dúvida.",
      buttonText: "Ver opções",
      footerText: "Ou escreva livremente — também respondo dúvidas.",
      listType: 1, // ListMessage.ListType.SINGLE_SELECT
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
    },
  };
}

export function interactiveMenuPayload(kind: InteractiveMenuKind): WAMessageContent {
  return kind === "list" ? buildMainMenuListMessage() : buildMainMenuButtonsMessage();
}
