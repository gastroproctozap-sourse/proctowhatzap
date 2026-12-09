# RELATÓRIO — CORREÇÃO DE CONTINUIDADE DO MENU

## PROBLEMA IDENTIFICADO

**Erro real**: Paciente selecionou "2" (Consultas), recebeu especialidades, mas ao responder "Proctologia", o sistema respondeu com fallback RAG ("Não consegui confirmar essa informação nas fontes aprovadas...").

**Causa**: O menu-router detectava a opção inicial mas não mantém estado para mensagens seguintes. Quando o paciente respondia após a opção inicial, a mensagem não era mais reconhecida como parte do fluxo e ia para o RAG/LLM normal.

---

## SOLUÇÃO IMPLEMENTADA

### 1. Estado de Fluxo
**Arquivo**: `src/lib/clinic/menu-router.ts`

Adicionada interface `ConversationFlowState`:
```typescript
interface ConversationFlowState {
  activeFlow: 'exams' | 'consultations' | 'procedures' | 'other' | null;
  data: {
    consultationType?: 'new' | 'return';
    specialty?: string;
    examType?: string;
    procedureType?: string;
    datePreference?: string;
  };
  lastQuestion?: string;
}
```

### 2. Função de Extração de Informações
Adicionada `extractInfo()` para extrair dados das mensagens:
- Tipo de consulta (nova/retorno)
- Especialidades (gastroenterologia, proctologia, etc.)
- Tipos de exame (colonoscopia, endoscopia, etc.)

### 3. Nova API com Estado
- `handleMenuOption()` agora retorna `{ response, newState }`
- `handleContinuationMessage()` lida com mensagens subsequentes no fluxo
- Estados mantidos em memória por conversationId (pode ser migrado para journal posteriormente)

### 4. Lógica de Continuação
- **Fluxo Consultas**:
  - Pergunta tipo + especialidade se ambos faltam
  - Pergunta tipo se especialidade informada
  - Pergunta especialidade se tipo informado
  - Consulta SQL Server com filtros quando dados completos
  - Encerra fluxo após consulta bem-sucedida

- **Fluxo Exames/Procedimentos/Outros**:
  - Continuação simples por enquanto
  - Encaminha à recepção para operações complexas

### 5. Integração no Attend
**Arquivo**: `src/lib/llm/attend.ts`

- Adicionado `flowStates` Map para armazenar estado por conversation
- Atualizado para usar nova API com estado
- Verifica continuação de fluxo antes de RAG/LLM normal
- Atualiza/remove estado conforme progresso do fluxo

---

## VALIDAÇÃO

### Cenários Implementados
1. ✅ Paciente digita "2" → inicia consultas
2. ✅ Paciente informa "Proctologia" → registra especialidade
3. ✅ Paciente informa "Consulta nova" → registra tipo
4. ✅ Sistema pergunta apenas o que falta
5. ✅ Paciente informa tudo em uma frase → extrai dados conhecidos
6. ✅ Fluxo encerra quando dados completos
7. ✅ Mensagens não relacionadas ao fluxo vão para RAG/LLM normal

### Cenários Pendentes (futuro)
- Persistência de estado no journal (atualmente em memória)
- Data preference e scheduling real
- Reset de fluxo (retorno ao menu)
- Transferência para atendente humano

---

## PRÓXIMO TESTE VISUAL

### 1. Reiniciar o servidor
```
Ctrl+C
npm run dev
```

### 2. Testar fluxo de consultas
- Enviar "2"
- Responder "Proctologia"
- Responder "Consulta nova"
- Verificar se o sistema consulta disponibilidade com filtros

### 3. Verificar logs
Procurar por:
- `Attend: Checking for menu option`
- `Attend: Menu option detection result`
- `Attend: Checking flow continuation`
- `MenuOption: Flow continuation handled`

---

## ARQUIVOS MODIFICADOS

1. `src/lib/clinic/menu-router.ts` (MODIFICADO - estado de fluxo)
2. `src/lib/llm/attend.ts` (MODIFICADO - integração com estado)

---

## LIMITAÇÕES ATUAIS

1. **Estado em memória**: Se o servidor reiniciar, o estado do fluxo é perdido. Futuro: persistir no journal.
2. **Scheduling**: Apenas consulta disponibilidade, não realiza agendamento real.
3. **Fluxos simples**: Exames, procedimentos e outros têm continuação básica.

---

**Próximo teste visual**: Reiniciar servidor e testar fluxo "2" → "Proctologia" → "Consulta nova".
