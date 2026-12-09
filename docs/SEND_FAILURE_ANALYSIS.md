# ANÁLISE: FALHA DE ENVIO AO WHATSAPP

## PROBLEMA REPORTADO
Resposta aparece no dashboard, mas não chega ao WhatsApp do paciente.

## FLUXO DE ENVIO ATUAL

```
coordinateResponse() → send() → deps.send() → sock.sendMessage() → Baileys → WhatsApp
```

### Código de envio (src/modules/whatsapp/ai/runtime.ts:244-258)

```typescript
send:async(payload,outgoingId)=>{
  try{
    const destinationJid = controlledWhatsAppTest ? testContactJid : msg.key.remoteJid;
    if (!destinationJid) return {kind:"unknown"};
    const result=await sock.sendMessage(destinationJid,payload as AnyMessageContent,isolated ? {messageId:outgoingId} : {quoted:msg,messageId:outgoingId});
    if(result?.key.id===outgoingId)acknowledged.set(outgoingId,result);
    return result?.key.id ? {kind:"sent",id:result.key.id} : {kind:"unknown"};
  }
  catch{return {kind:"unknown"};}
}
```

## POSSÍVEIS CAUSAS

### 1. destinationJid é null ou undefined
- `msg.key.remoteJid` pode estar vazio em certos casos
- Em LID (Linked ID) chats, o remoteJid pode precisar de resolução

### 2. Erro silenciado no catch
- O bloco `catch{return {kind:"unknown";}` silencia qualquer erro
- Se houver erro, não é logado para diagnóstico

### 3. Mensagem persistida mas não enviada
- `persistResponse()` é chamado antes de `send()`
- Se `send()` falhar, a mensagem fica como PENDING no banco
- O dashboard mostra a mensagem, mas ela nunca foi enviada via Baileys

### 4. Conexão Baileys instável
- Se o socket Baileys estiver desconectado, `sendMessage()` falha
- O status CONNECTED no banco pode não refletir o estado real do socket

### 5. PN/LID resolution
- Se o chat usa LID (Linked ID), o JID de destino pode estar incorreto
- `msg.key.remoteJid` pode precisar ser resolvido para o PN (Phone Number) JID

## VERIFICAÇÕES SUGERIDAS

### 1. Verificar logs do servidor
Procurar por:
- Erros de Baileys no console
- Mensagens "unknown" de send()
- Timeout de socket

### 2. Verificar status das mensagens no banco
```sql
SELECT keyId, status, fromMe, remoteJid, timestamp
FROM message
WHERE sessionId = 'fh8uql'
ORDER BY timestamp DESC
LIMIT 10;
```

- Se status = PENDING, a mensagem foi persistida mas não enviada
- Se status = SENT, Baileys confirmou envio (mas pode não ter chegado)

### 3. Verificar socket connection
No código `src/modules/whatsapp/instance.ts`, verificar:
- `socket.ev.on('connection.update')` - monitora desconexões
- Status real vs status persistido

### 4. Testar envio manual via dashboard
- Enviar uma mensagem manual do dashboard
- Verificar se chega ao WhatsApp
- Se chegar, o problema é no fluxo automático
- Se não chegar, o problema é no Baileys

## CORREÇÕES SUGERIDAS

### 1. Melhorar log de erros de envio
Modificar o catch para logar o erro:

```typescript
catch(error){
  logger.error("WhatsAppResponse", "Send failed", error);
  return {kind:"unknown"};
}
```

### 2. Validar destinationJid antes de enviar
```typescript
if (!destinationJid) {
  logger.error("WhatsAppResponse", "No destination JID", { remoteJid: msg.key.remoteJid });
  return {kind:"unknown"};
}
```

### 3. Verificar status do socket antes de enviar
```typescript
if (!sock || !sock.user) {
  logger.error("WhatsAppResponse", "Socket not connected");
  return {kind:"unknown"};
}
```

### 4. Atualizar status da mensagem para FAILED quando falhar
```typescript
catch(error){
  logger.error("WhatsAppResponse", "Send failed", error);
  await deps.updateOutgoing(session.id, outgoingId, "FAILED");
  return {kind:"unknown"};
}
```

## PRÓXIMA AÇÃO

Para diagnosticar a causa real:
1. Verificar logs do servidor após uma tentativa de envio
2. Consultar status das mensagens no banco
3. Testar envio manual via dashboard
4. Aplicar correções de log/validação se necessário
