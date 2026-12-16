import { getConversation, commitTurn, contextForReply } from "../supabase/conversations";
import { clinicId, storeConfigured } from "../supabase/store";
import { clinicQuery } from "../clinic/demo";
import { retrieveKnowledge, selectRelevantKnowledge, directPriceAnswer, directKnowledgeAnswer, directPriceExcerptAnswer, directConvenioAnswer, directPostExamAnswer, mergeKnowledgeSources } from "../knowledge/rag";
import { generateClinicReply } from "./service";
import { encodeIdentity, identificationTurn, protectedContext, publicIdentity, redactIdentityValues, redactPersonalData, restoreIdentity, visibleContent } from "../clinic/identification";
import { logger } from "../logger";
import { detectMenuOption, detectSchedulingIntent, handleMenuOption, handleContinuationMessage, isGenericScheduleAck, messageMentionsConvenio, type ConversationFlowState } from "../clinic/menu-router";
import { getFlowStateStore, type FlowStateStore } from "../clinic/flow-state-store";
import { defaultConsultationDeps, identificationAvailability } from "../clinic/consultation-agenda";
import type { ClinicAttendOps } from "../clinic/menu-router";
import { listExamCatalog, matchExamProcedureOptions, isPureExamNameAnswer, defaultExamAgendaOps, type ExamAgendaOps, type ExamProcedureOption } from "../clinic/exam-agenda";
import { detectSocialIntent, GREETING_REPLY, FAREWELL_REPLY, isSideQuestion, isInformationalIntent, isCompoundQuestionWithScheduling, isCompoundKnowledgeQuestion, isScheduleChangeRequest, SCHEDULE_OFFER_SUFFIX, NEXT_NEED_REPLY, SCHEDULE_CHANGE_REPLY, CONTINUE_OFFER, expandAbbreviations, SIDE_QUESTION_NO_SOURCE, SIDE_QUESTION_FLOW_REMINDER, isHumanHandoffOffer, isHumanHandoffAccept, isHumanHandoffDecline, HUMAN_ACCEPT_REPLY, HUMAN_DECLINE_REPLY, SCHEDULE_OFFER_TAG, isScheduleOfferAccept, isScheduleOfferDecline, SCHEDULE_OFFER_DECLINE_REPLY, isMenuBackCommand, isExitCommand, exitConfirmVerdict, EXIT_CONFIRM_TAG, EXIT_CONFIRM_REPLY, EXIT_DECLINE_REPLY, MAIN_MENU_REPLY, MENU_OPTIONS_REPLY, withMenuHint } from "../clinic/conversation-style";
import { extractConsultationHints } from "../clinic/consultation-flow";
import { INSTITUTIONAL_PRESENTATION, INSTITUTIONAL_PRESENTATION_TAG } from "../clinic/message-templates";
import { analyzePatientMessage, analysisToConsultationSeed } from "../clinic/intent-engine";
import { buildConversationMemory, memoryContextLine } from "../clinic/conversation-memory";
import { interpretClinicMessage, type SemanticInterpretation } from "./interpret";
import { defaultCampaignDeps } from "../clinic/campaign-deps";
import { handleCampaignReply } from "../clinic/campaign-service";
import { INTERACTIVE_MENU_ACTIONS, MENU_KNOWLEDGE_QUERIES, parseInteractiveMenuAction } from "../clinic/interactive-menu";

// Rótulo humano do contexto de agenda preservado ("de gastroenterologia
// para sexta-feira, 27/11 pela manhã") — usado na oferta e no aceite.
const WEEKDAY_PT = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
function scheduleContextLabel(hints: Partial<ConversationFlowState["data"]> | undefined): string | null {
  if (!hints) return null;
  const parts: string[] = [];
  if (hints.specialtyQuery) parts.push(`de ${hints.specialtyQuery}`);
  const pref = hints.slotPreference;
  const when: string[] = [];
  if (pref?.date) {
    const d = new Date(`${pref.date}T12:00:00-03:00`);
    if (!Number.isNaN(d.getTime())) {
      const wd = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Belem", weekday: "long" }).format(d);
      const md = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Belem", day: "2-digit", month: "2-digit" }).format(d);
      when.push(`${wd}, ${md}`);
    }
  } else if (pref?.weekday !== undefined && pref.weekday >= 0 && pref.weekday < 7) {
    when.push(WEEKDAY_PT[pref.weekday]);
  }
  if (pref?.nextWeek) when.push("na próxima semana");
  if (pref?.earliest) when.push("o quanto antes");
  if (pref?.minHour !== undefined) when.push(`a partir das ${pref.minHour}h`);
  if (pref?.period === "manha") when.push("pela manhã");
  else if (pref?.period === "tarde") when.push("pela tarde");
  else if (pref?.period === "noite") when.push("à noite");
  if (when.length) parts.push(`para ${when.join(" ")}`);
  return parts.length ? parts.join(" ") : null;
}

function requiresApprovedKnowledge(message: string) {
  const text = message.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /\b(preparo|jejum|colonoscopia|endoscopia|ultrassonografia|convenio|unimed|clinica|endereco|telefone|valor|preco|horario|especialidade|medico|procedimento)\b/.test(text);
}

// Entidade recente mencionada pelo paciente (exame, especialidade,
// procedimento) — usada para contextualizar perguntas informativas curtas
// ("quanto custa?", "e o preparo?") que dependem do assunto anterior.
const ENTITY_MENTION =
  /\b(ph[\s-]?metria|ph[\s-]?impedancia|manometria|colonoscopia|endoscopia|ultrassonografia|ultrassom|tomografia|raio-?x|holter|\bmapa\b|check.?up|ressonancia|mamografia|densitometria|gastro\w*|procto\w*|cardio\w*|dermat\w*|ortopedia|pediatria|psiquiatria|oftalm\w*|urolog\w*|oncolog\w*|nutri\w*|cirurgia|cirurgica|procedimento)\b/i;

function recentEntityContext(
  messages: Array<{ role: string; content: string }>,
  currentMessage: string,
): string | null {
  // A própria mensagem já traz a entidade → contexto desnecessário.
  if (ENTITY_MENTION.test(currentMessage)) return null;
  for (let i = messages.length - 1; i >= 0 && i >= messages.length - 16; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    const hit = m.content.match(ENTITY_MENTION);
    if (hit) return `o paciente se refere a "${hit[0]}"`;
  }
  return null;
}

// In-memory fallback for development without Supabase
const memoryConversations = new Map<string, { messages: Array<{ role: "user" | "assistant"; content: string; request_id?: string; sources?: unknown[]; created_at?: string }>; version: number }>();

// Estado do fluxo persistido via FlowStateStore (journal criptografado;
// fallback em memória quando journal indisponível). Chave inclui clínica.
const flowStates: FlowStateStore = getFlowStateStore();

function memoryGetConversation(ownerId: string, conversationId: string, allowNew = false) {
  const key = `${ownerId}:${conversationId}`;
  const saved = memoryConversations.get(key);
  if (!saved) {
    if (allowNew) {
      memoryConversations.set(key, { messages: [], version: 0 });
      return { conversation: null, messages: [] };
    }
    throw new Error("Conversa não encontrada (memória).");
  }
  return { conversation: { id: conversationId, version: saved.version }, messages: saved.messages };
}

function memoryCommitTurn(ownerId: string, conversationId: string, requestId: string, expectedVersion: number, question: string, answer: string, sources: unknown[]) {
  const key = `${ownerId}:${conversationId}`;
  const saved = memoryConversations.get(key);
  if (!saved) throw new Error("Conversa não encontrada (memória).");
  if (saved.version !== expectedVersion) throw new Error("Versão da conversa não corresponde (memória).");
  const now = new Date().toISOString();
  saved.messages.push({ role: "user", content: question, request_id: requestId, created_at: now });
  saved.messages.push({ role: "assistant", content: answer, request_id: requestId, sources, created_at: now });
  saved.version++;
  // Keep only last 50 messages in memory
  if (saved.messages.length > 50) saved.messages = saved.messages.slice(-50);
  return { conversationId, message: { role: "assistant" as const, content: answer }, sources };
}

// Mescla seed de fluxo: campos rasos do incoming prevalecem; slotPreference
// faz merge profundo (preferência mais recente por campo).
function mergeFlowSeed(
  base: ConversationFlowState["data"] | undefined,
  incoming: ConversationFlowState["data"] | undefined,
): ConversationFlowState["data"] | undefined {
  if (!base) return incoming;
  if (!incoming) return base;
  const out: ConversationFlowState["data"] = { ...base, ...incoming };
  const bp = base.slotPreference, ip = incoming.slotPreference;
  if (bp || ip) out.slotPreference = { ...(bp ?? {}), ...(ip ?? {}) };
  return out;
}

