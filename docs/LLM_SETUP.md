# Serviço de LLM — OpenAI

O app usa exclusivamente a OpenAI Responses API para gerar respostas. Embeddings e recuperação RAG continuam usando OpenAI e Supabase, respectivamente. Nenhum outro provedor de LLM é chamado como fallback.

Acesse **Assistente IA** no dashboard (`/dashboard/assistant`). A página mostra se a configuração está completa e permite testar conversas com dados fictícios. Essa verificação não faz uma chamada paga nem garante acesso ao modelo; o primeiro envio valida a conexão de fato.

## Configuração inicial

O serviço usa `fetch` nativo do Node; não é necessário instalar um SDK.

Configure OpenAI no servidor:

```dotenv
LLM_ENABLED="true"
OPENAI_MODEL="gpt-4o-mini"
OPENAI_API_KEY="SUA_CHAVE_DA_API"
```

`OPENAI_MODEL` é o modelo usado para respostas. `LLM_MODEL` continua aceito como configuração legada somente quando `LLM_PROVIDER` não está definido como `groq`; uma seleção legada de Groq não é chamada nem usada como modelo OpenAI. Falha de rede, timeout, HTTP 401/403/429 ou resposta inválida gera erro controlado; não há tentativa com outro provedor.

Mantenha a chave no servidor; ela não é retornada ao navegador. Nunca cole credenciais nas mensagens de teste nem use dados reais de pacientes. A requisição da Responses API usa `store: false`; isso não é uma declaração sobre todas as políticas de retenção do provedor.

## O que esta etapa entrega

- Serviço reutilizável em `src/lib/llm/service.ts`.
- Instruções da assistente separadas em `src/lib/llm/contracts.ts`.
- API autenticada em `/api/llm` e teste no dashboard.
- Contexto de até 12 interações completas por teste, limitado também pelo tamanho total da conversa.
- Bloqueio de solicitações simultâneas por usuário e limite de 10 envios por minuto por processo do app.
- Somente OpenAI no fluxo LLM; falhas são propagadas para o tratamento seguro do chamador, sem resposta alternativa de outro provedor.

Quando Supabase está configurado, o fluxo usa histórico persistido e RAG; veja [Supabase e RAG](./SUPABASE_SETUP.md). Nenhuma chave ou texto de paciente é colocado no armazenamento local do navegador.

## Limites de atuação

A assistente não recebe ferramentas para acessar SQL, consultar pacientes, alterar agendas ou confirmar marcações. Ela pode perguntar qual atendimento e preferência de dia/turno a pessoa procura. Deve encaminhar ao atendente as informações que ainda não estão cadastradas, sem inventar dados da clínica ou instruções de preparo. Essas regras são instruções ao modelo e precisam ser avaliadas com conversas reais de teste antes de liberar o atendimento.

A confirmação final do agendamento continua exclusiva do atendente no fluxo da agenda demo. O WhatsApp e os auto-replies existentes não foram ligados à LLM nesta fase.

## Verificação sem chave real

Execute `node --import tsx --test scripts/llm/service.test.ts`. Os testes simulam o provedor para verificar contrato, envio do contexto, ausência de ferramentas de marcação e erros. Eles não avaliam a qualidade das respostas de um modelo real.

Com o app ativo, `node scripts/llm/smoke-test.cjs` verifica autenticação, validação, configuração pendente e página do dashboard sem chamar o provedor.

Para testar a credencial e o modelo com duas mensagens fictícias, execute `node --import tsx scripts/llm/live-test.ts`. Este teste faz chamadas reais à API e gera consumo na conta configurada.

Embeddings e recuperação de conteúdo aprovado permanecem independentes da seleção do provedor LLM: embeddings usam `text-embedding-3-small` da OpenAI e a recuperação usa Supabase. Os testes simulados não validam conectividade real com OpenAI nem Supabase.
