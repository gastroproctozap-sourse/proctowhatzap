# CORREÇÃO APLICADA: REMOVIDA RESTRIÇÃO TF-02 DE START/STOP

## ARQUIVO CORRIGIDO
`src/app/api/sessions/[sessionId]/[action]/route.ts` (linhas 21-27)

## CORREÇÃO
Removida a validação que bloqueava start/stop de sessões não TF-02 quando `WA_AKG_TEST_MODE=true`.

**Antes:**
```typescript
if (
    isControlledTestMode()
    && (
        !isControlledWhatsAppTestSession(sessionId)
        || !["start", "stop"].includes(action)
        || (action === "start" && !isControlledWhatsAppTestStartSession(sessionId))
    )
) {
    return NextResponse.json(
        { status: false, message: "Only the approved TF-02 test session may be started..." },
        { status: 503 },
    );
}
```

**Depois:**
```typescript
// Removed TF-02-only restriction to allow operational sessions
// Start/stop operations are now available for all sessions with proper auth
// The actual WhatsApp connection still respects runtime-mode validation in the instance
```

## PRÓXIMA AÇÃO
1. Reiniciar o servidor (Ctrl+C → npm run dev)
2. Tentar iniciar a sessão `fh8uql` novamente
3. O QR Code deve aparecer normalmente

## SE O ERRO PERSISTIR
Verificar se `WA_AKG_TEST_MODE=true` está configurado no `.env`. Se estiver, remover ou deixar vazio:
```bash
# WA_AKG_TEST_MODE=""
```
