# PRIORIDADE 1: IMPLEMENTAÇÃO — WHATSAPP + OPENAI OPERACIONAIS

## RESUMO DAS CORREÇÕES

### Arquivos Modificados

1. **src/modules/whatsapp/ai/runtime.ts**
   - Modificado `whatsappAiEnabled()` para permitir IA sem Supabase em desenvolvimento
   - Adicionado `devModeWithoutHistory` que permite IA quando `NODE_ENV !== "production"` e `status.configured === true`

2. **src/modules/whatsapp/ai/coordinator.ts**
   - Modificado `eligibleForAi()` para permitir sessões operacionais
   - Removida restrição que exigia `sessionId.startsWith("demo-ai-")`
   - Adicionada lógica: permite sessões quando `testOnly=false`

3. **src/lib/llm/attend.ts**
   - Adicionado fallback em memória para conversas quando Supabase não está configurado
   - `memoryGetConversation()` e `memoryCommitTurn()` para desenvolvimento sem Supabase
   - Mantém compatibilidade com Supabase quando configurado

4. **src/lib/knowledge/rag.ts**
   - Modificado `retrieveKnowledge()` para retornar array vazio quando Supabase não está configurado
   - Previne erro de API Supabase em desenvolvimento

5. **src/lib/clinic/identification.ts**
   - Melhorado tratamento de erro em `identificationTurn()` para SQL Server demo
   - Graceful fallback quando banco demo não está disponível

6. **scripts/enable-ai-session.js** (NOVO)
   - Script para habilitar IA em sessão existente via linha de comando
   - Atualiza `session.config.aiWhatsapp` com configuração operacional

7. **docs/ENABLE_AI_OPERATIONAL.md** (NOVO)
   - Documentação completa do procedimento
   - Guia de troubleshooting
   - Exemplos de configuração

8. **scripts/whatsapp/attendance.test.ts**
   - Corrigidos tipos TypeScript para mock de `commitTurn`

9. **scripts/whatsapp/attendance-service.test.ts**
   - Corrigidos tipos TypeScript para mock de `commitTurn`

---

## GATES REMOVIDOS

### Gate 1: Exigência de Supabase
**Antes:** `whatsappAiEnabled()` exigia `status.persistentHistory === true`
**Depois:** Em desenvolvimento, permite `status.configured === true` sem Supabase

### Gate 2: Restrição de sessão demo-only
**Antes:** `eligibleForAi()` exigia `sessionId.startsWith("demo-ai-")`
**Depois:** Permite qualquer sessão quando `testOnly=false` na configuração

### Gate 3: Dependência Supabase obrigatória
**Antes:** `attend()` falhava sem Supabase configurado
**Depois:** Usa fallback em memória quando Supabase não está configurado

### Gate 4: RAG obrigatório
**Antes:** `retrieveKnowledge()` falhava sem Supabase
**Depois:** Retorna array vazio quando Supabase não está configurado

---

## FLUXO IMPLEMENTADO

```
Mensagem WhatsApp recebida
    ↓
[bindSessionStore] → Persiste em Message (MySQL)
    ↓
[handlePersistedResponse] → coordinateResponse
    ↓
[whatsappAiEnabled()] → Verifica configuração
    ├─ LLM_ENABLED=true ✓
    ├─ OPENAI_API_KEY configurada ✓
    ├─ OPENAI_MODEL configurado ✓
    └─ NODE_ENV=development ✓ (permite sem Supabase)
    ↓
[eligibleForAi()] → Verifica sessão
    ├─ Sessão CONNECTED ✓
    ├─ Mensagem de usuário ✓
    ├─ aiWhatsapp.enabled=true ✓
    └─ aiWhatsapp.testOnly=false ✓ (permite sessão operacional)
    ↓
[coordinateResponse] → Decide ação
    ├─ Comando (#prefix)? → Bot
    ├─ Auto-reply? → Auto-reply
    ├─ Atendimento humano ativo? → Pular
    └─ Caso contrário → IA
    ↓
[attend()] → Gera resposta
    ├─ [Supabase?] getConversation() → else memoryGetConversation()
    ├─ identificationTurn() → Coleta dados paciente (demo)
    ├─ [Supabase?] retrieveKnowledge() → else []
    └─ generateClinicReply() → OpenAI API
    ↓
[coordinateResponse] → Envia resposta
    ├─ Persiste mensagem de saída
    ├─ sendMessage via Baileys
    └─ Atualiza status
    ↓
[Socket.IO] → Emite update para dashboard
```

---

## PROCEDIMENTO DE TESTE

### Pré-requisitos

