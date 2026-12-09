# Agenda da clínica — demonstração local

Acesse `/dashboard/clinic` pelo menu **Agenda da clínica** com um usuário autenticado.

## Bancos separados

- MySQL `whatzap`: usuários, autenticação e recursos existentes do gateway.
- SQL Server `.\SQLEXPRESS`, banco `WhatzapClinicDemo`: pacientes fictícios, profissionais, horários e solicitações de atendimento.

O adaptador usa autenticação integrada do Windows através de `System.Data.SqlClient` em um processo PowerShell sem janela. O usuário que executa o app precisa ter acesso ao banco demo. O nome da instância e do banco estão fixados em `scripts/clinic/query.ps1` para manter esta fase restrita à demonstração. Não há conexão ao banco da clínica real.

## Fluxo de atendimento

1. Pesquise um paciente pelo nome, documento ou telefone. Exemplos: `DEMO001`, `DEMO002`, `DEMO003`. Todos os dados são fictícios.
2. Selecione o paciente e filtre a agenda por profissional, dia e consulta/exame.
3. Clique em **Solicitar**. A solicitação fica pendente e o horário continua disponível.
4. O atendente conversa com o paciente e abre **Revisar confirmação**.
5. Confira os dados, marque a confirmação e registre como o paciente confirmou. **Confirmar e marcar** grava o agendamento.

A API exige confirmação explícita e observação; registra o identificador do atendente e a data. Uma transação com bloqueio do horário e um índice único impedem duas marcações confirmadas para o mesmo horário. Se outra solicitação ocupar o horário, a confirmação é recusada. É possível cancelar solicitações pendentes. Cancelamento de consultas já confirmadas e cadastro de novos pacientes ainda não fazem parte desta etapa.

## Preparar / renovar os dados fictícios

Execute `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/clinic/setup-demo.ps1` ou os lotes de `scripts/clinic/setup-demo.sql` no SQL Server. O script cria somente o banco demo e suas tabelas; não apaga registros existentes. Executá-lo novamente acrescenta os horários ausentes para os próximos 14 dias. Há duas agendas médicas e uma equipe de exames com ultrassonografia.

## Verificação

Com o servidor ativo, execute `node scripts/clinic/smoke-test.cjs`. O teste usa as credenciais de administrador do `.env` e grava dados fictícios no banco demo, incluindo um agendamento confirmado e uma solicitação cancelada. Valida autenticação, pacientes, filtros, pendência sem reserva, confirmação obrigatória e concorrência entre duas confirmações.

## Próxima integração com a clínica

Antes de conectar ao banco real, precisamos mapear as tabelas ou views de pacientes, profissionais, procedimentos e disponibilidade, e identificar a operação oficial de agendamento do sistema da clínica. Esse mapeamento substituirá o adaptador demo. A regra de confirmação pelo atendente permanece. Esta versão consulta e agenda pelo dashboard; não envia mensagens nem confirma automaticamente pelo WhatsApp.
