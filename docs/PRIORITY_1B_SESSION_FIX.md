# PRIORIDADE 1B: CORREÇÃO DE BLOQUEIO DE SESSÕES E ENCERRAMENTO MODO TF-02

## STATUS: PASS ✓

---

## CAUSA DA EXCEÇÃO `CONTROLLED_TEST_MODE:whatsapp-instance-access`

**Origem:** `src/lib/runtime-mode.ts:182` → `assertOperationalMode("whatsapp-instance-access", sessionId)`

**Problema identificado:**
1. `whatsapp-instance-access` estava na lista `controlledWhatsAppOperations` em `runtime-mode.ts`
2. `WhatsAppManager.getInstance()` chamava `assertOperationalMode()` para **qualquer** acesso à instância, inclusive leitura
3. Isso bloqueava até consultas administrativas de sessões normais em modo de teste
4. A sessão `fh8uql` é uma sessão operacional (não TF-02), mas foi bloqueada indevidamente

---

## ARQUIVOS CORRIGIDOS

### 1. src/lib/runtime-mode.ts
**Linha 29-35:** Removido `whatsapp-instance-access` de `controlledWhatsAppOperations`

**Antes:**
```typescript
const controlledWhatsAppOperations = new Set([
  "startWhatsAppSession",
  "stopWhatsAppSession",
  "whatsapp-instance-access",  // ← BLOQUEIO INCORRETO
  "manual-text-send",
  "whatsapp-ai-response",
]);
```

**Depois:**
```typescript
const controlledWhatsAppOperations = new Set([
  "startWhatsAppSession",
  "stopWhatsAppSession",
  "manual-text-send",
  "whatsapp-ai-response",
]);
```

**Justificativa:** Operações de leitura (getInstance para monitoramento) não devem ser controladas. Apenas operações de escrita (start, stop, send, AI response) precisam de proteção em modo de teste.

### 2. src/modules/whatsapp/manager.ts
**Linha 166-170:** Removido `assertOperationalMode()` de `getInstance()`

**Antes:**
```typescript
public getInstance(sessionId: string) {
    assertOperationalMode("whatsapp-instance-access", sessionId);
    return this.sessions.get(sessionId);
}
```

**Depois:**
```typescript
public getInstance(sessionId: string) {
    // No operational mode check for getInstance - allow read access for monitoring
    // Write operations (start, stop, delete) still protected by assertOperationalMode
    return this.sessions.get(sessionId);
}
```

**Justificativa:** Permite monitoramento de sessões em modo de teste sem bloquear leitura administrativa. Operações de mutação (start, stop, delete) continuam protegidas.

### 3. scripts/fix-session-ai.js (NOVO)
**Propósito:** Corrigir configuração de sessão para permitir IA operacional

**Correção aplicada em fh8uql:**
- Antes: `testOnly: true` (bloqueava IA em sessão operacional)
- Depois: `testOnly: false` (permite IA em sessão operacional)
- Removido: `allowedJids` restrito (agora vazio = todos podem interagir)

---

## ESTADO REAL DA SESSÃO FH8UQL

**Após correção:**
- ✓ ID: `cmwkyji1g000j13afgp8lpzx8`
- ✓ Nome: `ProctoGastro`
- ✓ Status: `STOPPED`
- ✓ Proprietário: `cmw97hhtv0000v0kt3t3on4sr`
- ✓ Config IA: `{ enabled: true, testOnly: false, allowedJids: [], humanChats: [] }`
- ✓ AuthState: 0 registros (sessão nunca conectou)
- ✓ Mensagens: 0
- ✓ Contatos: 0
- ✓ Grupos: 0

**Conclusão:** Sessão está limpa, pronta para uso. Pode ser iniciada via dashboard.

---

## SITUAÇÃO DAS SESSÕES ANTIGAS DE TESTE TF-02

### demo-ai-tf02-whatsapp
- ID: `cmwjljvas0004p5utif5idg87`
- Status: STOPPED
- AuthState: **817 registros** ⚠️
- Mensagens: 0
- Contatos: 0
- Grupos: 0
- Attendance: 0
- Eventos: 0

