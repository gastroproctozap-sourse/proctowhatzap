# TESTE COM ÚNICO NÚMERO

## SITUAÇÃO
- ✓ BotConfig habilitado
- ✓ Menu Proctogastro configurado
- ✗ 385 mensagens já existentes
- ✗ Menu não aparecerá (idempotência: só na primeira mensagem)

## OBJETIVO
Testar se a IA responde a mensagens normais (sem menu).

---

## AÇÃO 1: REINICIAR O SERVIDOR (CRUCIAL)

```
No terminal onde o servidor está rodando:
Ctrl+C
npm run dev
```

---

## AÇÃO 2: ENVIAR MENSAGEM PELO WHATSAPP

Envie qualquer mensagem, por exemplo:
- "Olá"
- "Preciso de ajuda"
- "Quero marcar uma consulta"

---

## AÇÃO 3: VERIFICAR RESPOSTA

### No servidor
Procurar nos logs por:
- `WhatsAppResponse` → coordinateResponse executando
- `eligibleForAi` → verificação de elegibilidade
- `generate` → chamada à OpenAI
- `Message sent via Baileys` → envio bem-sucedido

### No celular
- A IA deve responder à mensagem
- A resposta deve aparecer no chat

---

## RESULTADOS ESPERADOS

### Se IA responder:
- ✓ Servidor foi reiniciado corretamente
- ✓ Correções de código carregadas
- ✓ IA funcionando
- ✗ Menu não aparece (comportamento normal, 385 mensagens)

### Se IA não responder:
- ✗ Servidor não foi reiniciado
- ✗ Código antigo ainda em memória
- Precisa reiniciar servidor

---

## PARA VER O MENU NO FUTURO

Opções:
1. Usar um novo número para testar
2. Ou aguardar que o sistema limpe conversas antigas (se implementado)
3. Ou modificar o código temporariamente para remover countMessages === 1 (não recomendado em produção)

---

## FOCO AGORA

Testar se a IA responde a mensagens normais. O menu é secundário.
