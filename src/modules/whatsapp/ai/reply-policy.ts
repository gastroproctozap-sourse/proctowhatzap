export type ReplyConfig = { enabled?: boolean; autoReplyMode?: string; autoReplyAllowedJids?: unknown; autoReplyBlockedJids?: unknown };
export type ReplyRule = { keyword: string; matchType: string; triggerType?: string | null; response?: string | null; isMedia: boolean; mediaUrl?: string | null; mediaType?: string | null };
export function canAutoReply(config: ReplyConfig, fromMe: boolean, senderJid: string) {
  if(!config.enabled)return false;
  const mode=config.autoReplyMode || "ALL";
  if(fromMe)return mode==="OWNER";
  if(mode==="OWNER")return false;
  if(mode==="ALL")return true;
  if(mode==="SPECIFIC")return Array.isArray(config.autoReplyAllowedJids) && config.autoReplyAllowedJids.some(jid=>senderJid.includes(String(jid)));
  if(mode==="BLACKLIST")return !Array.isArray(config.autoReplyBlockedJids) || !config.autoReplyBlockedJids.some(jid=>senderJid.includes(String(jid)));
  return false;
}
export function selectAutoReply(config: ReplyConfig,rules:ReplyRule[],fromMe:boolean,sender:string,chat:string,text:string) {
  if(!text || !canAutoReply(config,fromMe,sender))return null;
  for(const rule of rules){
    let match=false;
    if(rule.matchType==="EXACT")match=text.toLowerCase()===rule.keyword.toLowerCase();
    if(rule.matchType==="CONTAINS")match=text.toLowerCase().includes(rule.keyword.toLowerCase());
    if(rule.matchType==="REGEX"){try{match=new RegExp(rule.keyword,"i").test(text);}catch{continue;}}
    if(!match)continue;
    const group=chat.endsWith("@g.us");
    if(rule.triggerType==="GROUP"&&!group || rule.triggerType==="PRIVATE"&&group)continue;
    return rule;
  }
  return null;
}
