import type { WASocket, WAMessage, AnyMessageContent, WAMessageContent } from "@whiskeysockets/baileys";
import { generateWAMessageFromContent } from "@whiskeysockets/baileys";
import { readFile } from "fs/promises";
import path from "path";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { attend } from "@/lib/llm/attend";
import { getLlmStatus } from "@/lib/llm/service";
import { logger } from "@/lib/logger";
import { onMessageSent } from "@/lib/webhook";
import type { Server } from "socket.io";
import { commandData, handleBotCommand, type CommandDataSource } from "../bot/command-handler";
import { autoReplyData, handleAutoReply, type AutoReplyDataSource } from "../store/autoreply";
import { coordinateResponse, type ChannelSettings } from "./coordinator";
import { createResponseJournal, ResponseJournal, humanPauseActive, scopedId, type ChatState, type Receipt } from "./journal";
import { createControlledWhatsAppTestJournal } from "./synthetic-attendance-journal";
import { attendanceService, requireAttendanceHistoryProvider } from "./attendance-runtime-service";
import type { AttendanceService } from "./attendance-service";
import { attendanceBlocksAutomation } from "./attendance-read-gate";
import {
  emitConversationMessageUpdates,
  emitHumanReferralUpdate,
} from "@/lib/attendance-socket";
import type { ReplyConfig } from "./reply-policy";
import { interactiveMenuPayload, interactiveMenuRelayNodes, resolveMenuPresentation } from "@/lib/clinic/interactive-menu";
import { ensureMenuHint } from "@/lib/clinic/conversation-style";
import {
  assertOperationalMode,
  controlledWhatsAppTestContactJid,
  isControlledTestMode,
  isControlledWhatsAppTestAccount,
  isControlledWhatsAppTestSession,
  TF02_SECOND_FRESH_TEST_SESSION_ID,
  isIsolatedDevMode,
  isolatedDevContactJid,
  isIsolatedDevAccount,
  isIsolatedDevDirectKey,
} from "@/lib/runtime-mode";

// Logo oficial da clínica, enviado somente na primeira mensagem de uma
// conversa nova. Cache em memória; falha de leitura retorna null e o
// atendimento segue somente com texto.
let clinicLogoCache: Promise<Buffer | null> | null = null;
function clinicLogo(): Promise<Buffer | null> {
  clinicLogoCache ??= (async () => {
    // PNG quadrado (640x640) tem melhor enquadramento no WhatsApp mobile;
    // o JPG banner permanece como fallback.
    const candidates = [
      path.join(process.cwd(), "imagem", "logo_procto.png"),
      path.join(process.cwd(), "public", "logo_procto.png"),
      path.join(process.cwd(), "imagem", "logo_procto.jpg"),
      path.join(process.cwd(), "public", "logo_procto.jpg"),
    ];
    for (const file of candidates) {
      const data = await readFile(file).catch(() => null);
      if (data) {
        logger.info("WhatsAppResponse", "Clinic logo loaded", { file });
        return data;
      }
    }
    logger.warn("WhatsAppResponse", "Clinic logo not found", { cwd: process.cwd(), candidates });
    return null;
  })();
  return clinicLogoCache;
}

// Texto legível de um payload para persistência no histórico do chat.
// Cobre texto, mídia com legenda e os formatos interativos do menu
// (interactiveMessage nativo, viewOnce legado e listMessage clássico).
function interactivePayloadText(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as {
    text?: unknown;
    caption?: unknown;
    viewOnceMessage?: { message?: { interactiveMessage?: { body?: { text?: unknown } } } };
    interactiveMessage?: { body?: { text?: unknown } };
    listMessage?: { title?: unknown };
  };
  if (typeof p.text === "string") return p.text;
  if (typeof p.caption === "string") return p.caption;
  const body = p.viewOnceMessage?.message?.interactiveMessage?.body?.text
    ?? p.interactiveMessage?.body?.text;
  if (typeof body === "string") return body;
  if (typeof p.listMessage?.title === "string") return p.listMessage.title;
  return null;
}