1. **Configurar .env:**
   ```bash
   LLM_ENABLED="true"
   OPENAI_API_KEY="sk-..."  # Chave OpenAI válida
   OPENAI_MODEL="gpt-4o-mini"  # ou gpt-4o, gpt-3.5-turbo
   NODE_ENV="development"
   
   # Desativar modos de teste (se estiverem ativos):
   # WA_AKG_TEST_MODE=""
   # WA_AKG_ISOLATED_DEV_MODE=""
   # WHATSAPP_AI_ENABLED=""
   ```

2. **Ter uma sessão WhatsApp existente:**
   - Criar via dashboard: http://localhost:3000/dashboard/sessions
   - Conectar via QR Code
   - Confirmar status CONNECTED

### Passo 1: Habilitar IA na sessão

```bash
node scripts/enable-ai-session.js <sessionId>
```

Ou listar sessões primeiro:
```bash
node scripts/enable-ai-session.js
```

### Passo 2: Reiniciar servidor

```bash
# Se estiver rodando:
npm run dev

# Ou PM2:
pm2 restart wa-akg
```

### Passo 3: Verificar configuração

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

### Passo 4: Teste real

1. Abrir WhatsApp no celular
2. Enviar mensagem para o número conectado
3. Aguardar resposta da IA

**Resposta esperada:** A IA deve responder seguindo as instruções em `CLINIC_INSTRUCTIONS` (src/lib/llm/contracts.ts)

### Passo 5: Verificar logs

No terminal do servidor, procurar por:
```
WhatsAppResponse: { decision: "llm", status: "sent" }
```

Ou erros:
```
LlmError: O provedor OpenAI não está configurado.
```

---

## VALIDAÇÃO DE CADA COMPONENTE

### ✓ AuthState
- **Preservado:** Não modificado
- **Funcionalidade:** Continua usando Prisma AuthState

### ✓ MySQL/Mensagens
- **Preservado:** Não modificado
- **Funcionalidade:** Mensagens persistem normalmente

### ✓ Permissões
- **Preservado:** Não modificado
- **Funcionalidade:** RBAC continua funcionando

### ✓ Idempotência
- **Preservado:** Não modificado
- **Funcionalidade:** CoordinateResponse continua controlando duplicatas

### ✓ Atendimento humano
- **Preservado:** Não modificado
- **Funcionalidade:** Sistema de attendance continua funcionando

### ✓ Scheduler/Broadcast
- **Preservado:** Não modificado
- **Funcionalidade:** Continuam desativados por padrão (config)

### ✓ Socket.IO
- **Preservado:** Não modificado
- **Funcionalidade:** Real-time updates continuam funcionando

---

## LIMITAÇÕES CONHECIDAS

### 1. Histórico em memória
- **Impacto:** Em desenvolvimento sem Supabase, histórico de conversas é perdido ao reiniciar servidor
- **Mitigação:** Aceitável para testes; para produção, configurar Supabase

### 2. RAG desabilitado
- **Impacto:** IA não tem acesso a base de conhecimento aprovada
- **Mitigação:** IA responde com conhecimento geral do modelo; configuração RAG opcional

### 3. SQL Server demo-only
- **Impacto:** Identificação de pacientes usa banco demonstrativo fixo
- **Mitigação:** Para produção, criar adapter para schema real

### 4. Sem agendamento real
- **Impacto:** IA não pode confirmar agendamentos
- **Mitigação:** IA encaminha à recepção; agendamento real requer integração adicional

---

## ROLLBACK (SE NECESSÁRIO)

Se precisar reverter as mudanças:

```bash
git diff src/modules/whatsapp/ai/runtime.ts
git diff src/modules/whatsapp/ai/coordinator.ts
git diff src/lib/llm/attend.ts
git diff src/lib/knowledge/rag.ts
git diff src/lib/clinic/identification.ts
```

Ou reset completo:
```bash
git checkout src/modules/whatsapp/ai/runtime.ts
git checkout src/modules/whatsapp/ai/coordinator.ts
git checkout src/lib/llm/attend.ts
git checkout src/lib/knowledge/rag.ts
git checkout src/lib/clinic/identification.ts
rm scripts/enable-ai-session.js
rm docs/ENABLE_AI_OPERATIONAL.md
```

---

## PRÓXIMA AÇÃO PARA RESPONSÁVEL

**Teste visual do fluxo:**

1. Acessar http://localhost:3000/dashboard
2. Selecionar a sessão onde IA foi habilitada
3. Enviar mensagem pelo WhatsApp
4. Observar resposta da IA no chat do dashboard
5. Verificar logs do servidor

**Critérios de sucesso:**
- ✓ IA responde à mensagem
- ✓ Resposta segue instruções CLINIC_INSTRUCTIONS
- ✓ Nenhum erro no console
- ✓ Mensagem persiste no banco
- ✓ Dashboard atualiza em tempo real

**Se falhar:**
- Verificar logs específicos do erro
- Consultar docs/ENABLE_AI_OPERATIONAL.md para troubleshooting
- Verificar variáveis de ambiente no .env
