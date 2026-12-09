# IMPLEMENTAÇÃO: MENU ORIGINAL DA PROCTOGASTRO

## STATUS: IMPLEMENTADO — AGUARDANDO REINÍCIO E TESTE

---

## O QUE FOI IMPLEMENTADO

### 1. Menu Estático Configurado ✓
**Arquivo:** BotConfig da sessão fh8uql
**Script:** `scripts/set-proctogastro-menu.js`

**Menu configurado:**
```
Olá! Seja bem-vindo(a) à Proctogastro! 💙

Clínica especializada em Cirurgia, Gastroenterologia, Proctologia, Oncologia e Obesidade.

Para encaminharmos seu atendimento, escolha uma opção:

1️⃣ Exames — agendamento, preparo e dúvidas

2️⃣ Consultas — novas consultas e retornos

3️⃣ Procedimentos — cirurgias e procedimentos

4️⃣ Outros assuntos — financeiro, localização, horários e atendente

Digite o número da opção desejada.
```

### 2. Idempotência Garantida ✓
**Local:** `src/modules/whatsapp/ai/runtime.ts:232`

**Lógica existente:**
```typescript
welcome:async()=>!controlledWhatsAppTest && !isolated && config.welcomeMessage && await deps.countMessages(session.id,stored.remoteJid)===1 ? config.welcomeMessage : null
```

O menu só é enviado quando `countMessages === 1` (primeira mensagem do chat), garantindo que não se repete.

### 3. Reconhecimento de Opções 1-4 ✓
**Arquivo:** `src/lib/llm/contracts.ts` (CLINIC_INSTRUCTIONS)

**Instruções adicionadas:**
```
Quando a pessoa selecionar uma opção do menu inicial (1️⃣ Exames, 2️⃣ Consultas, 3️⃣ Procedimentos, 4️⃣ Outros assuntos), reconheça a escolha e inicie o fluxo correspondente:
- Opção 1 ou "exames": Pergunte qual exame deseja agendar ou se tem dúvida sobre preparo
- Opção 2 ou "consultas": Pergunte se é nova consulta ou retorno, e qual especialidade
- Opção 3 ou "procedimentos": Pergunte qual procedimento deseja informações
- Opção 4 ou "outros": Pergunte qual assunto específico (financeiro, localização, horários, atendente)

Reconheça também quando a pessoa expressar a mesma intenção em linguagem natural (ex: "quero marcar um exame", "preciso de uma consulta", "preciso de uma cirurgia", "quero falar com o financeiro").
```

### 4. Melhoria de Log de Envio ✓
**Arquivo:** `src/modules/whatsapp/ai/runtime.ts:244-265`

**Correções:**
- Log de erro quando destinationJid é null
- Log de sucesso quando mensagem é enviada via Baileys
- Log de erro quando Baileys falha

**Objetivo:** Diagnosticar por que respostas aparecem no dashboard mas não chegam ao WhatsApp.

---

## FLUXO IMPLEMENTADO

```
Paciente envia primeira mensagem
    ↓
coordinateResponse() verifica countMessages === 1
    ↓
welcome() retorna menu estático
    ↓
send() envia via Baileys
    ↓
Paciente recebe menu no WhatsApp
    ↓
Paciente seleciona opção (1, 2, 3, 4) ou linguagem natural
    ↓
coordinateResponse() → attend() → OpenAI
    ↓
IA reconhece opção e inicia fluxo correspondente
    ↓
IA pergunta detalhes específicos do fluxo escolhido
```

---

## PRÓXIMA AÇÃO: REINICIAR E TESTAR

### 1. Reiniciar o servidor
```bash
Ctrl+C
npm run dev
```

### 2. Testar com novo número
Para garantir idempotência, use um número diferente ou:
- Use `/api/sessions/fh8uql/chat/[jid]` para limpar conversa
- Ou use um número que nunca enviou mensagem antes

### 3. Enviar primeira mensagem
O menu deve aparecer automaticamente.

### 4. Selecionar uma opção
Enviar "1", "2", "3", "4" ou "quero marcar um exame"

### 5. Verificar resposta
IA deve reconhecer e perguntar detalhes do fluxo correspondente.

---

## DIAGNÓSTICO DE FALHA DE ENVIO

Se a resposta aparecer no dashboard mas não no WhatsApp:

**Verificar logs:**
```
WhatsAppResponse: No destination JID for send
WhatsAppResponse: Send failed via Baileys
WhatsAppResponse: Message sent via Baileys
```

**Verificar status no banco:**
```bash
node scripts/analyze-messages.js
```
- Status PENDING = não foi enviada
- Status SENT = Baileys confirmou envio

**Teste manual:**
- Enviar mensagem via dashboard
- Se chegar, problema é no fluxo automático
- Se não chegar, problema é no Baileys

**Documentação:** <ref_file file="C:\whatzap\docs\SEND_FAILURE_ANALYSIS.md" />

---

## FUNCIONALIDADES PRESERVADAS

✓ AuthState  
✓ MySQL/Mensagens  
✓ SQL Server demo  
✓ Supabase/RAG (opcional)  
✓ OpenAI  
✓ Atendimento humano  
✓ Socket.IO  
✓ Autenticação e permissões  
✓ Idempotência  
✓ Scheduler desativado  
✓ Broadcast desativado

---

## SCRIPTS AUXILIARES

| Script | Propósito |
|--------|-----------|
| `scripts/set-proctogastro-menu.js` | Configurar menu estático |
| `scripts/analyze-messages.js` | Analisar mensagens no banco |
| `scripts/check-session-direct.js` | Verificar estado da sessão |

---

## RESULTADO ESPERADO

O paciente:
1. Envia primeira mensagem
2. Recebe menu Proctogastro automaticamente
3. Seleciona opção (1-4 ou linguagem natural)
4. Recebe pergunta específica do fluxo escolhido
5. Prossegue com atendimento (IA → SQL Server → recepção)

---

## NÃO REENVIAR MENSAGENS ANTIGAS

O menu só é enviado quando `countMessages === 1`. Chats existentes (377 mensagens) não receberão o menu novamente.

Para testar em um chat limpo:
- Use um novo número
- Ou limpe conversa via dashboard (se implementado)
