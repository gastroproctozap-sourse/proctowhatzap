# DIAGNÓSTICO: INTEGRAÇÃO MENU PROCTOGASTRO

## OBJETIVO
Integrar as 4 opções do menu Proctogastro às funcionalidades existentes:
- SQL Server (WhatzapClinicDemo)
- Supabase/RAG
- OpenAI
- ConversationAttendance

## INTEGRAÇÕES EXISTENTES

### 1. SQL Server
- **Arquivo**: `scripts/clinic/query.ps1`
- **Adaptador**: `src/lib/clinic/demo.ts`
- **Banco**: `WhatzapClinicDemo` (autenticação integrada Windows)
- **Ações disponíveis**:
  - `identify` - Identificar paciente por phone, fullName, birthDate, cpf
  - `availability` - Consultar profissionais, especialidades, slots disponíveis
  - `overview` - Visão geral de profissionais, slots, solicitações
  - `patients` - Buscar pacientes
  - `request` - Criar solicitação de agendamento
  - `confirm` - Confirmar solicitação
  - `cancel` - Cancelar solicitação

### 2. Supabase/RAG
- **Arquivos**: `src/lib/knowledge/rag.ts`, `src/lib/supabase/store.ts`
- **Funções**:
  - `retrieveKnowledge()` - Busca vetorial
  - `selectRelevantKnowledge()` - Filtra por contexto (antes/depois procedimento)
  - `knowledgeInstructions()` - Formata instruções para a IA
  - `hasValidKnowledgeCitations()` - Valida citações
- **Requisitos de configuração**:
  - `SUPABASE_URL`
  - `SUPABASE_SECRET_KEY`
  - `CLINIC_TENANT_ID`
  - RPC `ai_match_chunks` no Supabase

### 3. OpenAI
- **Arquivo**: `src/lib/llm/service.ts`
- **Modelo**: `gpt-4o-mini`
- **Uso**: Embeddings e geração de respostas

### 4. Attend
- **Arquivo**: `src/lib/llm/attend.ts`
- **Coordena**: Identificação, disponibilidade, RAG, geração

## PRÓXIMOS PASSOS

1. Verificar configuração Supabase
2. Verificar configuração SQL Server
3. Verificar menu atual
4. Criar roteador de opções do menu
5. Testar cada opção