// Nova intenção de agendamento inequívoca durante fluxo ativo — nunca
// resposta de etapa (número, data dd/mm, sim/não, nome, CPF, escolha de
// lista). Detecta mudança de profissional, especialidade, modalidade ou
// pedido explícito de novo agendamento; conservador em etapas que
// aguardam dado específico (plano, descrição de especialidade, guia,
// identificação do paciente).
const FLOW_FREE_TEXT_STEPS: Partial<Record<string, number[]>> = {
  consultations: [6], // identificação do paciente (nome/CPF/nascimento)
};
function isNewBookingIntent(message: string, state: ConversationFlowState): boolean {
  const n = message.trim().toLowerCase();
  if (n.length < 3) return false;
  // Respostas estruturadas de etapa nunca reiniciam o fluxo.
  if (/^[\d\s.,;:!?\-–—()/]+$/.test(n)) return false;
  if (/^\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(n)) return false;
  if (/^(sim|não|nao|n|pular|confirmo|confirmar|cancelar|ok|certo|fechado|qualquer|tanto faz|sou eu|eu mesma|eu mesmo|claro|pode ser|pode|quero sim)[\s!.,?]*$/.test(n)) return false;
  // Pedidos de alteração/troca são tratados pela própria etapa.
  if (/(mudar|trocar|outro hor[áa]rio|prefiro outro|quero outro|outro dia|reagendar|desmarcar|remarcar|outro profissional|outro m[ée]dico|outro exame)/.test(n)) return false;
  // Etapas que aguardam dado específico nunca reiniciam.
  if (state.data.awaitingPlanName || state.data.awaitingSpecHelp || state.data.awaitingModality || state.data.examGuideStatus === "awaiting") return false;
  const step = state.step ?? 1;
  if ((FLOW_FREE_TEXT_STEPS[state.activeFlow ?? ""] ?? []).includes(step)) return false;
  // Menção a médico ("dr. Acácio") fora da etapa de escolha de
  // profissional é pedido de outro profissional → novo fluxo.
  const drMention = /\b(?:dr|dra|doutor|doutora)\.?\s+[a-zà-ú]{2,}/i.test(n);
  const professionalStep = state.activeFlow === "consultations" && step === 4;
  if (drMention && !professionalStep) return true;
  // "consulta com X", "exame para Y", "procedimento com Z" — pedido
  // explícito de serviço dirigido a um alvo.
  if (/\b(consulta|exame|procedimento|retorno)\s+(com|para)\b/i.test(n)) return true;
  // Verbo de agenda + substantivo de serviço. Na etapa de horários,
  // referência numérica à lista ("quero marcar o 1") é escolha, não
  // reinício.
  const bookingVerb = /\b(marcar|marca[cç][aã]o|agendar|agendamento)\b/i.test(n)
    || (/\b(quero|gostaria|preciso|solicito|fazer|realizar)\b/i.test(n) && /\b(consulta|exame|procedimento|retorno|hor[áa]rio)\b/i.test(n));
  if (bookingVerb) {
    if (step === 5 && /\d/.test(n)) return false;
    return true;
  }
  // Modalidade declarada fora da etapa inicial ("quero particular",
  // "pelo convênio Unimed") — mudança de modalidade reinicia.
  if (step >= 2 && /\b(particular|conv[êe]nio|unimed|bradesco|amil|sulamerica|hapvida|plano de saude)\b/i.test(n)) return true;
  return false;
}

// Resposta via RAG/LLM com fontes aprovadas. strictSources: sem fonte aprovada
// usa noSourceAnswer em vez de gerar resposta livre (evita inventar dados).
async function knowledgeReply(
  deps: typeof attendanceDependencies,
  opts: {
    ownerId: string;
    conversationId: string;
    requestId: string;
    expectedVersion: number;
    message: string;
    savedMessages: Array<{ role: string; content: string; request_id?: string; sources?: unknown[] }>;
    identity: ReturnType<typeof restoreIdentity>;
    binding: string;
    suffix?: string;
    // Etapas de identificação/confirmação de agendamento: a apresentação
    // institucional nunca é inserida nelas, mesmo em pergunta de preço.
    suppressInstitutional?: boolean;
    strictSources?: boolean;
    noSourceAnswer?: string;
    // Contexto de entidade para recuperação ("o paciente pergunta o preço
    // da phmetria") — entra só na pergunta de retrieval, nunca na resposta.
    entityContext?: string;
    // Pergunta institucional/autônoma: recuperação e validação usam apenas
    // a mensagem atual — o histórico não pode contaminar o assunto.
    standalone?: boolean;
  },
) {
  const cleanMessage = redactIdentityValues(opts.message, opts.identity);
  // Mensagens de fallback anteriores ("não consegui confirmar...") não carregam
  // informação e fazem o LLM imitar a recusa — removidas do contexto enviado.
  const historyMessages = opts.savedMessages.filter(m =>
    m.role !== "assistant" || !/^(não consegui confirmar|nao consegui confirmar|não encontrei essa informação|nao encontrei essa informação)/i.test(m.content.trim()));
  const context = contextForReply(
    protectedContext(historyMessages as Parameters<typeof protectedContext>[0]).map(m => ({ ...m, content: redactIdentityValues(m.content, opts.identity) })),
    cleanMessage,
  );
  const question = opts.standalone
    ? expandAbbreviations(cleanMessage)
    : expandAbbreviations(context
      .filter(m => m.role === "user" && !m.content.includes("identificação pendente da recepção"))
      .slice(-3)
      .map(m => m.content)
      .join("\n")
      .slice(-8000)) || expandAbbreviations(cleanMessage);
  const retrievalQuestion = opts.entityContext ? `${question}\nContexto: ${opts.entityContext}` : question;
  const expandedMessage = expandAbbreviations(cleanMessage);
  // Respostas diretas e filtragem de relevância validam termos contra a
  // mensagem atual + contexto de entidade explícito — NUNCA contra o
  // histórico cru: um exame citado em turnos anteriores ("phmetria") não
  // pode eleger o documento de uma pergunta nova e explícita
  // ("manometria anorretal", "endereço").
  const directQuestion = opts.entityContext
    ? `${expandedMessage}\nContexto: ${opts.entityContext}`
    : expandedMessage;
  // Recuperação em duas vias: a mensagem ATUAL sozinha define o assunto —
  // mudança de tema não pode ser soterrada pelo histórico; a consulta
  // contextual (histórico + entidade) só complementa, para anáforas como
  // "e o preparo?". Antes, o embedding da pergunta era dominado pelos
  // últimos turnos e recuperava documentos do assunto anterior.
  const currentRetrieval = expandAbbreviations(cleanMessage);
  // A via contextual só existe quando há entidade/memória para resolver
  // anáforas — uma consulta só-histórico seria a própria contaminação.
  const contextualRetrieval = opts.entityContext && retrievalQuestion !== currentRetrieval ? retrievalQuestion : null;
  const primarySources = await deps.retrieveKnowledge(currentRetrieval);
  const contextualSources = contextualRetrieval
    ? await deps.retrieveKnowledge(contextualRetrieval).catch(() => [] as typeof primarySources)
    : [];
  const sources = selectRelevantKnowledge(directQuestion, mergeKnowledgeSources(primarySources, contextualSources), expandedMessage);
  // Fonte inequívoca: preço → trecho literal com valor; demais assuntos →
  // conteúdo aprovado verbatim quando um termo distintivo casa com uma só
  // fonte. Ambos sem depender da reprodução verbatim pelo LLM. Pergunta
  // composta ("tem estacionamento? quanto custa a consulta?") nunca usa
  // resposta direta de item único — o LLM responde com todas as fontes.
  const compoundQuestion = isCompoundKnowledgeQuestion(cleanMessage);
  const direct = !compoundQuestion && sources.length
    ? (directPriceExcerptAnswer(directQuestion, sources)
      ?? directPriceAnswer(directQuestion, sources)
      ?? directConvenioAnswer(directQuestion, sources)
      ?? directPostExamAnswer(directQuestion, sources)
      ?? directKnowledgeAnswer(directQuestion, sources))
    : null;
  let content: string;
  if (direct) {
    content = direct;
  } else if (!sources.length && (opts.strictSources || requiresApprovedKnowledge(expandedMessage))) {
    content = opts.noSourceAnswer ?? "Não encontrei essa informação nas fontes aprovadas. A recepção precisa confirmar; solicite atendimento humano para essa dúvida.";
  } else {
    const reply = await deps.generateClinicReply(context, fetch, sources, { question: directQuestion, intentQuestion: expandedMessage, requestId: opts.requestId });
    content = reply.message.content;
  }
  // Apresentação institucional após resposta de preço: só quando a
  // pergunta tem intenção de valor (preço/custo/desconto/inclusão) E a
  // resposta realmente trouxe um valor em R$ — perguntas de preparo,
  // disponibilidade etc. nunca recebem o bloco. O marcador no título
  // evita repetição: se o assistente já apresentou a clínica nesta
  // conversa, a resposta de preço sai sem o bloco institucional.
  const priceQuestion = /\b(valor|preco|preço|custam?|quanto|qto|qt|fica|sai|cobra|cobram|parcela|or[cç]amento|desconto)\b/i.test(expandedMessage)
    // "inclui/incluso" só conta como intenção de preço quando junto de um
    // termo de valor — "o que está incluído no preparo?" não dispara.
    || (/\b(inclu[ií]d[oa]s?|inclui|incluso)\b/i.test(expandedMessage)
      && /\b(valor|preco|preço|custa|custo|quanto|fica|cobra|cobra[m]?|parcela|or[cç]amento|desconto)\b/i.test(expandedMessage));
  const priceAnswered = /R\$\s?\d/.test(content);
  // Supressão por preço, não por conversa: a apresentação só é omitida
  // quando uma resposta anterior JÁ apresentou o mesmo valor em R$.
  // Perguntar o preço de outro exame/consulta exibe o bloco de novo —
  // "uma apresentação por conversa" significava não repetir a mesma
  // resposta de preço, não banir o bloco pelo resto do histórico.
  const priceAmounts = (content.match(/R\$\s?[\d][\d.,]*/g) ?? [])
    .map(a => a.replace(/^R\$\s?/, ""));
  const alreadyPresented = opts.savedMessages.some(m => {
    if (m.role !== "assistant" || !m.content.includes(INSTITUTIONAL_PRESENTATION_TAG)) return false;
    if (!priceAmounts.length) return true;
    return priceAmounts.some(amount => m.content.includes(amount));
  });
  const suffix = opts.suffix ?? "";
  if (!opts.suppressInstitutional && priceQuestion && priceAnswered && !alreadyPresented) {
    // Ordem: apresentação institucional (que já termina com a pergunta de
    // continuidade) → sufixo auxiliar → valor do exame por último, com a
    // citação [n] junto. O lembrete de fluxo não pode ficar depois do
    // preço — ele antecede o valor para o preço continuar sendo a última
    // informação principal.
    const mid = suffix.trim();
    content = `${INSTITUTIONAL_PRESENTATION}\n\n${mid ? `${mid}\n\n` : ""}${content}`;
  } else {
    content += suffix;
  }
  const result = await deps.commitTurn(opts.ownerId, opts.conversationId, opts.requestId, opts.expectedVersion, cleanMessage, content, sources);
  return { ...result, identification: opts.identity ? publicIdentity(opts.identity) : null, userDisplay: cleanMessage };
}

