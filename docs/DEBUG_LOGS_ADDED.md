# DIAGNÓSTICO COM LOGS ADICIONAIS

## LOGS ADICIONADOS

Adicionei logs em `handlePersistedResponse` para diagnosticar onde está o bloqueio:

1. **Entrada da função:** "handlePersistedResponse called"
2. **assertOperationalMode:** Se falhar, loga erro
3. **Validações:** Logs cada retorno antecipado
4. **coordinateResponse:** Log antes de chamar

---

## PRÓXIMA AÇÃO

### 1. Reiniciar o servidor
```
Ctrl+C
npm run dev
```

### 2. Enviar mensagem pelo WhatsApp
Envie qualquer mensagem (ex: "Olá")

### 3. Copiar logs do console do servidor

Envie os logs que aparecem após enviar a mensagem. Procurar por:
- `WhatsAppResponse: handlePersistedResponse called`
- `WhatsAppResponse: assertOperationalMode failed`
- `WhatsAppResponse: Session not found or not connected`
- `WhatsAppResponse: Message not found in database`
- `WhatsAppResponse: Message already processed`
- `WhatsAppResponse: Proceeding to coordinateResponse`

---

## O QUE OS LOGS VÃO REVELAR

- Se `handlePersistedResponse` não é chamado → Bloqueio no store/index.ts
- Se `assertOperationalMode` falha → Bloqueio no runtime-mode
- Se `Session not found` → Problema com sessão
- Se `Message not found` → Problema com persistência
- Se `Message already processed` → Idempotência bloqueando
- Se `Proceeding to coordinateResponse` → Chegou ao coordenador
