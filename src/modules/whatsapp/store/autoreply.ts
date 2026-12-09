import { prisma } from "@/lib/prisma";
import type { AnyMessageContent, WASocket, WAMessage } from "@whiskeysockets/baileys";
import { normalizeMessageContent } from "@whiskeysockets/baileys";
import { canAutoReply, selectAutoReply, type ReplyConfig } from "../ai/reply-policy";
import type { ReplyRule } from "../ai/reply-policy";
export type AutoReplyDataSource = { rules: (sessionId: string) => Promise<ReplyRule[]> };
export const autoReplyData: AutoReplyDataSource = { rules: (sessionId: string) => prisma.autoReply.findMany({where:{session:{sessionId}}}) };

// Called only by the post-persistence coordinator. No independent listener.
export async function handleAutoReply(
  sock: WASocket,
  sessionId: string,
  msg: WAMessage,
  config: ReplyConfig,
  data: AutoReplyDataSource = autoReplyData
) {
  const chat=msg.key.remoteJid;
  if(!chat)return false;
  const group=chat.endsWith("@g.us");
  const sender=group ? msg.key.participant || msg.participant : msg.key.remoteJidAlt || chat;
  if(!sender)return false;
  const content=normalizeMessageContent(msg.message);
  const text=content?.conversation || content?.extendedTextMessage?.text || "";
  if(!text || !canAutoReply(config,Boolean(msg.key.fromMe),sender))return false;
  const rules=await data.rules(sessionId);
  const rule=selectAutoReply(config,rules,Boolean(msg.key.fromMe),sender,chat,text);
  if(!rule)return false;
  if(rule.isMedia && rule.mediaUrl){
    const caption=rule.response || undefined; const url=rule.mediaUrl;
    let payload:AnyMessageContent;
    switch(rule.mediaType){
      case "image":payload={image:{url},caption};break;
      case "video":payload={video:{url},caption};break;
      case "audio":payload={audio:{url}};break;
      default:payload={document:{url},mimetype:"application/octet-stream",fileName:url.split("/").pop() || "document",caption};
    }
    // Unknown delivery must not trigger an automatic text retry.
    await sock.sendMessage(chat,payload,{quoted:msg});
  }else if(rule.response)await sock.sendMessage(chat,{text:rule.response},{quoted:msg});
  return true;
}