export const attendanceDependencies = {
  getConversation: storeConfigured() ? getConversation : memoryGetConversation,
  commitTurn: storeConfigured() ? commitTurn : memoryCommitTurn,
  clinicId: storeConfigured() ? clinicId : () => "dev-fallback",
  lookup: (input: { phone?: string; fullName?: string; birthDate?: string; cpf?: string }) => clinicQuery<{ outcome: "candidate" | "not_found" | "multiple" | "technical_error" }>({ action: "identify", ...input }),
  // Disponibilidade da identificação vem do espelho Supabase (médicos
  // MED:* apenas) — nunca mais do SQL demo Professionals/Slots.
  availability: storeConfigured()
    ? identificationAvailability()
    : async () => ({ professionals: [], slots: [], paymentModes: [] }),
  retrieveKnowledge, generateClinicReply,
  clinicQuery,
  consultationAgenda: storeConfigured() ? defaultConsultationDeps() : null,
  examAgenda: storeConfigured() ? defaultExamAgendaOps : null,
  interpret: interpretClinicMessage,
  // Resposta a campanha de transmissão em massa: registra comparecimento/
  // impossibilidade/opt-out no recipient da campanha. Retorna null quando
  // a mensagem não é resposta de campanha — o fluxo normal segue.
  campaignReply: async (input: { jid: string; message: string }) => {
    const deps = defaultCampaignDeps();
    if (!deps) return null;
    return handleCampaignReply(deps, { conversationId: input.jid, message: input.message });
  },
};

type CampaignReplyFn = (input: { jid: string; message: string }) => Promise<{ text: string; humanHandoff?: boolean } | null>;
type AttendDeps = typeof attendanceDependencies & { campaignReply?: CampaignReplyFn };

// O nome de um exame digitado durante o fluxo de exames é resposta da
// etapa — nunca pergunta lateral. O interpretador semântico pode
// classificá-lo como "info" (uma palavra solta), mas a correspondência
// com o catálogo operacional decide: único ou ambíguo => resposta de
// fluxo; sem correspondência => o desvio para o RAG segue valendo.
async function examFlowNameSignal(
  message: string,
  state: ConversationFlowState,
  examAgenda: ExamAgendaOps | null | undefined,
): Promise<boolean> {
  if (state.activeFlow !== "exams") return false;
  const catalog = await (examAgenda?.listCatalog() ?? listExamCatalog()).catch(() => [] as ExamProcedureOption[]);
  if (!catalog.length) return false;
  const match = matchExamProcedureOptions(message, catalog);
  if (match.kind === "unique") return isPureExamNameAnswer(message, [match.exam]);
  if (match.kind === "ambiguous") return isPureExamNameAnswer(message, match.options);
  const pick = message.trim();
  return /^\d{1,2}$/.test(pick) && !!state.data.examOptions?.[parseInt(pick, 10) - 1];
}

