# INSTRUÇÕES PARA TESTE SUPABASE

## MÉTODO 1: Via API (Recomendado)

1. Reiniciar o servidor:
   ```
   Ctrl+C
   npm run dev
   ```

2. Acessar no navegador:
   ```
   http://localhost:3030/api/test-supabase
   ```

3. Verificar resposta:
   - Se `status: "PASS"` → Supabase configurado e RPC funcionando
   - Se `status: "FAIL"` → Verificar erro

## MÉTODO 2: Via cURL

```bash
curl http://localhost:3030/api/test-supabase
```

## O QUE O TESTE VERIFICA

1. ✅ Variáveis de ambiente (SUPABASE_URL, SUPABASE_SECRET_KEY, CLINIC_TENANT_ID)
2. ✅ Função `storeConfigured()`
3. ✅ Valor de `CLINIC_TENANT_ID`
4. ✅ RPC `ai_match_chunks` com pergunta de teste "preparo de exame"
5. ✅ Fontes recuperadas do banco

## RESULTADO ESPERADO

Se Supabase estiver configurado:
```json
{
  "status": "PASS",
  "configured": true,
  "tenantId": "valor-configurado",
  "question": "preparo de exame",
  "sourcesCount": 2,
  "sources": [...]
}
```

Se não estiver configurado:
```json
{
  "status": "FAIL",
  "error": "..."
}
```