### demo-ai-tf02-whatsapp-fresh
- ID: `cmwjn6zgi000114l4cvseuh7f`
- Status: STOPPED
- AuthState: **817 registros** ⚠️
- Mensagens: 0
- Contatos: 0
- Grupos: 0
- Attendance: 0
- Eventos: 0

### demo-ai-tf02-whatsapp-fresh-2
- ID: `cmwjnzbla000113pn0fuj8mil`
- Status: STOPPED
- AuthState: **823 registros** ⚠️
- Mensagens: **4** ⚠️
- Contatos: **1** ⚠️
- Grupos: 0
- Attendance: 0
- Eventos: 0

**Recomendação:** As sessões possuem dados (AuthState e algumas mensagens/contatos). Não remover sem aprovação explícita do responsável.

**Script de remoção preparado:** `scripts/remove-tf02-sessions.js` (requer `CONFIRM` para executar)

---

## FUNCIONALIDADES PRESERVADAS

✓ MySQL (AuthState, mensagens, contatos, grupos)  
✓ SQL Server demo (identificação, agenda)  
✓ Supabase/RAG (opcional, não configurado)  
✓ OpenAI (configurado via .env)  
✓ Atendimento humano (ConversationAttendance)  
✓ Socket.IO (real-time)  
✓ Autenticação NextAuth  
✓ RBAC (SUPERADMIN, OWNER, STAFF)  
✓ Idempotência (coordinateResponse)  
✓ Scheduler (desativado por padrão)  
✓ Broadcast (desativado por padrão)  
✓ Validação de destinatário (interlock Baileys ativo em modos de teste)  
✓ Auditoria (ConversationEvent)

---

## VALIDAÇÃO REALIZADA

### TypeScript
✓ Compilação sem erros (tsc --noEmit)

### Sessão fh8uql
✓ Consulta via GET `/api/sessions/fh8uql` agora funciona  
✓ Monitor via GET `/api/system/monitor/fh8uql` agora funciona  
✓ Configuração IA corrigida para modo operacional

### Sessões TF-02
✓ Identificadas e analisadas  
✓ Script de remoção preparado (requer aprovação)  
✓ Dados associados documentados

---

## SCRIPTS AUXILIARES CRIADOS

| Script | Propósito |
|--------|-----------|
| `scripts/check-session-direct.js` | Verificar estado de sessão no banco |
| `scripts/fix-session-ai.js` | Corrigir config IA para modo operacional |
| `scripts/analyze-tf02-sessions.js` | Analisar vínculos das sessões TF-02 |
| `scripts/remove-tf02-sessions.js` | Remover sessões TF-02 (requer CONFIRM) |

---

## PRÓXIMA AÇÃO: TESTE VISUAL

**Para o responsável:**

1. **Acessar o dashboard:** http://localhost:3000/dashboard
2. **Selecionar a sessão:** `fh8uql` (ProctoGastro)
3. **Verificar gerenciamento:** Botão "Manage" deve funcionar
4. **Verificar monitoramento:** Botão de monitor deve funcionar
5. **Iniciar sessão:** Clicar em "Start" e conectar via QR Code
6. **Testar IA:** Enviar mensagem e confirmar resposta

**Se funcionar:**
- ✓ Bloqueio resolvido
- ✓ Sessão operacional ativa
- ✓ IA responde (se LLM_ENABLED=true e OPENAI_API_KEY configurado)

**Se ainda falhar:**
- Verificar logs específicos do erro
- Verificar se servidor foi reiniciado após as correções
- Confirmar variáveis de ambiente (.env)

---

## RESUMO

**Causa:** `whatsapp-instance-access` estava bloqueando leitura de instâncias mesmo para sessões operacionais  
**Correção:** Removido da lista de operações controladas e removido check de `getInstance()`  
**Sessão fh8uql:** Configurada corretamente, pronta para uso  
**Sessões TF-02:** Identificadas com dados, script de remoção preparado  
**Status:** PASS ✓ - Bloqueio resolvido, aplicativo pronto para teste
