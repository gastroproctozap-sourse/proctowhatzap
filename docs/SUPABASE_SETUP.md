# Supabase — histórico e base RAG

## Ativação do projeto

1. Crie ou selecione um projeto Supabase dedicado aos testes. Use a URL HTTPS do projeto (`https://SEU-PROJETO.supabase.co`).
2. No SQL Editor desse projeto, execute as migrações locais em ordem numérica, uma por vez. `202611090001_conversations_rag.sql` cria as tabelas `ai_*`, funções e a extensão pgvector; `202611090002_scheduler_state.sql` cria apenas o ledger privado de execução do agendador. Cada arquivo usa uma transação. Não use a URL/chave de um projeto de outra clínica.
3. Em Project Settings / API Keys, obtenha uma chave secreta de servidor (`sb_secret_...`) ou a chave legada `service_role`. A chave pública `anon`/publishable não serve para este adaptador.
4. Preencha o `.env` local, sem enviar a chave pelo chat:

```dotenv
SUPABASE_URL="https://SEU-PROJETO.supabase.co"
SUPABASE_SECRET_KEY="SUA_CHAVE_SECRETA_DE_SERVIDOR"
CLINIC_TENANT_ID="whatzap-demo"
```

5. Reinicie o app e abra **Base de conhecimento** e **Assistente IA**. `node scripts/supabase/check.cjs` verifica a conexão e a presença das tabelas sem ler mensagens ou chamar a OpenAI.

A implantação da migração e os testes reais do banco dependem do acesso ao projeto. A implementação local, sozinha, não cria um projeto Supabase. O app continua funcionando no modo de conversa sem persistência enquanto as três variáveis não estiverem preenchidas. Depois de configuradas, uma falha no Supabase é exibida; o app não finge que salvou as mensagens.

Se uma tentativa anterior falhou com `type "extensions.vector" does not exist`, copie novamente o arquivo de migração atualizado e execute o arquivo inteiro. A migração detecta o schema em que pgvector já está instalado, sem mover ou apagar a extensão. O bloco `BEGIN`/`COMMIT` reverte a criação das tabelas quando há erro. Caso o editor informe que a transação está abortada, execute `ROLLBACK;` antes da nova tentativa.

## Organização dos dados

- `ai_conversations`: conversa, identificador da clínica, usuário do app e versão.
- `ai_messages`: mensagens do paciente/assistente, ordem, identificador do envio, data e fontes recuperadas.
- `ai_documents`: estado ativo e versão atual de cada conteúdo.
- `ai_document_versions`: título, texto, origem e responsável por cada publicação.
- `ai_chunks`: trechos e vetores para busca semântica.
- `wa_scheduled_message_state` e `wa_scheduled_message_events`: estado de claim, tentativas, resultados que exigem revisão e eventos do scheduler. Os dados operacionais do agendamento ainda vêm da tabela MySQL existente nesta etapa; `processingAt` não é necessário no MySQL.

O login continua no MySQL/NextAuth. O servidor autentica a sessão antes de acessar o Supabase. O histórico é privado ao usuário do app que iniciou o teste e à clínica definida no servidor. Os conteúdos aprovados são compartilhados com os atendentes dessa instância. Apenas `SUPERADMIN` publica ou desativa conteúdos. Esta fase não vincula conversas a pacientes reais ou números de WhatsApp.

As tabelas têm RLS habilitado e nenhum acesso para `anon`/`authenticated`. A chave secreta é usada somente no servidor, portanto os filtros de clínica e de proprietário também são aplicados pelo backend. Não use `NEXT_PUBLIC_` nessas credenciais. A chave pode acessar todas as tabelas permitidas do projeto; mantenha o projeto de testes separado. Um ambiente com múltiplas clínicas precisará de associação explícita de usuários a clínicas antes de ser liberado.

## Publicação e atualizações

Em **Base de conhecimento**, informe título, origem e conteúdo (até 20.000 caracteres), revise e marque a aprovação. A publicação gera embeddings `text-embedding-3-small` de 1536 dimensões pela API OpenAI. Cada trecho tem até 1200 caracteres com sobreposição de 200. A publicação é atômica: só troca a versão ativa após salvar todos os trechos. Atualizações mantêm as versões anteriores para auditoria e impedem sobrescrever uma revisão feita em outra janela.

**Editar / nova versão** permite atualizar e reativar um conteúdo. **Desativar** o remove das próximas buscas. Trechos já enviados na conversa e fontes de respostas antigas permanecem no histórico; inicie uma nova conversa para testar uma orientação revisada sem o contexto antigo. Nesta etapa ainda não há upload de PDF/Word, importação de sites nem interface para restaurar revisões antigas.

Na pergunta seguinte, a assistente busca até quatro trechos ativos da clínica. Só a versão atual participa da busca. O retorno usa similaridade por cosseno com limiar inicial 0,35, que deve ser calibrado com perguntas de teste. O modelo recebe trechos como referência, sem permissão de executar ações. A tela exibe as fontes recuperadas; isso permite conferir o contexto oferecido, mas não garante que toda frase gerada esteja correta. Revise respostas de preparo antes de liberar uso real.

## Histórico e concorrência

A conversa usa o histórico salvo no servidor, sem aceitar mensagens do assistente fabricadas pelo navegador no modo persistente. A gravação da pergunta e resposta ocorre numa única transação, depois da resposta da LLM. Se o provedor falhar, esse par não é salvo. Se o banco falhar, a tela informa o erro e preserva a mensagem para nova tentativa. O identificador do envio evita duplicação quando a mesma tentativa é repetida na mesma conversa. Versões e bloqueios impedem que respostas concorrentes corrompam a ordem.

A lista mostra as últimas 50 conversas; ao abri-las, exibe até 200 mensagens recentes. A LLM recebe até 11 pares anteriores e a pergunta nova, limitados a 24.000 caracteres. Mensagens anteriores a essa janela ficam armazenadas, mas não entram automaticamente no contexto. Não há exclusão/retensão automática implementada nesta fase. Use somente dados fictícios até definirmos as regras para dados reais.

## Verificação

Testes unitários: `node --import tsx --test scripts/supabase/storage.test.ts scripts/llm/service.test.ts`.

Verificação do projeto: `node scripts/supabase/check.cjs` (sem chamadas pagas).

Teste real automatizado: `node scripts/supabase/live-test.cjs`. Com o app ativo e configurado, publica duas versões de um conteúdo administrativo fictício, faz perguntas pela LLM, verifica fontes, histórico e reenvio sem duplicação. Usa a API OpenAI e grava no Supabase. Ao terminar, desativa o conteúdo fictício; as versões e conversas de demonstração permanecem salvas. Não cria agendamentos nem orientações clínicas.

Teste de ponta a ponta depois da configuração: publique um conteúdo fictício, faça uma pergunta correspondente na Assistente IA, confira as fontes, recarregue e reabra a conversa. Depois publique uma versão revisada e teste numa conversa nova. O WhatsApp e os agendamentos permanecem fora dessa integração.

Referências: [chaves do Supabase](https://supabase.com/docs/guides/getting-started/api-keys), [pgvector](https://supabase.com/docs/guides/database/extensions/pgvector), [embeddings OpenAI](https://developers.openai.com/api/docs/guides/embeddings).
