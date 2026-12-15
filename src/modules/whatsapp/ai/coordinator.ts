import { ResponseJournal, scopedId, humanPauseActive, type ChatState, type Receipt } from "./journal";
import { logger } from "@/lib/logger";

export type Incoming = { sessionId: string; ownerId: string; chat: string; messageId: string; text: string; fromMe: boolean; persisted: boolean; notify: boolean; connected: boolean; trustedPhone?: string; isolatedSession?: boolean };
export type ChannelSettings = { enabled: boolean; testOnly: boolean; allowedJids: string[]; humanChats: string[] };
export type SendResult = { kind: "sent"; id: string } | { kind: "failed" | "unknown" };
export type Sender = (payload: unknown) => Promise<unknown>;
export type ResponseDependencies = {
  journal: ResponseJournal; enabled: () => boolean | Promise<boolean>; settings: () => Promise<ChannelSettings>;
  command: (send: Sender) => Promise<void>; commandPrefix: string;
  autoReply: (send: Sender) => Promise<boolean>; welcome: () => Promise<string | { text: string; interactive?: unknown } | null>;
  generate: (input: { ownerId: string; conversationId: string; requestId: string; message: string; trustedPhone?: string; sessionId?: string }) => Promise<string | { text: string; humanHandoff?: boolean; media?: { image: Buffer }; interactive?: unknown }>;
  persistResponse: (payload: unknown, outgoingId: string) => Promise<void>;
  send: (payload: unknown, outgoingId: string) => Promise<SendResult>;
  result: (outgoingId: string, outcome: SendResult["kind"]) => Promise<void>;
  audit: (event: { decision: string; status: string }) => void;
  // Atividade nova do paciente: reinicia o ciclo de inatividade (aviso 3h
  // + fechamento 30min). Opcional — implementações de teste podem omitir.
  onPatientActivity?: (input: { sessionId: string; chat: string }) => Promise<void>;
  humanActive?: (excludeKeyId?: string) => Promise<boolean>;
  recordExternalIntervention?: () => Promise<void>;
  // Encerra o estado do fluxo de atendimento da conversa (flowKey +
  // hints) quando um humano assume ou o paciente é encaminhado — sem
  // isso, um fluxo abandonado pode ser retomado indevidamente depois.
  // Opcional: implementações de teste podem omitir.
  endFlow?: (input: { sessionId: string; chat: string }) => Promise<void>;
  notifyHumanReferral?: (sessionId: string, jid: string) => Promise<void>;
};
// Fallback textual mínimo quando o menu interativo é a única mensagem de
// entrada e o envio falha — evita silêncio total no primeiro contato.
const INTERACTIVE_MENU_FALLBACK_TEXT = "Como posso ajudar você hoje? Digite MENU para ver as opções de atendimento.";

