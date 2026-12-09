# TESTE RPC DIRETA

## API CRIADA

**Endpoint**: `GET /api/test-supabase-rpc`

**Arquivo**: `src/app/api/test-supabase-rpc/route.ts`

## O QUE FAZ

Testa a RPC `ai_match_chunks` com múltiplas perguntas para verificar:
- Se a RPC responde
- Se encontra alguma fonte com qualquer pergunta
- Se o problema é específico da pergunta "preparo de exame"

## PRÓXIMA AÇÃO

### Acessar no navegador
```
http://localhost:3030/api/test-supabase-rpc
```

### Verificar resultado

**Se a RPC responder com fontes**:
- Documentos existem mas não têm conteúdo sobre "preparo de exame"
- Pode ser necessário testar outras perguntas

**Se a RPC responder com 0 fontes para todas as perguntas**:
- Documentos podem não estar com o tenant_id correto
- Embeddings podem não estar gerados
- RPC pode estar filtrando por outro critério

**Se a RPC falhar**:
- Permissões da chave podem ser limitadas a RPCs específicas
- Schema pode estar diferente