const settingsSchema=z.object({enabled:z.boolean().default(false),testOnly:z.boolean().default(false),allowedJids:z.array(z.string()).default([]),humanChats:z.array(z.string()).default([])});
function settings(config: unknown):ChannelSettings {
  const value=config && typeof config==="object" && "aiWhatsapp" in config ? config.aiWhatsapp : {};
  const result=settingsSchema.safeParse(value);
  return result.success?result.data:{enabled:false,testOnly:false,allowedJids:[],humanChats:[]};
}
export function whatsappAiEnabled(sessionId?: string) {
  const status=getLlmStatus();
  const approvedControlledSession = sessionId === TF02_SECOND_FRESH_TEST_SESSION_ID
    && isControlledWhatsAppTestSession(sessionId);
  // In development, allow AI without persistentHistory (Supabase) for testing
  const devModeWithoutHistory = process.env.NODE_ENV!=="production" && status.configured;
  // Allow AI when session config has aiWhatsapp.enabled=true, regardless of WHATSAPP_AI_ENABLED env var
  return ((process.env.WHATSAPP_AI_ENABLED==="true" || approvedControlledSession) && process.env.NODE_ENV!=="production" && (process.env.INTERNAL_AI_ENABLED===undefined || process.env.INTERNAL_AI_ENABLED==="true") && status.configured && (status.persistentHistory || devModeWithoutHistory))
    || (process.env.NODE_ENV!=="production" && status.configured && (status.persistentHistory || devModeWithoutHistory));
}

type RuntimeBotConfig = ReplyConfig & {
  prefix?: string | null;
  welcomeMessage?: string | null;
};
type RuntimeSession = {
  id: string;
  userId: string;
  status: string;
  config: unknown;
  botConfig: RuntimeBotConfig | null;
};
type RuntimeMessage = {
  id: string;
  remoteJid: string;
  content: string | null;
  fromMe: boolean;
  senderJid: string | null;
  timestamp: Date;
  [key: string]: unknown;
};

export type PersistedResponseAdapters = {
  loadSession(sessionId: string): Promise<RuntimeSession | null>;
  findMessage(sessionDbId: string, keyId: string): Promise<RuntimeMessage | null>;
  createBotConfig(sessionDbId: string): Promise<RuntimeBotConfig>;
  loadCurrentSession(sessionId: string): Promise<{ status: string; config: unknown } | null>;
  countMessages(sessionDbId: string, jid: string): Promise<number>;
  upsertOutgoing(sessionDbId: string, jid: string, outgoingId: string, text: string): Promise<void>;
  updateOutgoing(sessionDbId: string, outgoingId: string, status: "SENT" | "FAILED" | "PENDING"): Promise<RuntimeMessage>;
  hasOperatorMessage(sessionDbId: string, jid: string, timestamp: Date, excludedIds: string[]): Promise<boolean>;
  journal(sessionId: string): ResponseJournal | Promise<ResponseJournal>;
  enabled(sessionId?: string): boolean | Promise<boolean>;
  attend: typeof attend;
  attendance: Pick<AttendanceService, "getAttendance" | "getAssignedHandler" | "recordExternalIntervention">;
  requireHistoryProvider(): void;
  commandData: CommandDataSource;
  autoReplyData: AutoReplyDataSource;
  onMessageSent: typeof onMessageSent;
  emitMessageUpdates: typeof emitConversationMessageUpdates;
  now(): string;
};

