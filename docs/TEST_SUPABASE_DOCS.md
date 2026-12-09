# TESTE DOCUMENTOS SUPABASE

## API CRIADA

**Endpoint**: `GET /api/test-supabase-docs`

**Arquivo**: `src/app/api/test-supabase-docs/route.ts`

## O QUE VERIFICA

1. Documentos na tabela `ai_documents` filtrados por `CLINIC_TENANT_ID`
2. Chunks na tabela `ai_chunks` filtrados por `CLINIC_TENANT_ID`
3. Registros na tabela `knowledge_base` filtrados por `CLINIC_TENANT_ID`

## PRÓXIMA AÇÃO

### Acessar no navegador
```
http://localhost:3030/api/test-supabase-docs
```

### Verificar resultado

**Se encontrar documentos**:
- Verificar se estão ativos
- Verificar se o conteúdo inclui "preparo de exame"
- Investigar por que a RPC não retornou

**Se não encontrar documentos**:
- O `CLINIC_TENANT_ID` ("whatzap") pode não corresponder aos documentos no banco
- Documentos podem estar com outro tenant_id
- Pode ser necessário verificar qual tenant_id está nos documentos existentes