async function attendTurn(input: { ownerId: string; conversationId: string, requestId: string, message: string; trustedPhone?: string; sessionId?: string }, deps: AttendDeps = attendanceDependencies) {
  const { ownerId, conversationId, requestId, message } = input;
  if (message.includes("demo-identification-v1:")) throw new Error("CONTROL_CONTENT_REJECTED");
  const saved = await deps.getConversation(ownerId, conversationId, true);
  
  // Get current flow state (persisted; chave inclui clínica para isolamento)
  const flowKey = `${deps.clinicId()}:${ownerId}:${conversationId}`;
  const hintsKey = `${flowKey}:hints`;
  let currentFlowState = await flowStates.get(flowKey);
  // Apresentação institucional após preço: suprimida durante etapas de
  // identificação do paciente e confirmação de agendamento — a resposta
  // de preço continua normal, só o bloco institucional não entra.
  const patientStage = currentFlowState?.data?.patientStage;
  const institutionalSuppressed = currentFlowState?.activeFlow != null && (
    currentFlowState.data?.awaitingPatientData === true
    || patientStage === "name" || patientStage === "cpf" || patientStage === "verify"
    || patientStage === "documents" || patientStage === "confirm"
  );
  // Encerra definitivamente o estado do fluxo (estado principal + dicas
  // guardadas) — usado em todo caminho de handoff para que uma conversa
  // transferida à recepção nunca seja retomada como se nada tivesse
  // acontecido. Histórico, journal e solicitações são preservados.
  const clearFlowState = async () => {
    await flowStates.set(flowKey, null);
    await flowStates.set(hintsKey, null);
  };
  // Marcado quando a mensagem atual é uma nova intenção de agenda no
  // MESMO serviço durante fluxo ativo — o caminho de menu reinicia o
  // fluxo do zero em vez de interpretá-la como resposta de etapa.
  let restartSameFlow = false;

  // Contexto do atendimento WhatsApp para o fluxo de consultas (Supabase)
  const attendOps: ClinicAttendOps = {
    context: {
      ownerId,
      conversationId,
      requestId,
      sessionId: input.sessionId,
      phone: input.trustedPhone,
    },
    agenda: deps.consultationAgenda ?? null,
    exams: deps.examAgenda ?? null,
  };
  
  const binding = JSON.stringify([deps.clinicId(), ownerId, conversationId]);

  // Idempotência por requestId: replay da mesma mensagem retorna a resposta
  // já commitada — nunca reprocessa fluxo, oferta de agenda ou handoff.
  const replayed = saved.messages.find(m => m.request_id === requestId && m.role === "assistant");
  if (replayed) {
    const replayIdentity = restoreIdentity(saved.messages, binding);
    return {
      conversationId,
      message: { role: "assistant" as const, content: replayed.content },
      sources: replayed.sources,
      identification: replayIdentity ? publicIdentity(replayIdentity) : null,
      userDisplay: visibleContent(saved.messages.find(m => m.request_id === requestId && m.role === "user")?.content || message),
    };
  }

  // Resposta a lembrete de campanha (Transmissão em massa): só intercepta
  // quando NÃO há fluxo de atendimento ativo — uma resposta de etapa
  // ("1", "particular", nome) sempre pertence ao fluxo. A resposta nunca
  // altera agendamento no XClinic: apenas registra o retorno da campanha
  // e, quando preciso, sinaliza a recepção via humanHandoff.
  if (!currentFlowState?.activeFlow && deps.campaignReply && input.trustedPhone) {
    const digits = input.trustedPhone.replace(/\D/g, "");
    if (digits) {
      const campaignHit = await deps.campaignReply({ jid: `${digits}@s.whatsapp.net`, message }).catch(() => null);
      if (campaignHit) {
        await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), campaignHit.text, []);
        return {
          conversationId,
          message: { role: "assistant" as const, content: campaignHit.text },
          sources: [],
          identification: null,
          userDisplay: message,
          ...(campaignHit.humanHandoff ? { humanHandoff: true } : {}),
        };
      }
    }
  }

  // Interpretação semântica da mensagem (intent-engine): datas relativas,
  // período, profissional, paciente referido, tópico informativo e
  // ambiguidades — tudo o que a mensagem explicita, sem inferência.
  const analysis = analyzePatientMessage(message);
  // Perguntas institucionais (endereço, telefone, funcionamento) são
  // autônomas: nunca herdam a entidade clínica da conversa anterior —
  // "qual o endereço da clínica?" não pode recuperar protocolo de preparo.
  const institutionalInfo = analysis.infoTopic === "endereco"
    || analysis.infoTopic === "contato"
    || analysis.infoTopic === "funcionamento";
  // Entidade explícita na mensagem atual ("manometria anorretal", "gastro")
  // também torna a pergunta autônoma para recuperação — o histórico não
  // pode diluir nem substituir o assunto explícito.
  const explicitEntity = ENTITY_MENTION.test(message);
  const entityCtx = (!institutionalInfo && !explicitEntity && analysis.kind === "info")
    ? recentEntityContext(saved.messages, message)
    : null;

  // Intenção social pura (saudação/despedida): responde sem tocar fluxos.
  // Despedida encerra o fluxo ativo; saudação preserva o estado para continuar.
  const socialIntent = detectSocialIntent(message);
  if (socialIntent) {
    const previousSocial = saved.messages.find(m => m.request_id === requestId && m.role === "assistant");
    if (previousSocial) {
      return { conversationId, message: { role: "assistant" as const, content: previousSocial.content }, sources: previousSocial.sources, identification: null, userDisplay: message };
    }
    if (socialIntent === "farewell") {
      await clearFlowState();
    }
    const replyText = socialIntent === "greeting" ? GREETING_REPLY : FAREWELL_REPLY;
    await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), replyText, []);
    // Saudação sempre reapresenta o menu interativo (o texto é suprimido
    // no envio — o card é a mensagem visível). Despedida não muda.
    return { conversationId, message: { role: "assistant" as const, content: replyText }, sources: [], identification: null, userDisplay: message, ...(socialIntent === "greeting" ? { interactiveMenu: "buttons" as const } : {}), ...(socialIntent === "farewell" ? { noMenuHint: true as const } : {}) };
  }

  // Resposta à oferta de continuidade ("Posso ajudar com mais alguma coisa?"):
  // "sim" → próxima necessidade; "não" → encerramento cordial; pedido de
  // alteração de horário → contexto operacional (nunca RAG, nunca troca
  // automática da solicitação).
  const lastAssistant = [...(saved.messages ?? [])].reverse().find(m => m.role === "assistant");

  // Memória conversacional estruturada: fatos do fluxo, dicas pré-oferta e
  // última oferta válida — derivada das fontes persistidas existentes
  // (journal/Supabase), sem armazenamento novo. Também reutilizada pelo
  // caminho de aceite da oferta de agenda.
  const hintsState = await flowStates.get(hintsKey).catch(() => null);
  const memory = buildConversationMemory({
    flowState: currentFlowState,
    hints: hintsState?.data ?? null,
    lastAssistant: lastAssistant ? { content: lastAssistant.content, created_at: (lastAssistant as { created_at?: string }).created_at } : null,
    analysis,
  });
  const memCtx = memoryContextLine(memory);
  // Contexto de entidade para retrieval: entidade recente + fatos
  // estruturados do atendimento (sem PII — memoryContextLine nunca emite
  // nomes, CPF ou dados civis).
  const ragEntityCtx = (institutionalInfo || explicitEntity)
    ? null
    : [entityCtx, memCtx ? `contexto do atendimento: ${memCtx}` : null]
      .filter(Boolean).join(" ") || null;

  // Navegação de menu e encerramento — interceptados antes de qualquer
  // fluxo para valer em todos os estágios:
  // 1) Confirmação de saída pendente ("...1-Sim 2-Não"): a resposta
  //    decide; o estado do fluxo é preservado na recusa.
  // 2) "menu"/"voltar" → menu principal; "sair" → confirmação.
  //    "5" só vale como sair fora de fluxo ativo — dentro dos fluxos é
  //    opção numerada real (ex.: 5º horário).
  if (lastAssistant?.content?.toLowerCase().includes(EXIT_CONFIRM_TAG)) {
    const verdict = exitConfirmVerdict(message);
    if (verdict) {
      const replyText = verdict === "accept" ? FAREWELL_REPLY : EXIT_DECLINE_REPLY;
      if (verdict === "accept") await clearFlowState();
      await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), replyText, []);
      return { conversationId, message: { role: "assistant" as const, content: replyText }, sources: [], identification: null, userDisplay: message, ...(verdict === "accept" ? { noMenuHint: true as const } : {}) };
    }
  }
  if (isMenuBackCommand(message)) {
    await clearFlowState();
    await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), MAIN_MENU_REPLY, []);
    return { conversationId, message: { role: "assistant" as const, content: MAIN_MENU_REPLY }, sources: [], identification: null, userDisplay: message, interactiveMenu: "buttons" as const };
  }
  // Menu interativo do WhatsApp: o clique chega como "menu:<acao>"
  // (extraído do rowId/buttonId pelo store). Cada ação reutiliza o
  // mecanismo existente — fluxos via handleMenuOption, conhecimento via
  // RAG com pergunta canônica, atendente via humanHandoff.
  const menuAction = parseInteractiveMenuAction(message);
  if (menuAction === INTERACTIVE_MENU_ACTIONS.more) {
    const listText = MENU_OPTIONS_REPLY;
    await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), listText, []);
    return { conversationId, message: { role: "assistant" as const, content: listText }, sources: [], identification: null, userDisplay: message, interactiveMenu: "list" as const };
  }
  if (menuAction === INTERACTIVE_MENU_ACTIONS.human) {
    await clearFlowState();
    await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), HUMAN_ACCEPT_REPLY, []);
    return { conversationId, message: { role: "assistant" as const, content: HUMAN_ACCEPT_REPLY }, sources: [], identification: null, userDisplay: message, humanHandoff: true };
  }
  const menuKnowledgeQuery = menuAction ? MENU_KNOWLEDGE_QUERIES[menuAction] : undefined;
  if (menuKnowledgeQuery) {
    const menuIdentity = restoreIdentity(saved.messages, binding);
    return knowledgeReply(deps, {
      ownerId, conversationId, requestId,
      expectedVersion: saved.conversation?.version || 0,
      message: menuKnowledgeQuery, savedMessages: saved.messages, identity: menuIdentity, binding,
      standalone: true,
    });
  }
  const interactiveFlowId =
    menuAction === INTERACTIVE_MENU_ACTIONS.consultations ? "consultations"
    : menuAction === INTERACTIVE_MENU_ACTIONS.exams ? "exams"
    : menuAction === INTERACTIVE_MENU_ACTIONS.procedures ? "procedures"
    : null;
  if (interactiveFlowId) {
    // Navegação explícita: encerra fluxo ativo (como "menu" digitado) e
    // injeta a opção determinística no ponto de detecção abaixo.
    await clearFlowState();
    currentFlowState = null;
  }
  const interactiveMenuOption = interactiveFlowId
    ? { id: interactiveFlowId as "exams" | "consultations" | "procedures", name: interactiveFlowId === "exams" ? "Exames" : interactiveFlowId === "procedures" ? "Procedimentos" : "Consultas", via: "menu" as const }
    : null;
  if (isExitCommand(message) || (!currentFlowState?.activeFlow && /^\s*5\s*[!.]*$/.test(message))) {
    // Conversa já encerrada (última resposta foi a despedida): um novo
    // "sair" recebe a despedida direto — a confirmação não é reaberta e
    // o ciclo confirmar→despedir→confirmar não se repete.
    const alreadyEnded = lastAssistant?.content === FAREWELL_REPLY;
    const replyText = alreadyEnded ? FAREWELL_REPLY : EXIT_CONFIRM_REPLY;
    await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), replyText, []);
    return { conversationId, message: { role: "assistant" as const, content: replyText }, sources: [], identification: null, userDisplay: message, noMenuHint: true as const };
  }

  if (lastAssistant?.content?.includes(CONTINUE_OFFER)) {
    const text = message.trim();
    const previousOffer = saved.messages.find(m => m.request_id === requestId && m.role === "assistant");
    if (previousOffer) {
      return { conversationId, message: { role: "assistant" as const, content: previousOffer.content }, sources: previousOffer.sources, identification: null, userDisplay: message };
    }
    let replyText: string | null = null;
    if (isScheduleChangeRequest(message)) replyText = SCHEDULE_CHANGE_REPLY;
    else if (/^(n[aã]o|nao|num|nops|agora n[aã]o|n[aã]o obrigado|n[aã]o precisa)[\s!.,?]*$/i.test(text)) replyText = FAREWELL_REPLY;
    else if (/^(sim|s+|pode|pode ser|ok|okay|claro|isso|isso mesmo|bora|vamos|manda|perfeito|certinho|certo|show|blz|beleza|uhum|aham|positivo)[\s!.,?]*$/i.test(text)) replyText = NEXT_NEED_REPLY;
    if (replyText) {
      await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), replyText, []);
      return { conversationId, message: { role: "assistant" as const, content: replyText }, sources: [], identification: null, userDisplay: message };
    }
  }

  // Oferta de atendimento humano pendente ("posso te encaminhar à recepção?"):
  // "sim" aceita a transferência — o coordenador marca o handoff após o envio;
  // "não" recusa cordialmente. Qualquer outra resposta segue o fluxo normal.
  const lastAssistantMsg = [...(saved.messages ?? [])].reverse().find(m => m.role === "assistant");
  if (lastAssistantMsg?.content && isHumanHandoffOffer(lastAssistantMsg.content)) {
    const previousHandoff = saved.messages.find(m => m.request_id === requestId && m.role === "assistant");
    if (previousHandoff) {
      return { conversationId, message: { role: "assistant" as const, content: previousHandoff.content }, sources: previousHandoff.sources, identification: null, userDisplay: message };
    }
    if (isHumanHandoffAccept(message)) {
      await clearFlowState();
      await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), HUMAN_ACCEPT_REPLY, []);
      return { conversationId, message: { role: "assistant" as const, content: HUMAN_ACCEPT_REPLY }, sources: [], identification: null, userDisplay: message, humanHandoff: true };
    }
    if (isHumanHandoffDecline(message)) {
      await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), HUMAN_DECLINE_REPLY, []);
      return { conversationId, message: { role: "assistant" as const, content: HUMAN_DECLINE_REPLY }, sources: [], identification: null, userDisplay: message };
    }
  }

  // Oferta de continuidade de agendamento ("...posso verificar os horários
  // disponíveis — é só me dizer a especialidade..."): "sim" retoma o fluxo de
  // consultas com as dicas guardadas; "não" recusa cordialmente. Nunca caem
  // no RAG nem no módulo legado de identificação.
  // Validade da oferta vem da memória estruturada (última msg do assistente
  // + TTL de 24h) — oferta vencida não é reativada por resposta tardia.
  if (!currentFlowState?.activeFlow && memory.lastOffer?.kind === "schedule" && memory.lastOffer.fresh) {
    const previousScheduleOffer = saved.messages.find(m => m.request_id === requestId && m.role === "assistant");
    if (previousScheduleOffer) {
      return { conversationId, message: { role: "assistant" as const, content: previousScheduleOffer.content }, sources: previousScheduleOffer.sources, identification: null, userDisplay: message };
    }
    if (isScheduleOfferAccept(message)) {
      const seedData = hintsState?.data && Object.keys(hintsState.data).length ? hintsState.data : undefined;
      await flowStates.set(hintsKey, null);
      // A mensagem do usuário que originou a oferta carrega as pistas
      // (especialidade, período) — reprocessada como pedido de agenda.
      const trigger = [...(saved.messages ?? [])].reverse().find(m => m.role === "user")?.content;
      const { response, newState } = await handleMenuOption(
        { id: 'consultations', name: 'Consultas', via: 'text' },
        saved.messages.map(m => m.content),
        null,
        deps.clinicQuery,
        attendOps,
        trigger,
        seedData,
      );
      if (newState.activeFlow) await flowStates.set(flowKey, newState);
      // Confirmação contextual antes da pergunta do fluxo — o paciente já
      // disse especialidade/data/período, não precisa repeti-los.
      const ctxLabel = scheduleContextLabel(seedData);
      const finalResponse = withMenuHint((ctxLabel ? `Claro! Vou verificar os horários ${ctxLabel}.\n\n` : "") + response);
      await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), finalResponse, []);
      return { conversationId, message: { role: "assistant" as const, content: finalResponse }, sources: [], identification: null, userDisplay: message };
    }
    if (isScheduleOfferDecline(message)) {
      await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), SCHEDULE_OFFER_DECLINE_REPLY, []);
      return { conversationId, message: { role: "assistant" as const, content: SCHEDULE_OFFER_DECLINE_REPLY }, sources: [], identification: null, userDisplay: message };
    }
  }

  // Interpretação semântica (LLM) — preenche lacunas SOMENTE quando a análise
  // determinística é inconclusiva: kind "other", info sem tópico, ambiguidades
  // ou info sem nenhuma entidade no contexto. O resultado é validado por
  // esquema e âncoras de entidade; falhas retornam null e o pipeline
  // determinístico segue intacto. Nunca semeia estado de fluxo nem executa
  // operações — só influencia roteamento e contexto de retrieval.
  const semanticInconclusive =
    analysis.kind === "other" ||
    analysis.ambiguities.length > 0 ||
    (analysis.kind === "info" && !analysis.infoTopic) ||
    (analysis.kind === "info" && !ENTITY_MENTION.test(message) && !entityCtx && !memCtx);
  let semantic: SemanticInterpretation | null = null;
  if (semanticInconclusive && typeof deps.interpret === "function") {
    const recentUser = (saved.messages ?? []).filter(m => m.role === "user").slice(-4).map(m => m.content);
    const knownEntities = [...new Set([
      memory.specialty?.value, memory.examType?.value, memory.professional?.value,
      ...recentUser.flatMap(m => m.match(new RegExp(ENTITY_MENTION.source, "gi")) ?? []),
    ].filter((v): v is string => typeof v === "string" && v.length > 0))];
    semantic = await deps.interpret({
      message,
      context: {
        memoryContext: memCtx,
        activeFlow: currentFlowState?.activeFlow ?? null,
        lastAssistant: lastAssistant?.content ?? null,
        recentUserMessages: recentUser,
        knownEntities,
      },
    }).catch(() => null);
  }
  const semanticHigh = semantic?.confidence === "high" ? semantic : null;
  const semanticSchedule = semanticHigh?.primaryIntent === "schedule";
  // Resposta de etapa numérica ("1"–"9") ou data pura ("20/12"):
  // escolha de opção do fluxo ativo — nunca troca de serviço, mesmo que
  // o interpretador semântico a classifique como agenda de outro fluxo
  // (observado em produção: "1" na etapa de modalidade virou exames).
  const bareOptionAnswer = /^\s*(\d{1,2}|\d{1,2}[\/\-.]\d{1,2}([\/\-.]\d{2,4})?)\s*$/.test(message);
  // Troca de serviço por interpretação semântica exige um sinal
  // determinístico independente — intenção de agenda reconhecida pela
  // análise, referência temporal ou entidade explícita. O LLM sozinho
  // não pode sequestrar respostas de etapa ("particular", "1", datas,
  // nomes) para outro fluxo: observado em produção, "particular" na
  // etapa de modalidade de exames virou início de consultas.
  const semanticServiceAllowed = semanticSchedule && !analysis.ambiguities.length && (
    analysis.kind === "schedule"
    || !!(analysis.date || analysis.weekday !== undefined || analysis.period
      || analysis.minHour !== undefined || analysis.earliest || analysis.nextWeek)
    || explicitEntity
  );
  const semanticEntity = semanticHigh?.referenceEntity ?? semanticHigh?.entity ?? null;
  const effectiveEntityCtx = semanticEntity && !institutionalInfo && !explicitEntity
    ? [entityCtx, semanticHigh?.referenceEntity ? `o paciente se refere a "${semanticEntity}"` : `item citado: "${semanticEntity}"`, memCtx ? `contexto do atendimento: ${memCtx}` : null]
        .filter(Boolean).join(" ") || null
    : ragEntityCtx;

  // Pedido de alteração de agenda fora de fluxo ativo: contexto operacional,
  // nunca RAG nem alteração automática da solicitação.
  if (!currentFlowState?.activeFlow && (isScheduleChangeRequest(message) || semanticHigh?.primaryIntent === "schedule_change")) {
    const previousChange = saved.messages.find(m => m.request_id === requestId && m.role === "assistant");
    if (previousChange) {
      return { conversationId, message: { role: "assistant" as const, content: previousChange.content }, sources: previousChange.sources, identification: null, userDisplay: message };
    }
    await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), SCHEDULE_CHANGE_REPLY, []);
    return { conversationId, message: { role: "assistant" as const, content: SCHEDULE_CHANGE_REPLY }, sources: [], identification: null, userDisplay: message };
  }

  // Estado 'exams' residual (TTL 24h) não pode sequestrar uma nova
  // intenção explícita de OUTRO serviço — ex.: paciente com fluxo de
  // exames aberto pede "consulta com gastro amanhã de manhã". O fluxo
  // de exames agora tem etapas reais: respostas que miram o próprio
  // fluxo (nome de exame, "quero agendar colonoscopia", opção numerada)
  // são continuação, não reinício — o reset só ocorre quando a intenção
  // detectada é de consultations/procedures ou pergunta composta.
  // "Agendar"/"Quero marcar" sem substantivo de serviço é confirmação
  // genérica — dentro do fluxo de exames ela continua o exame já
  // selecionado e jamais reinicia como Consulta. Declarado fora do bloco
  // para também neutralizar a troca de fluxo por interpretação semântica.
  const examsGenericAck = currentFlowState?.activeFlow === "exams" && isGenericScheduleAck(message);
  if (currentFlowState?.activeFlow === "exams") {
    const flowOfService = (s?: string | null) =>
      s === "consultation" ? "consultations" : s === "procedure" ? "procedures" : s === "exam" ? "exams" : null;
    const analysisFlow = analysis.kind === "schedule" ? flowOfService(analysis.service) : null;
    const semanticFlow = !bareOptionAnswer && semanticServiceAllowed ? flowOfService(semanticHigh?.service ?? null) : null;
    const menuHit = detectMenuOption(message) ?? detectSchedulingIntent(message);
    // Respostas numéricas ("1"–"4") pertencem ao fluxo ativo — "2" é a
    // segunda opção da lista de horários de exames, não "Consultas" do
    // menu raiz. Somente intenção em linguagem natural (via "text",
    // detectSchedulingIntent, análise semântica) pode trocar de serviço.
    const menuFlow = menuHit && menuHit.via !== "number" && menuHit.id !== "other" ? menuHit.id : null;
    const hasNewIntent = !examsGenericAck
      && (isCompoundQuestionWithScheduling(message)
        || [analysisFlow, semanticFlow, menuFlow].some(f => !!f && f !== "exams"));
    if (hasNewIntent) {
      await flowStates.set(flowKey, null);
      currentFlowState = null;
    }
  }

  // Perguntas de agenda com "?" ("tem para dia 20/12?", "tem médico quinta
  // de manhã?") carregam sinal temporal que o fluxo deve consumir como
  // preferência — não são pergunta lateral de conhecimento. O desvio para
  // o RAG só vale sem sinal temporal ou com marcador informativo explícito
  // (preparo, valor, convênio, resultado...).
  const temporalSignal = !!(analysis.date || analysis.weekday !== undefined || analysis.period
    || analysis.minHour !== undefined || analysis.earliest || analysis.nextWeek);
  const agendaSignal = (temporalSignal || semanticSchedule) && !isInformationalIntent(message);

  // Check for continuation of existing flow FIRST (before menu detection)
  if (currentFlowState && currentFlowState.activeFlow) {
    logger.info("Attend", "Checking flow continuation", { activeFlow: currentFlowState.activeFlow });
    const context = saved.messages?.map(m => m.content) || [];

    // "0" = escape para a recepção anunciado na etapa de especialidade do
    // fluxo de consultas ("...ou digite 0 para falar com a recepção"). O
    // fluxo não implementa a opção — sem este tratamento o menu seria
    // repetido. Responde como aceite de handoff: o coordenador marca a
    // conversa como humana após o envio e as respostas automáticas pausam.
    if (currentFlowState.activeFlow === "consultations" && currentFlowState.step === 3
      && /^0[\s!.,?]*$/.test(message.trim())) {
      const previousZero = saved.messages.find(m => m.request_id === requestId && m.role === "assistant");
      if (previousZero) {
        return { conversationId, message: { role: "assistant" as const, content: previousZero.content }, sources: previousZero.sources, identification: null, userDisplay: message };
      }
      await clearFlowState();
      await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), HUMAN_ACCEPT_REPLY, []);
      return { conversationId, message: { role: "assistant" as const, content: HUMAN_ACCEPT_REPLY }, sources: [], identification: null, userDisplay: message, humanHandoff: true };
    }

    // Pergunta intermediária durante qualquer fluxo ativo: responde via RAG
    // sem avançar nem perder o estado. Cobre perguntas com "?"
    // (isSideQuestion), intenção informativa explícita sem "?"
    // ("gostaria de saber sobre o preparo da phmetria") e perguntas
    // informativas abertas que os marcadores lexicais não alcançam
    // ("sobre a clínica", "o que a clínica faz?" — detectadas pelo
    // interpretador semântico). No fluxo de exames, por exemplo, "quanto
    // custa?" não deve encerrar o atendimento na recepção — o RAG responde
    // e o fluxo é preservado. Respostas de fluxo (número, opção, data)
    // não são info de alta confiança e seguem a continuação normal.
    // A classificação "info" do interpretador basta para o desvio lateral:
    // o LLM pode devolver confiança "low" em perguntas vagas ("sobre a
    // clínica") sem que isso as torne ambíguas — o RAG decide com as
    // fontes aprovadas e, sem fonte, responde o fallback suave com o
    // lembrete de fluxo. Confiança alta continua exigida para schedule,
    // handoff e esclarecimentos.
    const semanticInfoQuestion = semantic?.primaryIntent === "info"
      && analysis.kind !== "schedule"
      && message.trim().length > 3
      && !/^\d/.test(message.trim());
    // Quando o fluxo aguarda uma resposta de texto livre (ex.: nome do
    // plano de saúde, descrição de especialidade), a mensagem É a resposta
    // esperada — nunca uma pergunta lateral, mesmo que o interpretador a
    // classifique como "info" (ex.: nome de convênio desconhecido).
    const awaitingFlowAnswer = currentFlowState.activeFlow === "consultations"
      && (currentFlowState.data.awaitingPlanName === true || currentFlowState.data.awaitingSpecHelp === true);
    // Exame + menção a convênio NUNCA é pergunta lateral: a guia médica é
    // obrigatória e o fluxo precisa exigi-la (regra de exames por convênio).
    const convenioExamSignal = currentFlowState.activeFlow === "exams" && messageMentionsConvenio(message);
    // Nome de exame digitado durante o fluxo de exames é resposta da
    // etapa — o interpretador semântico pode classificá-lo como "info"
    // (uma palavra solta como "manometria"), mas ele nunca deve ser
    // desviado para o RAG. Só o catch-all semântico é suspenso: perguntas
    // laterais determinísticas ("?", marcadores de informação) seguem
    // desviando normalmente.
    const examsNameSignal = (isInformationalIntent(message) || semanticInfoQuestion)
      && currentFlowState.activeFlow === "exams" && !isSideQuestion(message)
      ? await examFlowNameSignal(message, currentFlowState, deps.examAgenda)
      : false;
    if (currentFlowState.activeFlow && !awaitingFlowAnswer && !convenioExamSignal && (isSideQuestion(message) || ((isInformationalIntent(message) || semanticInfoQuestion) && !examsNameSignal)) && !agendaSignal
      && !semanticSchedule && semanticHigh?.primaryIntent !== "schedule_change") {
      const previousSide = saved.messages.find(m => m.request_id === requestId && m.role === "assistant");
      if (previousSide) {
        return { conversationId, message: { role: "assistant" as const, content: previousSide.content }, sources: previousSide.sources, identification: null, userDisplay: message };
      }
      // A pergunta lateral pode trazer dicas de agenda ("só posso de manhã",
      // "prefiro o Dr. Silva") — preservadas no estado do fluxo.
      const sideHints = currentFlowState.activeFlow === "consultations" ? extractConsultationHints(message) : {};
      if (Object.keys(sideHints).length) {
        const merged = { ...currentFlowState.data, ...sideHints };
        const pref = { ...(currentFlowState.data.slotPreference ?? {}), ...(sideHints.slotPreference ?? {}) };
        if (Object.keys(pref).length) merged.slotPreference = pref;
        else delete merged.slotPreference;
        await flowStates.set(flowKey, { ...currentFlowState, data: merged });
      }
      const identity = restoreIdentity(saved.messages, binding);
      // Lembrete de fluxo pendente: enviado uma vez por sequência de
      // perguntas laterais — não repetir em toda resposta informativa.
      const sideSuffix = /Continuamos no seu agendamento/.test(lastAssistant?.content ?? "")
        ? undefined
        : SIDE_QUESTION_FLOW_REMINDER;
      return knowledgeReply(deps, {
        ownerId, conversationId, requestId,
        expectedVersion: saved.conversation?.version || 0,
        message, savedMessages: saved.messages, identity, binding,
        strictSources: true,
        noSourceAnswer: SIDE_QUESTION_NO_SOURCE,
        suffix: sideSuffix,
        suppressInstitutional: institutionalSuppressed,
        entityContext: effectiveEntityCtx ?? undefined,
        standalone: institutionalInfo || explicitEntity,
      });
    }

    // Nova intenção de agenda explícita para OUTRO serviço durante fluxo
    // ativo ("quero agendar exame" no meio de uma consulta): a mensagem
    // atual define o assunto — o caminho de menu troca de fluxo em vez de
    // responder a etapa anterior. detectSchedulingIntent exige verbo de
    // agenda e exclui perguntas informativas; respostas de etapa ("2",
    // nome, data, "consulta com a dra. X") não disparam. Mesmo serviço
    // segue na continuação — não reinicia o que já está em andamento.
    const explicitServiceFlow = examsGenericAck ? null
      : analysis.kind === "schedule" && analysis.service && !analysis.ambiguities.length
        ? ({ consultation: "consultations", exam: "exams", procedure: "procedures" } as const)[analysis.service]
        : !bareOptionAnswer && semanticServiceAllowed && semanticHigh?.service
          ? ({ consultation: "consultations", exam: "exams", procedure: "procedures" } as const)[semanticHigh.service]
          : null;
    const schedIntent = examsGenericAck
      ? null
      : detectSchedulingIntent(message);
    const restartFlow = explicitServiceFlow
      ?? (schedIntent && schedIntent.id !== "other" ? schedIntent.id : null);
    const switchFlow = restartFlow !== null && restartFlow !== currentFlowState.activeFlow;
    // Nova intenção de agenda no MESMO serviço ("marcar consulta com dr
    // X" durante a etapa de horários, troca de modalidade): não é
    // resposta da etapa — reinicia o fluxo do zero, sem herdar dados,
    // profissional, modalidade ou horários do atendimento anterior.
    // Respostas válidas de etapa (números, datas, sim/não, dados do
    // paciente) são preservadas pela continuação normal.
    restartSameFlow = !switchFlow
      && restartFlow !== null
      && restartFlow === currentFlowState.activeFlow
      && isNewBookingIntent(message, currentFlowState);
    if (restartSameFlow) await clearFlowState();

    const continuationResult = (switchFlow || restartSameFlow) ? null : await handleContinuationMessage(message, context, currentFlowState, deps.clinicQuery, attendOps);

    if (continuationResult) {
      logger.info("MenuOption", "Flow continuation handled", { responseLength: continuationResult.response.length });

      // Update flow state
      if (continuationResult.humanHandoff) {
        await clearFlowState();
      } else if (continuationResult.newState.activeFlow) {
        await flowStates.set(flowKey, continuationResult.newState);
      } else {
        await flowStates.set(flowKey, null);
      }
      
      const hintedResponse = withMenuHint(continuationResult.response);
      await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), hintedResponse, []);
      return { conversationId, message: { role: "assistant" as const, content: hintedResponse }, sources: [], identification: null, userDisplay: message, ...(continuationResult.humanHandoff ? { humanHandoff: true as const } : {}) };
    }
  }
  
  // Intenção composta ("quero agendar, mas antes: qual o valor?"): responde
  // a pergunta via RAG e oferece a verificação de agenda como próximo passo.
  // As dicas de agenda da mensagem ficam guardadas para o fluxo de consultas.
  if (isCompoundQuestionWithScheduling(message)) {
    const previousCompound = saved.messages.find(m => m.request_id === requestId && m.role === "assistant");
    if (previousCompound) {
      return { conversationId, message: { role: "assistant" as const, content: previousCompound.content }, sources: previousCompound.sources, identification: null, userDisplay: message };
    }
    const compoundHints = extractConsultationHints(message);
    if (Object.keys(compoundHints).length) {
      await flowStates.set(hintsKey, { activeFlow: "consultations", data: compoundHints, step: 1 });
    }
    // Oferta contextualizada quando já sabemos especialidade/data/período —
    // nunca pedir de novo o que o paciente já informou.
    const ctxLabel = scheduleContextLabel(compoundHints);
    const compoundSuffix = ctxLabel
      ? `\n\nSe quiser, já posso verificar os horários disponíveis ${ctxLabel} — é só me confirmar.`
      : SCHEDULE_OFFER_SUFFIX;
    const compoundIdentity = restoreIdentity(saved.messages, binding);
    return knowledgeReply(deps, {
      ownerId, conversationId, requestId,
      expectedVersion: saved.conversation?.version || 0,
      message, savedMessages: saved.messages, identity: compoundIdentity, binding,
      suffix: compoundSuffix,
      suppressInstitutional: institutionalSuppressed,
      entityContext: effectiveEntityCtx ?? undefined,
      standalone: institutionalInfo || explicitEntity,
    });
  }

  // Ambiguidade de serviço ("quero fazer gastro" ou needsClarification
  // semântico): consulta ou exame? Esclarecer — nunca rotear por inferência
  // fora de fluxo ativo.
  const clarifyNeeded = analysis.ambiguities.includes("service_unclear")
    || (semanticHigh?.needsClarification === true
      && (semanticHigh.primaryIntent === "schedule" || semanticHigh.primaryIntent === "other"));
  if (!currentFlowState?.activeFlow && clarifyNeeded) {
    const previousAmbiguity = saved.messages.find(m => m.request_id === requestId && m.role === "assistant");
    if (previousAmbiguity) {
      return { conversationId, message: { role: "assistant" as const, content: previousAmbiguity.content }, sources: previousAmbiguity.sources, identification: null, userDisplay: message };
    }
    const clarifySubject = analysis.specialty ?? semanticHigh?.entity ?? null;
    const clarify = clarifySubject
      ? `Só para eu te ajudar melhor: você gostaria de marcar uma consulta com ${clarifySubject} ou está procurando algum exame ou procedimento?`
      : "Só para eu te ajudar melhor: o que você gostaria de agendar — uma consulta, um exame ou um procedimento?";
    await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), clarify, []);
    return { conversationId, message: { role: "assistant" as const, content: clarify }, sources: [], identification: null, userDisplay: message };
  }

  // Entidade informativa ambígua ("preparo de esofagia"): o interpretador
  // semântico sinaliza needsClarification — esclarecer o item específico
  // em vez de arriscar orientação de preparo para exame errado.
  if (!currentFlowState?.activeFlow && semanticHigh?.primaryIntent === "info" && semanticHigh.needsClarification) {
    const previousInfoClarify = saved.messages.find(m => m.request_id === requestId && m.role === "assistant");
    if (previousInfoClarify) {
      return { conversationId, message: { role: "assistant" as const, content: previousInfoClarify.content }, sources: previousInfoClarify.sources, identification: null, userDisplay: message };
    }
    const clarify = "Só para eu te ajudar melhor: poderia me confirmar o exame, procedimento ou consulta específico sobre o qual você deseja a informação?";
    await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), clarify, []);
    return { conversationId, message: { role: "assistant" as const, content: clarify }, sources: [], identification: null, userDisplay: message };
  }

  // Pedido de atendimento humano: o intent-engine marca kind="handoff" e a
  // interpretação semântica cobre variantes que os detectores literais não
  // alcançam. Ambos reutilizam o caminho homologado de aceite (humanHandoff)
  // — o coordenador pausa a automação e registra o encaminhamento.
  // O handoff semântico exige ausência de sinal de serviço/agenda na
  // mensagem atual: com o contexto saturado de "recepção/atendente" (pós
  // handoff ou atendimento humano), o LLM pode classificar como "handoff"
  // uma resposta de agenda ("Gastro", "Consulta") — o que reencaminhava o
  // paciente à recepção em loop. Sinais determinísticos fortes (kind
  // schedule/handoff, especialidade, exame, intenção de agenda) prevalecem.
  const deterministicCareSignal =
    analysis.kind === "schedule" ||
    analysis.kind === "handoff" ||
    analysis.service !== null ||
    !!analysis.specialty ||
    !!analysis.examType ||
    !!analysis.procedureType ||
    !!analysis.modality ||
    !!analysis.consultationType ||
    !!detectSchedulingIntent(message) ||
    !!detectMenuOption(message);
  const semanticHandoff = semanticHigh?.primaryIntent === "handoff" && !deterministicCareSignal;
  if (!currentFlowState?.activeFlow && (analysis.kind === "handoff" || semanticHandoff)) {
    const previousHandoffReq = saved.messages.find(m => m.request_id === requestId && m.role === "assistant");
    if (previousHandoffReq) {
      return { conversationId, message: { role: "assistant" as const, content: previousHandoffReq.content }, sources: previousHandoffReq.sources, identification: null, userDisplay: message };
    }
    await clearFlowState();
    await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), HUMAN_ACCEPT_REPLY, []);
    return { conversationId, message: { role: "assistant" as const, content: HUMAN_ACCEPT_REPLY }, sources: [], identification: null, userDisplay: message, humanHandoff: true };
  }

  // Check for menu option ONLY if no active flow. Além das palavras do menu,
  // detectSchedulingIntent cobre pedidos de agenda em linguagem natural
  // ("quero agendar com o gastro") e os encaminha ao fluxo operacional
  // correto — o módulo legado de identificação não deve interceptá-los.
  logger.info("Attend", "Checking for menu option", { message: message.substring(0, 50) });
  // O intent-engine cobre o que os detectores lexicais não veem — perguntas
  // de disponibilidade ("tem médico quinta de manhã?") e intenções com
  // entidades explícitas. Somente kind=schedule sem ambiguidade; info,
  // handoff, alteração e social já foram tratados acima.
  const engineFlow =
    analysis.kind === "schedule" && analysis.service && !analysis.ambiguities.length
      ? ({ consultation: "consultations", exam: "exams", procedure: "procedures" } as const)[analysis.service]
      : semanticServiceAllowed
        ? ({ consultation: "consultations", exam: "exams", procedure: "procedures" } as const)[semanticHigh!.service ?? "consultation"]
        : null;
  let menuOption =
    interactiveMenuOption
    ?? (detectMenuOption(message)
      || detectSchedulingIntent(message)
      || (engineFlow
        ? { id: engineFlow, name: engineFlow === "exams" ? "Exames" : engineFlow === "procedures" ? "Procedimentos" : "Consultas", via: "text" as const }
        : null));
  // Grafia aproximada de exame ("coloscopia") não casa nos termos
  // lexicais e detectSchedulingIntent cai em "consultations" por
  // default. O catálogo real decide antes do desvio: se a mensagem
  // corresponde a um exame — único ou ambíguo (o fluxo desambigua
  // com lista numerada) — o fluxo é de exames.
  if (menuOption?.id === "consultations") {
    const examCatalog = await (deps.examAgenda?.listCatalog() ?? listExamCatalog()).catch(() => [] as ExamProcedureOption[]);
    if (examCatalog.length) {
      const examMatch = matchExamProcedureOptions(message, examCatalog);
      if (examMatch.kind !== "none") {
        menuOption = { id: "exams", name: "Exames", via: "text" };
      }
    }
  }
  logger.info("Attend", "Menu option detection result", { menuOption: menuOption ? menuOption.id : 'null' });

  if (menuOption) {
    logger.info("MenuOption", "Detected menu option", { option: menuOption.id, name: menuOption.name });
    const context = saved.messages?.map(m => m.content) || [];
    // Dicas de agenda ditas antes do pedido de agendamento ("só posso de
    // manhã", "prefiro gastro") entram no fluxo — consumidas uma única vez.
    let seedData: ConversationFlowState["data"] | undefined;
    if (menuOption.id === "consultations") {
      const hintsState = await flowStates.get(hintsKey);
      const hintsData = hintsState?.data && Object.keys(hintsState.data).length ? hintsState.data : undefined;
      // Mescla dicas guardadas (turnos anteriores) com a análise da mensagem
      // atual — a informação mais recente e explícita prevalece.
      const analysisSeed = analysisToConsultationSeed(analysis) as ConversationFlowState["data"];
      seedData = mergeFlowSeed(hintsData, analysisSeed);
      await flowStates.set(hintsKey, null);
    }
    // Nova intenção de agenda no mesmo serviço: o estado anterior já foi
    // encerrado — o menu inicia um fluxo novo, sem estado residual.
    const { response, newState, humanHandoff } = await handleMenuOption(menuOption, context, restartSameFlow ? null : currentFlowState, deps.clinicQuery, attendOps, menuOption.via === "text" ? message : undefined, seedData);
    logger.info("MenuOption", "Menu response generated", { responseLength: response.length, newFlow: newState.activeFlow });

    // Update flow state
    if (humanHandoff) {
      await clearFlowState();
    } else if (newState.activeFlow) {
      await flowStates.set(flowKey, newState);
    } else {
      await flowStates.set(flowKey, null);
    }
    
    // Save menu response to conversation history
    const hintedResponse = withMenuHint(response);
    await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, redactPersonalData(message), hintedResponse, []);
    return { conversationId, message: { role: "assistant" as const, content: hintedResponse }, sources: [], identification: null, userDisplay: message, ...(humanHandoff ? { humanHandoff: true as const } : {}) };
  }
  
  const identity = restoreIdentity(saved.messages, binding);
  const previous = saved.messages.find(m => m.request_id === requestId && m.role === "assistant");
  if (previous) return { conversationId, message: { role: "assistant" as const, content: previous.content }, sources: previous.sources, identification: identity ? publicIdentity(identity) : null, userDisplay: visibleContent(saved.messages.find(m => m.request_id === requestId && m.role === "user")?.content || "") };
  // Perguntas informativas e instruções ("como agendar?", "quero saber o
  // valor") não abrem identificação — seguem para o RAG. O módulo legado só
  // permanece como rede de segurança para intenções de agenda residuais.
  const skipIdentification = !identity && (isInformationalIntent(message) || isSideQuestion(message));
  const identification = skipIdentification ? null : await identificationTurn(identity, message, {
    lookup: deps.lookup, availability: deps.availability,
    audit: event => logger.info("PatientIdentification", { requestId, ...event }),
  }, input.trustedPhone);
  if (identification) {
    const encoded = encodeIdentity(identification.state, binding, identification.display);
    const result = await deps.commitTurn(ownerId, conversationId, requestId, saved.conversation?.version || 0, encoded, identification.answer, []);
    return { ...result, identification: publicIdentity(identification.state), userDisplay: identification.display };
  }
  // Dicas de agenda ditas fora de fluxo ("só posso de manhã", "prefiro gastro")
  // ficam guardadas para quando o paciente pedir o agendamento.
  const freeHints = extractConsultationHints(message);
  if (Object.keys(freeHints).length) {
    await flowStates.set(hintsKey, { activeFlow: "consultations", data: freeHints, step: 1 });
  }
  return knowledgeReply(deps, {
    ownerId, conversationId, requestId,
    expectedVersion: saved.conversation?.version || 0,
    message, savedMessages: saved.messages, identity, binding,
    entityContext: effectiveEntityCtx ?? undefined,
    standalone: institutionalInfo || explicitEntity,
    suppressInstitutional: institutionalSuppressed,
  });
}