const persistedResponseAdapters: PersistedResponseAdapters = {
  loadSession: async sessionId => {
    const session = await prisma.session.findUnique({
      where: { sessionId },
      include: { botConfig: true }
    });
    return session ? {
      id: session.id,
      userId: session.userId,
      status: session.status,
      config: session.config,
      botConfig: session.botConfig
    } : null;
  },
  findMessage: (sessionDbId, keyId) => prisma.message.findUnique({
    where: { sessionId_keyId: { sessionId: sessionDbId, keyId } }
  }),
  createBotConfig: sessionDbId => prisma.botConfig.create({
    data: { sessionId: sessionDbId, enabled: true, botMode: "OWNER", autoReplyMode: "ALL" }
  }),
  loadCurrentSession: sessionId => prisma.session.findUnique({
    where: { sessionId },
    select: { status: true, config: true }
  }),
  countMessages: (sessionDbId, jid) => prisma.message.count({
    where: { sessionId: sessionDbId, remoteJid: jid }
  }),
  upsertOutgoing: async (sessionDbId, jid, outgoingId, text) => {
    await prisma.message.upsert({
      where: { sessionId_keyId: { sessionId: sessionDbId, keyId: outgoingId } },
      create: { sessionId: sessionDbId, remoteJid: jid, fromMe: true, keyId: outgoingId, type: "TEXT", content: text, status: "PENDING" },
      update: {}
    });
  },
  updateOutgoing: (sessionDbId, outgoingId, status) => prisma.message.update({
    where: { sessionId_keyId: { sessionId: sessionDbId, keyId: outgoingId } },
    data: { status }
  }),
  hasOperatorMessage: async (sessionDbId, jid, timestamp, excludedIds) => {
    const result = await prisma.message.findFirst({
      where: { sessionId: sessionDbId, remoteJid: jid, fromMe: true, timestamp: { gte: timestamp }, keyId: { notIn: excludedIds } },
      select: { id: true }
    });
    return !!result;
  },
  journal: sessionId => isControlledWhatsAppTestSession(sessionId)
    ? createControlledWhatsAppTestJournal()
    : createResponseJournal(),
  enabled: async sessionId => {
    // Check session config for aiWhatsapp.enabled
    const session = await prisma.session.findUnique({
      where: { sessionId },
      select: { config: true }
    });
    const sessionConfig = session?.config && typeof session.config === 'object' && 'aiWhatsapp' in session.config
      ? session.config.aiWhatsapp as { enabled?: boolean }
      : null;
    // If session config explicitly enables AI, allow it even without global WHATSAPP_AI_ENABLED
    if (sessionConfig?.enabled === true) {
      // Still require LLM to be configured (OpenAI API key and model)
      const status = getLlmStatus();
      const devModeWithoutHistory = process.env.NODE_ENV!=="production" && status.configured;
      return status.configured && (status.persistentHistory || devModeWithoutHistory);
    }
    // Otherwise use global check
    return whatsappAiEnabled(sessionId);
  },
  attend: input => attend(input),
  attendance: attendanceService,
  requireHistoryProvider: requireAttendanceHistoryProvider,
  commandData,
  autoReplyData,
  onMessageSent,
  emitMessageUpdates: emitConversationMessageUpdates,
  now: () => new Date().toISOString()
};

