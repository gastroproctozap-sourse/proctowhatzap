# Habilitar IA WhatsApp em Sessão Operacional

## Resumo das Correções Realizadas

### 1. Removida exigência de Supabase em desenvolvimento
**Arquivo:** `src/modules/whatsapp/ai/runtime.ts`
**Função:** `whatsappAiEnabled()`

**Antes:**
```typescript
return (...) && status.configured && status.persistentHistory;
```

**Depois:**
```typescript
const devModeWithoutHistory = process.env.NODE_ENV!=="production" && status.configured;
return (...) && status.configured && (status.persistentHistory || devModeWithoutHistory);
```

**Impacto:** Em desenvolvimento, a IA pode funcionar sem Supabase configurado.

### 2. Permitido IA em sessões operacionais
**Arquivo:** `src/modules/whatsapp/ai/coordinator.ts`
**Função:** `eligibleForAi()`

**Antes:**
```typescript
return enabled && ... && (m.sessionId.startsWith("demo-ai-") || m.isolatedSession === true) && settings.testOnly && settings.allowedJids.includes(m.chat);
```

**Depois:**
```typescript
const sessionAllowed = m.sessionId.startsWith("demo-ai-") || m.isolatedSession === true || !settings.testOnly;
const recipientAllowed = !settings.testOnly || settings.allowedJids.includes(m.chat);
return enabled && ... && sessionAllowed && settings.enabled && recipientAllowed;
```

**Impacto:** Sessões que não começam com "demo-ai-" podem usar IA quando `testOnly=false`.

---

## Procedimento para Habilitar IA

### Pré-requisitos

1. **Configurar variáveis de ambiente no `.env`:**
   ```bash
   LLM_ENABLED="true"
   OPENAI_API_KEY="sk-..."  # Sua chave OpenAI
   OPENAI_MODEL="gpt-4o-mini"  # ou outro modelo
   NODE_ENV="development"
   ```

2. **Verificar que modos de teste estão desativados:**
   ```bash
   # Remover ou deixar vazio:
   # WA_AKG_TEST_MODE=""
   # WA_AKG_ISOLATED_DEV_MODE=""
   # WHATSAPP_AI_ENABLED=""
   ```

### Passo 1: Criar ou identificar uma sessão WhatsApp

1. Acesse o dashboard em http://localhost:3000/dashboard/sessions
2. Crie uma nova sessão ou use uma existente
3. Anote o `sessionId` (ex: `abc123xyz`)

### Passo 2: Habilitar IA na sessão

**Opção A: Usar o script (recomendado)**
```bash
node scripts/enable-ai-session.js abc123xyz
```

**Opção B: Via API PATCH**
```bash
curl -X PATCH http://localhost:3000/api/sessions/abc123xyz/settings \
  -H "Content-Type: application/json" \
  -H "Cookie: next-auth.session-token=..." \
  -d '{
    "config": {
      "aiWhatsapp": {
        "enabled": true,
        "testOnly": false,
        "allowedJids": [],
        "humanChats": []
      }
    }
  }'
```

**Opção C: Via SQL direto**
```sql
UPDATE session
SET config = JSON_SET(
  COALESCE(config, '{}'),
  '$.aiWhatsapp',
  JSON_OBJECT(
    'enabled', true,
    'testOnly', false,
    'allowedJids', JSON_ARRAY(),
    'humanChats', JSON_ARRAY()
  )
)
WHERE sessionId = 'abc123xyz';
```

### Passo 3: Reiniciar o servidor

```bash
# Parar o servidor (Ctrl+C)
# Reiniciar
npm run dev
```

Ou se estiver usando PM2:
```bash
pm2 restart wa-akg
```

### Passo 4: Verificar configuração da sessão

Acesse http://localhost:3000/dashboard/sessions e confirme que a sessão está:
- Status: CONNECTED
- Configuração: deve ter `aiWhatsapp.enabled = true`

---

## Teste do Fluxo Completo

### Teste 1: Verificar status da IA

```bash
curl http://localhost:3000/api/llm
```

Resposta esperada:
```json
{
  "enabled": true,
  "provider": "openai",
  "model": "gpt-4o-mini",
  "hasApiKey": true,
  "configured": true,
  "persistentHistory": false,
  "ragEnabled": false,
  "whatsappEnabled": false
}
```

### Teste 2: Enviar mensagem pelo WhatsApp

1. Abra o WhatsApp no seu celular
2. Envie uma mensagem para o número conectado à sessão
3. Aguarde a resposta da IA

### Teste 3: Verificar logs

O servidor deve logar:
```
WhatsAppResponse: { decision: "llm", status: "sent" }
```

Ou erro se algo falhar:
```
LlmError: O provedor OpenAI não está configurado.
```

---

## Solução de Problemas

### IA não responde

**Verificar:**
1. `LLM_ENABLED=true` no `.env`?
2. `OPENAI_API_KEY` válida?
3. `OPENAI_MODEL` configurado?
4. Sessão está CONNECTED?
5. `aiWhatsapp.enabled=true` no config da sessão?
6. `aiWhatsapp.testOnly=false` no config da sessão?

**Logs úteis:**
- `WhatsAppResponse` logs em `src/modules/whatsapp/ai/runtime.ts`
- `LlmError` em `src/lib/llm/service.ts`

### Erro "CONTROLLED_TEST_MODE"

**Causa:** `WA_AKG_TEST_MODE=true` está setado

**Solução:** Remover ou deixar vazio no `.env`

### Erro "AI_DISABLED_DURING_GENERATION"

**Causa:** IA foi desabilitada durante geração

**Solução:** Verificar se `LLM_ENABLED` permanece true

---

## Configuração de Segurança Recomendada

Para produção, considere:

1. **Restringir destinatários:**
   ```json
   {
     "aiWhatsapp": {
       "enabled": true,
       "testOnly": false,
       "allowedJids": ["5511999999999@s.whatsapp.net"],
       "humanChats": []
     }
   }
   ```

2. **Habilitar Supabase para histórico persistente:**
   - Configurar `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `CLINIC_TENANT_ID`
   - Executar migrations Supabase
   - Isso habilita `persistentHistory` e RAG

3. **Rate limiting:**
   - O coordenador já limita a 4000 caracteres por mensagem
   - Considere rate limiting por contato na camada de aplicação

---

## Próximos Passos

Após confirmar que a IA responde:

1. Testar identificação de pacientes (se SQL Server demo estiver configurado)
2. Configurar Supabase para RAG e histórico
3. Adaptar SQL Server para produção
4. Implementar agendamento real