// Logo da clínica / "nova conversa": 3h sem mensagem DO PACIENTE.
const FIRST_CONTACT_INACTIVITY_MS = 3 * 60 * 60 * 1000;
// Janela de retorno para reapresentação do menu interativo: 30 minutos
// sem mensagem DO PACIENTE (role "user") — mensagens da IA não contam.
// Separada do firstContact (3h), que controla exclusivamente o logo.
// As duas janelas usam a MESMA referência temporal: a última mensagem
// recebida do paciente.
const RETURN_MENU_INACTIVITY_MS = 30 * 60 * 1000;
function lastPatientMessageAt(messages: Array<{ role?: string; created_at?: string }>): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") return messages[i]?.created_at ?? null;
  }
  return null;
}

export async function attend(input: { ownerId: string; conversationId: string, requestId: string, message: string; trustedPhone?: string; sessionId?: string }, deps = attendanceDependencies) {
  const saved = await deps.getConversation(input.ownerId, input.conversationId, true);
  // Snapshot ANTES do turno: as janelas medem a última mensagem do
  // paciente anterior a esta — o commitTurn do turno atual não pode
  // contaminar o cálculo (em alguns stores o array é vivo).
  const windowMessages = saved.messages.slice();
  const lastPatientAt = lastPatientMessageAt(windowMessages);
  const patientElapsedMs = lastPatientAt ? Date.now() - new Date(lastPatientAt).getTime() : null;
  const elapsedValid = patientElapsedMs !== null && Number.isFinite(patientElapsedMs);
  // "Nova conversa"/logo: sem mensagens, sem mensagem anterior do paciente
  // (ex.: só houve mensagens da IA) ou >=3h desde a última fala do paciente.
  const firstContact = windowMessages.length === 0
    || patientElapsedMs === null
    || (elapsedValid && patientElapsedMs >= FIRST_CONTACT_INACTIVITY_MS);
  const returnedAfterMenu = elapsedValid && patientElapsedMs >= RETURN_MENU_INACTIVITY_MS;
  const result = await attendTurn(input, deps);
  const withFirst = firstContact ? { ...result, firstContact: true as const } : result;
  // Retorno >=30min desde a última mensagem do paciente: reapresenta o
  // menu interativo (sem logo — esse segue só a janela de 3h). Não
  // sobrescreve menu explícito (comando MENU, "Ver opções") nem handoff.
  if (
    returnedAfterMenu
    && !("interactiveMenu" in withFirst && withFirst.interactiveMenu)
    && !("humanHandoff" in withFirst && withFirst.humanHandoff === true)
  ) {
    return { ...withFirst, interactiveMenu: "buttons" as const };
  }
  return withFirst;
}
