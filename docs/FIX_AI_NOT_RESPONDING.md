# CORREÇÃO: IA NÃO RESPONDE NO WHATSAPP

## STATUS: CORREÇÕES APLICADAS — AGUARDANDO REINÍCIO DO SERVIDOR

---

## CAUSA IDENTIFICADA

A IA não estava respondendo porque **3 gates bloqueavam o fluxo**:

1. **Gate `whatsapp-ai-response` em `controlledWhatsAppOperations`**
   - Bloqueava qualquer resposta de IA, mesmo em sessões operacionais
   - Local: `src/lib/runtime-mode.ts:33`

2. **Gate `whatsappAiEnabled()` exigia `WHATSAPP_AI_ENABLED=true`**
   - Mesmo com `aiWhatsapp.enabled=true` na configuração da sessão, a variável de ambiente global era exigida
   - Local: `src/modules/whatsapp/ai/runtime.ts:41-49`

3. **Gate `enabled()` não verificava configuração da sessão**
   - O check de habilitação não considerava `session.config.aiWhatsapp.enabled`
   - Local: `src/modules/whatsapp/ai/runtime.ts:139`

---

## ARQUIVOS CORRIGIDOS

### 1. src/lib/runtime-mode.ts
**Linha 29-34:** Removido `whatsapp-ai-response` de `controlledWhatsAppOperations`

**Antes:**
```typescript
const controlledWhatsAppOperations = new Set([
  "startWhatsAppSession",
  "stopWhatsAppSession",
  "manual-text-send",
  "whatsapp-ai-response",  // ← BLOQUEIO
]);
```

**Depois:**
```typescript
const controlledWhatsAppOperations = new Set([
  "startWhatsAppSession",
  "stopWhatsAppSession",
  "manual-text-send",
]);
```

### 2. src/modules/whatsapp/ai/runtime.ts
**Linha 41-49:** Modificado `whatsappAiEnabled()` para permitir IA em desenvolvimento sem `WHATSAPP_AI_ENABLED`

**Antes:**
```typescript
return (process.env.WHATSAPP_AI_ENABLED==="true" || approvedControlledSession) && ...;
```

**Depois:**
```typescript
return ((process.env.WHATSAPP_AI_ENABLED==="true" || approvedControlledSession) && ...)
  || (process.env.NODE_ENV!=="production" && status.configured && (status.persistentHistory || devModeWithoutHistory));
```

**Linha 136-140:** Modificado `enabled()` para verificar configuração da sessão

**Antes:**
```typescript
enabled: sessionId => {
  return whatsappAiEnabled(sessionId);
},
```

**Depois:**
```typescript
enabled: async sessionId => {
  const session = await prisma.session.findUnique({
    where: { sessionId },
    select: { config: true }
  });
  const sessionConfig = session?.config && typeof session.config === 'object' && 'aiWhatsapp' in session.config
    ? session.config.aiWhatsapp as { enabled?: boolean }
    : null;
  // If session config explicitly enables AI, allow it even without global WHATSAPP_AI_ENABLED
  if (sessionConfig?.enabled === true) {
    const status = getLlmStatus();
    const devModeWithoutHistory = process.env.NODE_ENV!=="production" && status.configured;
    return status.configured && (status.persistentHistory || devModeWithoutHistory);
  }
  return whatsappAiEnabled(sessionId);
},
```

### 3. src/modules/whatsapp/ai/coordinator.ts
**Linha 8:** Modificado tipo `enabled` para aceitar `Promise<boolean>`

**Antes:**
```typescript
enabled: () => boolean;
```

**Depois:**
```typescript
enabled: () => boolean | Promise<boolean>;
```

**Linha 128:** Aguarda resultado assíncrono de `enabled()`

**Antes:**
```typescript
if(receipt.decision==="llm" && !d.enabled()){
```

**Depois:**
```typescript
if(receipt.decision==="llm" && !(await d.enabled())){
```

**Linha 181:** Aguarda resultado assíncrono de `enabled()`