export function eligibleForAi(m: Incoming, settings: ChannelSettings, enabled: boolean) {
  // Allow AI for: test sessions (demo-ai-), isolated sessions, OR operational sessions when testOnly=false
  const sessionAllowed = m.sessionId.startsWith("demo-ai-") || m.isolatedSession === true || !settings.testOnly;
  const recipientAllowed = !settings.testOnly || settings.allowedJids.includes(m.chat);
  const chatEndsWithSwhatsapp = m.chat.endsWith("@s.whatsapp.net");
  logger.info("Coordinator", "eligibleForAi check", { 
    enabled, 
    connected: m.connected, 
    fromMe: m.fromMe, 
    chatEndsWithSwhatsapp, 
    textLength: m.text.length, 
    sessionAllowed, 
    settingsEnabled: settings.enabled, 
    recipientAllowed 
  });
  return enabled && m.connected && !m.fromMe && chatEndsWithSwhatsapp && m.text.length>0 && m.text.length<=4000 && sessionAllowed && settings.enabled && recipientAllowed;
}
const markHuman = (chat: ChatState) => { chat.human = true; chat.humanSince = new Date().toISOString(); };
export async function coordinateResponse(m: Incoming, d: ResponseDependencies) {
  // Encerra o fluxo de atendimento da conversa quando um humano assume
  // ou o paciente é encaminhado — falha aqui nunca bloqueia o handoff.
  const endConversationFlow = () => d.endFlow?.({ sessionId: m.sessionId, chat: m.chat }).catch(error =>
    logger.warn("Coordinator", "endFlow failed", { error: error instanceof Error ? error.message : String(error) }));
  logger.info("Coordinator", "coordinateResponse entered", { 
    sessionId: m.sessionId, 
    chat: m.chat, 
    fromMe: m.fromMe, 
    persisted: m.persisted, 
    notify: m.notify, 
    connected: m.connected,
    text: m.text?.substring(0, 50)
  });
  if(!m.persisted || !m.notify || !m.sessionId || !m.ownerId || !m.messageId || !m.chat || !m.connected) {
    logger.warn("Coordinator", "coordinateResponse ineligible", { 
      persisted: m.persisted, 
      notify: m.notify, 
      sessionId: m.sessionId, 
      ownerId: m.ownerId, 
      messageId: m.messageId, 
      chat: m.chat, 
      connected: m.connected 
    });
    return "ineligible";
  }
  const scope=JSON.stringify([m.sessionId,m.chat]);
  const receiptKey=JSON.stringify([m.sessionId,m.chat,m.messageId]);
  const responseScope=JSON.stringify(["response",m.sessionId,m.chat]);
  const isCommand=m.text.startsWith(d.commandPrefix || "#");
  logger.info("Coordinator", "coordinateResponse after checks", { isCommand, commandPrefix: d.commandPrefix });

  if(m.fromMe && d.recordExternalIntervention){
    logger.info("Coordinator", "fromMe with recordExternalIntervention");
    const outcome=await d.journal.locked(scope,async()=>{
      const chat=(await d.journal.read<ChatState>(scope)) || {human:false,botIds:[]};
      if(chat.botIds.includes(m.messageId))return "bot_echo" as const;
      try {
        await d.recordExternalIntervention!();
        return "recorded" as const;
      } catch {
        // A human receipt permits a later persisted replay to retry the intervention.
        markHuman(chat);
        await d.journal.write(scope,chat);
        await d.journal.write(receiptKey,{status:"human",decision:"outgoing_pause"});
        await endConversationFlow();
        return "human" as const;
      }
    });
    if(outcome!=="recorded")return outcome;
  }

  if(m.fromMe && !isCommand){
    logger.info("Coordinator", "fromMe without command, returning human");
    return d.journal.locked(scope,async()=>{
      const chat=(await d.journal.read<ChatState>(scope)) || {human:false,botIds:[]};
      const existing=await d.journal.read<Receipt>(receiptKey);
      if(chat.botIds.includes(m.messageId)) return "bot_echo";
      if(existing){
        if(["generating","ready","sending"].includes(existing.status)){
          markHuman(chat);
          await d.journal.write(scope,chat);
          await d.journal.write(receiptKey,{...existing,status:"review_required"});
          await endConversationFlow();
        }
        return "duplicate";
      }
      // fromMe identifies the WhatsApp account direction, not the authenticated staff member.
      markHuman(chat);
      await d.journal.write(scope,chat);
      await d.journal.write(receiptKey,{status:"human",decision:"outgoing_pause"});
      await endConversationFlow();
      return "human";
    });
  }

  logger.info("Coordinator", "Loading settings");
  const settings=await d.settings();
  logger.info("Coordinator", "Settings loaded", { settings });
  logger.info("Coordinator", "Entering responseScope lock");
  return d.journal.locked(responseScope,async()=>{
    logger.info("Coordinator", "responseScope lock acquired, entering scope lock");
    const claim=await d.journal.locked(scope,async()=>{
      logger.info("Coordinator", "scope lock acquired");
      const chat=(await d.journal.read<ChatState>(scope)) || {human:false,botIds:[]};
      logger.info("Coordinator", "Chat state read", { chat });
      const existing=await d.journal.read<Receipt>(receiptKey);
      logger.info("Coordinator", "Existing receipt", { existing });
      if(existing){
        if(["generating","ready","sending"].includes(existing.status)){
          markHuman(chat);
          await d.journal.write(scope,chat);
          await d.journal.write(receiptKey,{...existing,status:"review_required"});
          await endConversationFlow();
        }
        return {
          kind:"return" as const,
          value:"duplicate",
          repairHumanReferral: existing.status === "human" && existing.decision === "human_request",
        };
      }
      if(m.fromMe && chat.botIds.includes(m.messageId)) return {kind:"return" as const,value:"bot_echo"};
      if(m.fromMe && !isCommand){
        markHuman(chat);
        await d.journal.write(scope,chat);
        await d.journal.write(receiptKey,{status:"human",decision:"outgoing_pause"});
        await endConversationFlow();
        return {kind:"return" as const,value:"human"};
      }
      const humanRequest = !m.fromMe && (
        /\b(quero|preciso|gostaria|falar|chame|chamar|transferir|encaminhar|atendimento|s[oó]\s+com|falo\s+com)\b.{0,45}\b(atendente|atendimento humano|recep[cç][aã]o|recepcionista|humano|pessoa(\s+(humana|de verdade|real))?|algu[eé]m|operador|atendimento pessoal)\b/i.test(m.text) ||
        /^(atendente|recep[cç][aã]o|recepcionista|humano|pessoa|algu[eé]m)[.! ]*$/i.test(m.text.trim())
      );
      logger.info("Coordinator", "humanRequest check", { humanRequest });
      if(humanRequest && !await d.humanActive?.()){
        markHuman(chat);
        await d.journal.write(scope,chat);
        await d.journal.write(receiptKey,{status:"human",decision:"human_request"});
        await d.journal.addHumanReferral(m.sessionId,m.chat,m.messageId);
        await d.notifyHumanReferral?.(m.sessionId,m.chat);
        await endConversationFlow();
        return {kind:"return" as const,value:"human"};
      }
      const chatHumanActive = humanPauseActive(chat);
      if (chat.human && !chatHumanActive) {
        chat.human = false;
        delete chat.humanSince;
        await d.journal.write(scope, chat);
      }
      const humanActive = await d.humanActive?.();
      logger.info("Coordinator", "humanActive check", { humanActive, chatHuman: chatHumanActive, chatInHumanChats: settings.humanChats.includes(m.chat) });
      if(!m.fromMe && (chatHumanActive || settings.humanChats.includes(m.chat) || humanActive)){
        logger.warn("Coordinator", "Blocking due to human/humanActive", { 
          chatHuman: chat.human, 
          inHumanChats: settings.humanChats.includes(m.chat), 
          humanActive 
        });
        // Don't persist chat.human to avoid persistent lock
        // await d.journal.write(scope,chat);
        await d.journal.write(receiptKey,{status:"human",decision:"human"});
        return {kind:"return" as const,value:"human"};
      }
      const receipt:Receipt={status:"generating"};
      await d.journal.write(receiptKey,receipt);
      logger.info("Coordinator", "Receipt written as generating, proceeding to process");
      // Explicitly set chat.human to false before processing
      chat.human = false;
      // Temporarily disable journal write to prevent persistent lock
      // await d.journal.write(scope,chat);
      logger.info("Coordinator", "Set chat.human to false (journal write disabled)");
      return {kind:"process" as const,receipt};
    });
    if(claim.kind==="return") {
      // Mensagem real do paciente bloqueada por atendimento humano também
      // conta como atividade: renova o ciclo de inatividade do chat.
      if (!m.fromMe && claim.value === "human") {
        await d.onPatientActivity?.({ sessionId: m.sessionId, chat: m.chat }).catch(error =>
          logger.warn("Coordinator", "onPatientActivity failed", { error: error instanceof Error ? error.message : String(error) }));
      }
      if (claim.repairHumanReferral) {
        await d.journal.addHumanReferral(m.sessionId,m.chat,m.messageId);
        await d.notifyHumanReferral?.(m.sessionId,m.chat);
      }
      return claim.value;
    }
    // Nova mensagem processada do paciente: cancela aviso/fechamento
    // pendentes e reinicia a janela de 3h. Falha aqui nunca bloqueia o
    // atendimento — o ciclo apenas não é renovado neste turno.
    if (!m.fromMe) {
      await d.onPatientActivity?.({ sessionId: m.sessionId, chat: m.chat }).catch(error =>
        logger.warn("Coordinator", "onPatientActivity failed", { error: error instanceof Error ? error.message : String(error) }));
    }
    let receipt=claim.receipt; let sendIndex=0; let uncertain=false;
    // opts.auxiliary: payloads complementares (menu interativo) — falha de
    // envio é logada como FAILED mas nunca marca o chat como humano nem
    // aborta o turno, pois a resposta principal já foi entregue.
    const send = (async (payload: unknown, opts?: { auxiliary?: boolean }) => {
      if(uncertain) throw new Error("SEND_REVIEW_REQUIRED");
      if(receipt.decision==="llm" && !(await d.enabled())){receipt.status="disabled";throw new Error("AI_DISABLED_DURING_GENERATION");}
      const outgoingId=scopedId(m.sessionId,m.chat,m.messageId,String(sendIndex++)).replace(/-/g,"").toUpperCase();
      receipt={...receipt,status:"ready",outgoingId};await d.journal.write(receiptKey,receipt);
      await d.persistResponse(payload,outgoingId);
      const dispatch=await d.journal.locked(scope,async()=>{
        const chat=(await d.journal.read<ChatState>(scope)) || {human:false,botIds:[]};
        logger.info("Coordinator", "Before send - chat state check", { chat: chat, botIds: chat.botIds });
        // Recheck de takeover: atendimento humano pode ter assumido durante
        // a geração. Sem isso uma resposta já persistida seria enviada mesmo
        // após a transferência para operador.
        const humanNow = await d.humanActive?.(outgoingId);
        if(!m.fromMe && (humanPauseActive(chat) || humanNow)){
          logger.warn("Coordinator", "Blocking at send time", { chatHuman: chat.human, humanActive: humanNow });
          // Não persiste chat.human: takeover pode ser transitório (attendance
          // service) e não pode travar o chat após a liberação.
          receipt.status="human";
          await d.journal.write(receiptKey,receipt);
          return {kind:"blocked" as const};
        }
        chat.botIds=[...chat.botIds.slice(-199),outgoingId];
        await d.journal.write(scope,chat);
        receipt.status="sending";
        await d.journal.write(receiptKey,receipt);
        logger.info("Coordinator", "Proceeding to send", { outgoingId });
        try {
          return {kind:"dispatch" as const,transport:d.send(payload,outgoingId).catch(()=>({kind:"unknown"} as const))};
        } catch {
          return {kind:"dispatch_error" as const};
        }
      });
      if(dispatch.kind==="blocked"){
        await d.result(outgoingId,"failed");
        if(opts?.auxiliary) return;
        throw new Error("HUMAN_TOOK_OVER");
      }
      let outcome:SendResult;
      if(dispatch.kind==="dispatch_error") outcome={kind:"unknown"};
      else outcome=await dispatch.transport;
      if(outcome.kind==="sent" && outcome.id!==outgoingId) outcome={kind:"unknown"};
      await d.journal.locked(scope,async()=>{
        receipt.status=outcome.kind;
        await d.journal.write(receiptKey,receipt);
        if(outcome.kind==="unknown" && !opts?.auxiliary){
          const chat=(await d.journal.read<ChatState>(scope)) || {human:false,botIds:[]};
          markHuman(chat);
          await d.journal.write(scope,chat);
          await endConversationFlow();
        }
      });
      await d.result(outgoingId,outcome.kind);
      if(outcome.kind!=="sent"){
        if(opts?.auxiliary){
          logger.warn("Coordinator","Auxiliary send failed; continuing without it",{outgoingId,outcome:outcome.kind});
          return;
        }
        uncertain=true;
        throw new Error("SEND_REVIEW_REQUIRED");
      }
      return {key:{id:outgoingId,remoteJid:m.chat,fromMe:true}};
    }) as Sender & ((payload: unknown, opts?: { auxiliary?: boolean }) => Promise<unknown>);
    try {
      if(isCommand){
        logger.info("Coordinator", "Processing as command");
        receipt.decision="command";await d.journal.write(receiptKey,receipt);await d.command(send);
      }
      else if(await d.autoReply(send)){
        logger.info("Coordinator", "Auto-reply triggered");
        receipt.decision="auto_reply";
      }
      else {
        logger.info("Coordinator", "Checking welcome message", { fromMe: m.fromMe, chatEndsWithSwhatsapp: m.chat.endsWith("@s.whatsapp.net") });
        const welcome=(!m.fromMe && m.chat.endsWith("@s.whatsapp.net")) ? await d.welcome() : null;
        logger.info("Coordinator", "Welcome result", { welcome: welcome ? "PRESENT" : "NULL" });
        if(welcome){
          logger.info("Coordinator", "Sending welcome message");
          receipt.decision="welcome";
          const welcomeText=typeof welcome==="string"?welcome:welcome.text;
          const welcomeInteractive=typeof welcome==="object"?welcome.interactive:undefined;
          // welcomeText pode ser vazio quando o menu interativo já é a
          // mensagem de entrada — nesse caso só o payload interativo sai.
          if(welcomeText || !welcomeInteractive) await send({text:welcomeText});
          // Menu interativo da primeira conversa: único conteúdo de
          // entrada quando welcomeText é vazio. Se o envio falhar e nada
          // mais foi mandado, cai no fallback textual.
          if(welcomeInteractive){
            const interactiveResult=await send(welcomeInteractive,{auxiliary:true}).catch(error=>{logger.warn("Coordinator","interactive welcome send failed",{error:error instanceof Error?error.message:String(error)}); return undefined;});
            if(!welcomeText && !interactiveResult) await send({text:INTERACTIVE_MENU_FALLBACK_TEXT}).catch(()=>{});
          }
        }
        else {
          const enabled = await d.enabled();
          logger.info("Coordinator", "Checking AI eligibility", { enabled });
          if(eligibleForAi(m,settings,enabled)){
            logger.info("Coordinator", "AI eligible, generating response");
            receipt.decision="llm";await d.journal.write(receiptKey,receipt);
            const generated = await d.generate({ownerId:m.ownerId,conversationId:scopedId("whatsapp-conversation",m.sessionId,m.chat),requestId:scopedId("whatsapp-request",m.sessionId,m.chat,m.messageId),message:m.text,trustedPhone:m.trustedPhone,sessionId:m.sessionId});
            receipt.response=typeof generated==="string"?generated:generated.text;
            const handoffAccepted=typeof generated!=="string" && generated.humanHandoff===true;
            logger.info("Coordinator", "AI response generated", { responseLength: receipt.response?.length, handoffAccepted });
            // Primeira mensagem de conversa nova pode trazer o logo da
            // clínica: a saudação vai como legenda. O runtime garante que a
            // mídia só é anexada nesse caso; em falha de envio a camada de
            // transporte faz fallback para o texto puro.
            const interactive = typeof generated !== "string" ? generated.interactive : undefined;
            const media = typeof generated !== "string" ? generated.media : undefined;
            // Resposta textual pode ser intencionalmente vazia quando o
            // menu interativo já carrega a mensagem (ex.: saudação de
            // primeiro contato) — a mídia (logo) ainda sai com legenda
            // vazia; sem mídia e sem texto, só o payload interativo sai.
            if (receipt.response || media || !interactive) {
              await send(media ? { image: media.image, caption: receipt.response } : { text: receipt.response });
            }
            // Menu interativo (comando MENU / "Ver opções" / primeiro
            // contato): mensagem separada após a resposta textual. Se nada
            // mais foi enviado (resposta vazia intencional) e o interativo
            // falhar, o fallback textual evita silêncio no chat.
            if (interactive){
              const interactiveResult=await send(interactive,{auxiliary:true}).catch(error=>{logger.warn("Coordinator","interactive menu send failed",{error:error instanceof Error?error.message:String(error)}); return undefined;});
              // Sem texto de resposta e sem interativo entregue, o paciente
              // ficaria só com o logo (ou nada) — fallback textual garante
              // que exista sempre uma instrução de como pedir o menu.
              if(!receipt.response && !interactiveResult) await send({text:INTERACTIVE_MENU_FALLBACK_TEXT}).catch(()=>{});
            }
            // "Sim" à oferta de atendente: a confirmação já foi entregue;
            // agora pausa a automação e registra o encaminhamento uma única
            // vez (replays da mesma mensagem saem como duplicate antes daqui).
            if(handoffAccepted){
              // Pausa primeiro: mesmo que a classificação falhe, a automação
              // não pode continuar respondendo após o encaminhamento.
              try{
                await d.journal.locked(scope,async()=>{
                  const chat=(await d.journal.read<ChatState>(scope)) || {human:false,botIds:[]};
                  markHuman(chat);
                  await d.journal.write(scope,chat);
                });
                await endConversationFlow();
              }catch(pauseError){
                d.audit({decision:"human_handoff_pause",status:"failed"});
                logger.error("Coordinator","human pause after accepted offer failed",{error:pauseError instanceof Error?pauseError.message:String(pauseError)});
              }
              // Classificação durável compatível com a fila da recepção:
              // hasHumanReferral/listActiveHumanReferrals exigem
              // status "human" + decision "human_request". response,
              // outgoingId e demias dados de envio são preservados.
              receipt.decision="human_request";
              receipt.status="human";
              await d.journal.write(receiptKey,receipt);
              try{
                await d.journal.addHumanReferral(m.sessionId,m.chat,m.messageId);
                await d.notifyHumanReferral?.(m.sessionId,m.chat);
              }catch(handoffError){
                d.audit({decision:"human_handoff",status:"failed"});
                logger.error("Coordinator","human handoff after accepted offer failed",{error:handoffError instanceof Error?handoffError.message:String(handoffError)});
              }
            }
          }else{
            logger.warn("Coordinator", "Not eligible for AI, manual required");
            receipt.decision="manual_required";
          }
        }
      }
      if(!["sent","failed","unknown","human"].includes(receipt.status)) receipt.status="handled";
      await d.journal.write(receiptKey,receipt);d.audit({decision:receipt.decision || "auto_reply",status:receipt.status});
      logger.info("Coordinator", "CoordinateResponse completed", { decision: receipt.decision, status: receipt.status });
      return receipt.decision || "auto_reply";
    }catch(error){
      logger.error("Coordinator", "coordinateResponse error", { 
        error: error instanceof Error ? error.message : String(error),
        uncertain,
        receiptStatus: receipt.status,
        receiptDecision: receipt.decision
      });
      if(!uncertain && !["sent","sending","unknown","human"].includes(receipt.status))receipt.status="failed_before_send";
      if(receipt.status==="sending"){
        await d.journal.locked(scope,async()=>{
          const chat=(await d.journal.read<ChatState>(scope)) || {human:false,botIds:[]};
          markHuman(chat);
          await d.journal.write(scope,chat);
          await endConversationFlow();
          receipt.status="unknown";
        });
      }
      receipt.errorCode=uncertain?"SEND_REVIEW_REQUIRED":"PROCESSING_FAILED";
      await d.journal.write(receiptKey,receipt);d.audit({decision:receipt.decision || "auto_reply",status:receipt.status});return receipt.status;
    }
  });
}