export async function handlePersistedResponse(
  sock: WASocket,
  sessionId: string,
  msg: WAMessage,
  isNew: boolean,
  io: Server | null = null,
  overrides: Partial<PersistedResponseAdapters> = {},
  isolatedConnected: () => boolean = () => false,
) {
  logger.info("WhatsAppResponse", "handlePersistedResponse called", { sessionId, messageId: msg.key.id, remoteJid: msg.key.remoteJid, isNew });
  try {
    assertOperationalMode("whatsapp-ai-response", sessionId);
  } catch (error) {
    logger.error("WhatsAppResponse", "assertOperationalMode failed", { sessionId, operation: "whatsapp-ai-response", error: error instanceof Error ? error.message : String(error) });
    return;
  }
  const controlledWhatsAppTest = isControlledWhatsAppTestSession(sessionId);
  const isolated = isIsolatedDevMode();
  const isolatedValid = () => isIsolatedDevMode() && isolatedConnected()
    && isIsolatedDevAccount(sock.user?.id) && isIsolatedDevDirectKey(msg.key)
    && !msg.participant;
  const deps = { ...persistedResponseAdapters, ...overrides };
  if(!msg.key.id || !msg.key.remoteJid){
    logger.warn("WhatsAppResponse", "Missing key.id or remoteJid", { keyId: msg.key.id, remoteJid: msg.key.remoteJid });
    return;
  }
  if (isolated && !isolatedValid()) {
    logger.warn("WhatsAppResponse", "Isolated mode - not valid");
    return;
  }
  const testContactJid = controlledWhatsAppTestContactJid(sessionId);
  if (
    isControlledTestMode()
    && (!controlledWhatsAppTest || !testContactJid || !isControlledWhatsAppTestAccount(sessionId, sock.user?.id))
  ) {
    logger.warn("WhatsAppResponse", "Controlled test mode - not valid session or account", { isControlledTestMode: true, controlledWhatsAppTest, testContactJid });
    return;
  }
  const session=await deps.loadSession(sessionId);
  if(!session || session.status!=="CONNECTED"){
    logger.warn("WhatsAppResponse", "Session not found or not connected", { session: !!session, status: session?.status });
    return;
  }
  const stored=await deps.findMessage(session.id,msg.key.id);
  if(!stored){
    logger.warn("WhatsAppResponse", "Message not found in database", { sessionId: session.id, keyId: msg.key.id });
    return;
  }
  if (isolated && (!isolatedValid() || stored.remoteJid !== isolatedDevContactJid()
    || (!stored.fromMe && stored.senderJid !== isolatedDevContactJid()))) {
    logger.warn("WhatsAppResponse", "Isolated mode - JID mismatch");
    return;
  }
  const journal=await deps.journal(sessionId);
  const scope=JSON.stringify([sessionId,stored.remoteJid]);
  if(!isNew && !await journal.read<Receipt>(JSON.stringify([sessionId,stored.remoteJid,msg.key.id]))){
    logger.warn("WhatsAppResponse", "Message already processed (idempotency)", { isNew, keyId: msg.key.id });
    return;
  }
  const config=session.botConfig || await deps.createBotConfig(session.id);
  if (isolated && !isolatedValid()) return;
  logger.info("WhatsAppResponse", "Proceeding to coordinateResponse", { sessionId, messageId: msg.key.id, content: stored.content?.substring(0, 50) });
  const acknowledged=new Map<string,WAMessage>();
  const outcome=await coordinateResponse({sessionId,ownerId:session.userId,chat:stored.remoteJid,messageId:msg.key.id,text:stored.content || "",fromMe:stored.fromMe,persisted:true,notify:true,connected:true,trustedPhone:stored.senderJid?.match(/^(\d+)@s\.whatsapp\.net$/)?.[1],isolatedSession:isolated}, {
    journal,enabled:async()=> await deps.enabled(sessionId),settings:async()=>{
      const current=await deps.loadCurrentSession(sessionId);
      if (isolated) {
        const configured = settings(current?.config);
        const contact = isolatedDevContactJid();
        return current?.status === "CONNECTED" && isolatedValid() && contact
          && configured.enabled && configured.testOnly
          && configured.allowedJids.length === 1 && configured.allowedJids[0] === contact
          ? { ...configured, allowedJids: [contact] }
          : { enabled: false, testOnly: true, allowedJids: [], humanChats: [] };
      }
      if (controlledWhatsAppTest) {
        return current?.status === "CONNECTED" && testContactJid
          ? { enabled: true, testOnly: true, allowedJids: [testContactJid], humanChats: [] }
          : { enabled: false, testOnly: true, allowedJids: [], humanChats: [] };
      }
      return current?.status==="CONNECTED"?settings(current.config):{enabled:false,testOnly:false,allowedJids:[],humanChats:[stored.remoteJid]};
    },commandPrefix:controlledWhatsAppTest ? "\u0000" : config.prefix || "#",
    command:async send=>{
      if (controlledWhatsAppTest || isolated) return;
      const proxy=new Proxy(sock,{get(target,property){if(property==="sendMessage")return async(jid:string,payload:unknown)=>{if(jid!==msg.key.remoteJid && jid!==stored.remoteJid)throw new Error("CROSS_CHAT_SEND_REJECTED");return send(payload);};const value=Reflect.get(target,property);return typeof value==="function"?value.bind(target):value;}});
      await handleBotCommand(proxy,sessionId,msg,deps.commandData);
    },
    autoReply:async send=>{
      if (controlledWhatsAppTest || isolated) return false;
      const proxy=new Proxy(sock,{get(target,property){if(property==="sendMessage")return async(jid:string,payload:unknown)=>{if(jid!==msg.key.remoteJid && jid!==stored.remoteJid)throw new Error("CROSS_CHAT_SEND_REJECTED");return send(payload);};const value=Reflect.get(target,property);return typeof value==="function"?value.bind(target):value;}});
      return handleAutoReply(proxy,sessionId,msg,config,deps.autoReplyData);
    },
    welcome:async()=>{
      if (controlledWhatsAppTest || isolated) return null;
      if (await deps.countMessages(session.id,stored.remoteJid)!==1) return null;
      // Primeira conversa: o menu interativo É a mensagem de entrada —
      // nenhuma saudação textual (welcomeMessage legado ou GREETING_REPLY)
      // acompanha o card. welcomeMessage permanece configurável, mas não
      // é mais enviado.
      return { text: "", interactive: interactiveMenuPayload("buttons") };
    },
    generate:async input=>{
      if (isolated && !isolatedValid()) throw new Error("ISOLATED_DEV_CONTENT_BLOCKED");
      const outcome=await deps.attend(input);
      const handoff = "humanHandoff" in outcome && outcome.humanHandoff===true;
      const text = outcome.message.content;
      // firstContact usa o mesmo critério do logo (conversa nova ou
      // inatividade >3h): garante o menu interativo na primeira conversa
      // mesmo quando a sessão não tem welcomeMessage configurada.
      const firstContact = !controlledWhatsAppTest && !isolated && "firstContact" in outcome && outcome.firstContact;
      // Menu interativo só sai em modo operacional — os modos controlado/
      // isolado exigem conteúdo 100% textual por desenho.
      // Decisão de apresentação pura: textos legados (saudação, menu
      // numerado, "ver opções") são suprimidos quando há payload
      // interativo — o card já é a mensagem visível. O logo segue
      // exclusivamente a janela de 3h (firstContact), independente do menu.
      const presentation = resolveMenuPresentation({
        text,
        interactiveMenu: "interactiveMenu" in outcome ? (outcome.interactiveMenu as "buttons" | "list" | undefined) ?? null : null,
        firstContact: firstContact === true,
        handoff,
      });
      const interactive = presentation.interactiveKind ? interactiveMenuPayload(presentation.interactiveKind) : undefined;
      // Rodapé padrão ("menu"/"sair") em toda resposta do bot — ponto
      // único de envio, cobre todos os fluxos sem duplicar. Despedidas,
      // confirmação de saída e mensagens pós-encerramento não recebem
      // o rodapé (noMenuHint vem do attend).
      const suppressHint = "noMenuHint" in outcome && outcome.noMenuHint === true;
      const replyText = suppressHint ? presentation.replyText : ensureMenuHint(presentation.replyText);
      if (presentation.sendLogo) {
        const image = await clinicLogo();
        if (image) return handoff ? { text: replyText, humanHandoff: true, media: { image }, ...(interactive ? { interactive } : {}) } : { text: replyText, media: { image }, ...(interactive ? { interactive } : {}) };
      }
      if (handoff) return interactive ? { text: replyText, humanHandoff: true, interactive } : { text: replyText, humanHandoff: true };
      return interactive ? { text: replyText, interactive } : replyText;
    },
    persistResponse:async(payload,outgoingId)=>{
      if (controlledWhatsAppTest && (!payload || typeof payload !== "object" || !("text" in payload) || typeof payload.text !== "string")) {
        throw new Error("TF02_TEST_TEXT_ONLY");
      }
      const text=interactivePayloadText(payload) ?? "[Resposta operacional ou mídia]";
      await deps.upsertOutgoing(session.id,stored.remoteJid,outgoingId,text);
    },
    send:async(payload,outgoingId)=>{
      // No network operation in tests: this adapter is injected with a fake socket.
      try{
        if (controlledWhatsAppTest && (!payload || typeof payload !== "object" || !("text" in payload) || typeof payload.text !== "string" || !testContactJid)) {
          throw new Error("TF02_TEST_TEXT_ONLY");
        }
        if (isolated && !isolatedValid()) throw new Error("ISOLATED_DEV_CONTENT_BLOCKED");
        const destinationJid = controlledWhatsAppTest ? testContactJid : msg.key.remoteJid;
        if (!destinationJid) {
          logger.error("WhatsAppResponse", "No destination JID for send", { remoteJid: msg.key.remoteJid, chat: stored.remoteJid });
          return {kind:"unknown"};
        }
        const sendOptions = isolated ? {messageId:outgoingId} : {quoted:msg,messageId:outgoingId};
        let result;
        try {
          // sendMessage não converte buttonsMessage/listMessage (caem no
          // caminho de mídia → "Invalid media type"). Conteúdo interativo
          // vai direto pelo proto: generateWAMessageFromContent + relayMessage.
          if (payload && typeof payload === "object"
            && ("viewOnceMessage" in payload || "interactiveMessage" in payload || "listMessage" in payload)) {
            const fullMsg = generateWAMessageFromContent(destinationJid, payload as WAMessageContent, {
              userJid: sock.user?.id ?? "",
              messageId: outgoingId,
              timestamp: new Date(),
              ...(isolated ? {} : { quoted: msg }),
            });
            if (!fullMsg.message) throw new Error("INTERACTIVE_MESSAGE_EMPTY");
            // WhatsApp exige o nó biz wrapper (interactive/native_flow
            // para botões; biz hospedado product_list para listas) ou
            // degrada/descarta a mensagem — o relay retornar "sent" não
            // garante exibição.
            await sock.relayMessage(destinationJid, fullMsg.message, {
              messageId: outgoingId,
              additionalNodes: interactiveMenuRelayNodes(payload as WAMessageContent),
            });
            if (fullMsg.key.id === outgoingId) acknowledged.set(outgoingId, fullMsg);
            logger.info("WhatsAppResponse", "Interactive message sent via Baileys relay", { outgoingId, destinationJid });
            return fullMsg.key.id ? {kind:"sent",id:fullMsg.key.id} : {kind:"unknown"};
          }
          result=await sock.sendMessage(destinationJid,payload as AnyMessageContent,sendOptions);
        } catch (mediaError) {
          // Falha no envio de imagem não pode derrubar o atendimento: a
          // legenda (texto da resposta) é reenviada como mensagem de texto.
          const isMedia = payload && typeof payload==="object" && ("image" in payload || "video" in payload || "document" in payload);
          const caption = payload && typeof payload==="object" && "caption" in payload && typeof payload.caption==="string" ? payload.caption : null;
          if (!isMedia) throw mediaError;
          logger.warn("WhatsAppResponse","Media send failed; falling back to text",{ outgoingId, error: mediaError instanceof Error ? mediaError.message : String(mediaError) });
          result=await sock.sendMessage(destinationJid,{ text: caption ?? "[Mídia]" } as AnyMessageContent,sendOptions);
        }
        if(result?.key.id===outgoingId)acknowledged.set(outgoingId,result);
        logger.info("WhatsAppResponse", "Message sent via Baileys", { outgoingId, destinationJid, resultId: result?.key.id });
        return result?.key.id ? {kind:"sent",id:result.key.id} : {kind:"unknown"};
      }
      catch(error){
        logger.error("WhatsAppResponse", "Send failed via Baileys", { outgoingId, error: error instanceof Error ? error.message : String(error) });
        return {kind:"unknown"};
      }
    },
    // Mensagem nova do paciente renova o ciclo de inatividade: cancela
    // aviso/fechamento pendentes e programa novo aviso para +3h.
    onPatientActivity: async ({chat})=>{
      if (controlledWhatsAppTest || isolated) return;
      try {
        const { resetInactivityCycle, defaultInactivityDeps } = await import("@/lib/clinic/inactivity-service");
        await resetInactivityCycle(defaultInactivityDeps(), { sessionDbId: session.id, jid: chat });
      } catch (error) {
        logger.warn("Inactivity", "reset cycle failed", { error: error instanceof Error ? error.message : String(error) });
      }
    },
    result:async(outgoingId,status)=>{
      const updated=await deps.updateOutgoing(session.id,outgoingId,status==="sent"?"SENT":status==="failed"?"FAILED":"PENDING");
      await deps.emitMessageUpdates(io ?? undefined, sessionId, [{...updated,timestamp:updated.timestamp.toISOString()}], async jid => {
        const assignment = await deps.attendance.getAssignedHandler(sessionId, jid);
        if (!assignment.ok) {
          logger.error("WhatsAppResponse", "Unable to resolve assigned handler for live message update:", assignment.error);
          return null;
        }
        return assignment.value;
      });
      const sent=acknowledged.get(outgoingId);
      if(!controlledWhatsAppTest && status==="sent" && sent)deps.onMessageSent(sessionId,sent).catch(()=>logger.error("WhatsAppResponse","OUTBOUND_WEBHOOK_FAILED"));
    },
    humanActive:async(excludeKeyId?: string)=>{
      logger.info("WhatsAppResponse", "humanActive check", { sessionId, remoteJid: stored.remoteJid });
      const attendanceBlocked = await attendanceBlocksAutomation(deps.attendance,{userId:session.userId,authMethod:"session"},sessionId,stored.remoteJid);
      logger.info("WhatsAppResponse", "attendanceBlocksAutomation result", { attendanceBlocked });
      if(attendanceBlocked){
        logger.warn("WhatsAppResponse", "humanActive returning true due to attendanceBlocksAutomation");
        return true;
      }
      const current=await deps.loadCurrentSession(sessionId);
      const sessionNotConnected = current?.status!=="CONNECTED";
      const inHumanChats = settings(current?.config).humanChats.includes(stored.remoteJid);
      logger.info("WhatsAppResponse", "session status check", { sessionStatus: current?.status, sessionNotConnected, inHumanChats });
      if(sessionNotConnected || inHumanChats){
        logger.warn("WhatsAppResponse", "humanActive returning true due to session/humanChats");
        return true;
      }
      const chat=await journal.read<ChatState>(scope);
      logger.info("WhatsAppResponse", "chat state from journal", { chat });
      if(humanPauseActive(chat)){
        logger.warn("WhatsAppResponse", "humanActive returning true due to chat.human");
        return true;
      }
      const hasOperator = deps.hasOperatorMessage(session.id,stored.remoteJid,stored.timestamp,[...(chat?.botIds || []), ...(excludeKeyId ? [excludeKeyId] : [])]);
      logger.info("WhatsAppResponse", "hasOperatorMessage result", { hasOperator: !!hasOperator, hasOperatorRaw: hasOperator });
      return hasOperator;
    },
    recordExternalIntervention:async()=>{
      deps.requireHistoryProvider();
      const result=await deps.attendance.recordExternalIntervention({
        sessionExternalId:sessionId,remoteJid:stored.remoteJid,source:"WHATSAPP_FROM_ME",
        sourceId:msg.key.id!,occurredAt:deps.now(),
      });
      if(!result.ok)throw new Error("ATTENDANCE_INTERVENTION_UNAVAILABLE");
    },
    endFlow:async({sessionId:flowSessionId,chat})=>{
      // Encerra o fluxo de atendimento da conversa (flowKey + hints)
      // quando um humano assume ou o paciente é encaminhado — impede
      // que um fluxo abandonado seja retomado indevidamente depois.
      try{
        const { getFlowStateStore } = await import("@/lib/clinic/flow-state-store");
        const { clinicId, storeConfigured } = await import("@/lib/supabase/store");
        const flowStates = getFlowStateStore();
        const conversationId = scopedId("whatsapp-conversation", flowSessionId, chat);
        const flowKey = `${storeConfigured() ? clinicId() : "dev-fallback"}:${session.userId}:${conversationId}`;
        await flowStates.set(flowKey, null);
        await flowStates.set(`${flowKey}:hints`, null);
      }catch(error){
        logger.warn("WhatsAppResponse","endFlow failed",{ error: error instanceof Error ? error.message : String(error) });
      }
    },
    notifyHumanReferral:async targetSessionId=>{
      if(!io)return;
      try{
        const targetSession=await prisma.session.findUnique({
          where:{sessionId:targetSessionId},
          select:{id:true,userId:true},
        });
        if(!targetSession)return;
        const handlers=await prisma.sessionAccess.findMany({
          where:{sessionId:targetSession.id,canHandle:true},
          select:{userId:true},
        });
        // O owner da sessão pode não ter SessionAccess e mesmo assim precisa
        // receber o alerta em tempo real; emitHumanReferralUpdate deduplica.
        const recipients=[...handlers.map(handler=>handler.userId),targetSession.userId];
        emitHumanReferralUpdate(io,targetSessionId,recipients);
      }catch(error){
        logger.error("WhatsAppResponse","Failed to notify eligible handlers of a human referral:",error);
      }
    },
    audit:event=>logger.info("WhatsAppResponse",event),
  });
  return outcome;
}