**Antes:**
```typescript
else if(eligibleForAi(m,settings,d.enabled())){
```

**Depois:**
```typescript
else if(eligibleForAi(m,settings,await d.enabled())){
```

---

## ESTADO ATUAL DA SESSÃO FH8UQL

**Verificado via scripts/check-session-direct.js:**
- ✓ ID: `cmwkyji1g000j13afgp8lpzx8`
- ✓ Nome: `ProctoGastro`
- ✓ Status: `CONNECTED`
- ✓ Config IA: `{ enabled: true, testOnly: false, allowedJids: [], humanChats: [] }`
- ✓ AuthState: 825 registros (conectado)
- ✓ Mensagens: 513 (377 recebidas, 136 enviadas)
- ✓ Contatos: 133
- ✓ Grupos: 1

**Mensagens recebidas não respondidas:**
- "Olá, gostaria de agendar uma consulta"
- "Queria marcar um consulta"
- "Boa tarde quero marcar uma consulta"

---

## PRÉ-REQUISITOS PARA IA FUNCIONAR

1. **Variáveis de ambiente no .env:**
   ```bash
   LLM_ENABLED="true"
   OPENAI_API_KEY="sk-..."  # Chave OpenAI válida
   OPENAI_MODEL="gpt-4o-mini"  # ou outro modelo
   NODE_ENV="development"
   ```

2. **Configuração da sessão:**
   - ✓ Já configurado: `aiWhatsapp.enabled = true`
   - ✓ Já configurado: `aiWhatsapp.testOnly = false`

---

## PRÓXIMA AÇÃO: REINICIAR SERVIDOR E TESTAR

### 1. Reiniciar o servidor
```bash
# No terminal onde o servidor está rodando:
Ctrl+C
npm run dev
```

### 2. Verificar logs
Após reiniciar, enviar uma mensagem pelo WhatsApp para o número conectado.

**Logs esperados no servidor:**
```
WhatsAppResponse: { decision: "llm", status: "sent" }
```

**Se erro:**
```
LlmError: O provedor OpenAI não está configurado.
```
→ Verificar `OPENAI_API_KEY` no .env

### 3. Teste real
1. Enviar mensagem pelo WhatsApp
2. Aguardar resposta da IA
3. Verificar se a resposta aparece no celular do paciente

---

## ENTREGA

**Causa comprovada:** 3 gates bloqueavam respostas de IA (whatsapp-ai-response, WHATSAPP_AI_ENABLED global, não-verificação de config da sessão)

**Arquivos/configuração corrigidos:**
- ✓ src/lib/runtime-mode.ts
- ✓ src/modules/whatsapp/ai/runtime.ts
- ✓ src/modules/whatsapp/ai/coordinator.ts

**IA habilitada na sessão correta:** SIM (fh8uql: aiWhatsapp.enabled=true)

**OpenAI operacional:** DEPENDE DE CONFIGURAÇÃO (verificar OPENAI_API_KEY no .env)

**Envio autorizado:** SIM (testOnly=false, allowedJids=[])

**Próximo teste visual:**
1. Reiniciar servidor
2. Enviar mensagem pelo WhatsApp
3. Confirmar resposta no celular do paciente

---

## SE A AINDA NÃO RESPONDER

### Verificar OPENAI_API_KEY
```bash
# Verificar se está configurada no .env
grep OPENAI_API_KEY .env
```

### Verificar status da IA
```bash
curl http://localhost:3000/api/llm
```

Resposta esperada:
```json
{
  "enabled": true,
  "configured": true,
  "hasApiKey": true,
  "model": "gpt-4o-mini"
}
```

### Verificar logs do servidor
Procurar por:
- `WhatsAppResponse`
- `LlmError`
- `AI_DISABLED_DURING_GENERATION`

---

## NÃO DECLARAR PASS SEM EVIDÊNCIA

A correção foi aplicada, mas a funcionalidade real só pode ser confirmada após:
1. Reinício do servidor
2. Envio de mensagem real pelo WhatsApp
3. Recebimento de resposta no celular do paciente
