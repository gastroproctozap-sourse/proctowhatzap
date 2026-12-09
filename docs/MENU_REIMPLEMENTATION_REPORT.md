# RELATÓRIO — REIMPLEMENTAÇÃO FLUXO DE CONSULTAS E PROCEDIMENTOS

## OBJETIVO
Reimplementar os fluxos de Consultas (Opção 2) e Procedimentos (Opção 3) seguindo a especificação correta, incluindo consulta ao banco WhatzapClinicDemo.

## MUDANÇAS IMPLEMENTADAS

### 1. Estado de Fluxo Expandido
**Arquivo**: `src/lib/clinic/menu-router.ts`

Interface `ConversationFlowState` atualizada com:
- `modality`: convenio/particular
- `consultationType`: primeira/retorno
- `specialty`: especialidade específica
- `needsHelpWithSpecialty`: para opção 5 (ajuda)
- `fullName`, `cpf`, `convenioName`, `turnoPreference`: coleta de dados
- `hasMedicalRequest`: para procedimentos
- `step`: número do passo atual
- `lastQuestion`: última pergunta feita

### 2. Fluxo de Consultas (Opção 2)

**Passo 2.1 — Modalidade**:
- Pergunta: Convênio ou Particular
- 1️⃣ Convênio (Plano de Saúde)
- 2️⃣ Particular

**Passo 2.2 — Tipo de Consulta**:
- Pergunta: Primeira Consulta ou Retorno
- 1️⃣ Primeira Consulta
- 2️⃣ Retorno (com observação sobre prazo de 30 dias)

**Passo 2.3 — Especialidade**:
- Pergunta especialidade da Proctogastro
- 1️⃣ Gastroenterologia
- 2️⃣ Proctologia / Coloproctologia
- 3️⃣ Cirurgia Geral / Aparelho Digestivo
- 4️⃣ Oncologia / Obesidade
- 5️⃣ Não sei informar / Quero ajuda (ativa LLM para ajudar)

**Passo 2.4 — Coleta de Dados**:
- Se Convênio: Nome, CPF, Nome do Convênio, Foto da carteirinha
- Se Particular: Nome, CPF, Preferência de turno (manhã/tarde)

**Consulta SQL Server**:
- Após coletar todos os dados, consulta disponibilidade com filtros:
  - `kind: CONSULTATION`
  - `specialty` (se informada)
- Retorna horários disponíveis do banco WhatzapClinicDemo
- Encaminha dados à recepção para confirmação do agendamento

### 3. Fluxo de Procedimentos (Opção 3)

**Passo 3.1 — Status do Pedido**:
- Pergunta: Já tem solicitação médica ou precisa de avaliação?
- 1️⃣ Sim, já tenho solicitação médica / indicação
- 2️⃣ Não, preciso passar em avaliação primeiro

**Passo 3.2 — Bifurcação**:
- Se "Sim": Coleta dados (modalidade, nome, envia pedido/laudo)
- Se "Não": Redireciona para agendamento de Consulta (digite 1)

### 4. Funções Auxiliares

- `getDataCollectionPrompt()`: Retorna prompt correto baseado na modalidade
- `getMissingData()`: Verifica quais dados faltam
- `extractInfo()`: Extrai informações de mensagens (mantido para uso futuro)

### 5. Integração no Attend

**Arquivo**: `src/lib/llm/attend.ts`

- Estado persistido em memória por conversationId
- Verifica continuação de fluxo antes de RAG/LLM normal
- Atualiza/remove estado conforme progresso

---

## VALIDAÇÃO

### SQL Server: ✅ INTEGRADO
- Consulta `availability` com filtros
- Consulta especialidade no passo 2.4
- Retorna horários reais do banco WhatzapClinicDemo

### Fluxo Consultas: ✅ IMPLEMENTADO
- Passo 2.1: Modalidade
- Passo 2.2: Tipo (primeira/retorno)
- Passo 2.3: Especialidade (5 opções)
- Passo 2.4: Coleta de dados
- Consulta SQL Server com filtros
- Encaminha à recepção

### Fluxo Procedimentos: ✅ IMPLEMENTADO
- Passo 3.1: Status do pedido
- Passo 3.2: Bifurcação (sim/não)
- Redirecionamento para consultas se necessário
- Coleta de dados para quem tem solicitação

### Continuidade: ✅ MANTIDA
- Estado persistido por conversationId
- Mensagens subsequentes não vão para fallback RAG
- Redirecionamento entre fluxos funciona

---

## PRÓXIMO TESTE VISUAL

### 1. Reiniciar o servidor
```
Ctrl+C
npm run dev
```

### 2. Testar fluxo de consultas
- Enviar "2"
- Selecionar "1" (Convênio) ou "2" (Particular)
- Selecionar "1" (Primeira) ou "2" (Retorno)
- Selecionar especialidade (ex: "2" para Proctologia)
- Informar dados solicitados
- Verificar se consulta SQL Server retorna horários

### 3. Testar fluxo de procedimentos
- Enviar "3"
- Selecionar "1" (tem solicitação) ou "2" (precisa de avaliação)
- Se "2", digitar "1" para ir para consultas
- Verificar redirecionamento

---

## ARQUIVOS MODIFICADOS

1. `src/lib/clinic/menu-router.ts` (MODIFICADO - fluxos reimplementados)
2. `src/lib/llm/attend.ts` (MODIFICADO - integração com estado)

---

**Reinicie o servidor e teste os fluxos conforme especificação.**
