# ETAPA 1 — ANÁLISE: AGENDA ESPELHADA (SQL Server → Supabase)

Data: 18/11/2026 | Escopo: somente análise. Nenhuma alteração executada.

---

## 1. BANCO DEMONSTRATIVO — WhatzapClinicDemo (.\SQLEXPRESS)

### Estruturas originais (preservadas)
| Tabela | Registros | Papel |
|--------|-----------|-------|
| `dbo.Patients` | 4 | Pacientes demo (name, document, phone) |
| `dbo.Professionals` | 6 | Profissionais (name, specialty texto) |
| `dbo.Slots` | ~344 | Agenda: professionalId→Professionals, service, kind (CONSULTATION/EXAM), startsAt/endsAt, status AVAILABLE/BOOKED |
| `dbo.AppointmentRequests` | 8 | Solicitações: slotId, patientId, status PENDING/CONFIRMED/CANCELLED |
| `dbo.DemoProfessionalPaymentModes` | 4 | Modalidades fictícias por profissional |

### Estruturas XClinic criadas na etapa anterior (fixtureOnly=1)
| Tabela | Registros | Colunas principais |
|--------|-----------|--------------------|
| `ESPECIALIDADES` | 5 | ESPECID, DESCRICAO, ativo, fixtureOnly |
| `MEDICOS` | 5 | MEDICOID, CRM, NOME, TIPO, ativo, fixtureOnly |
| `MEDICOSESPEC` | 5 | MEDICOID+ESPECID (PK), PADRAO, fixtureOnly |
| `CONVENIOS` | 3 | CONVENIOID, CONVENIOCOD, DESCRICAO, ativo, fixtureOnly |
| `CONVENIOSPLANOS` | 4 | CONVENIOID+PLANOID (PK), PLANODESCRICAO |
| `PROCEDIMENTOS` | 3 | id, codigo, descricao, especialidadeId→ESPECIALIDADES, tipo |

**Ponto de atenção**: `Slots.professionalId` referencia `Professionals`, NÃO `MEDICOS`. Não existe FK entre os dois modelos — a ligação é apenas textual (nome/especialidade) na query `slotsPorEspecialidade`. Isso precisará de mapeamento explícito na sincronização.

---

## 2. MODELO XCLINIC (script.sql — xsql)

### Entidades confirmadas no script (estrutura real, não suposição)

**PACIENTE** — PK (UNIDADEID, PACIENTEID)
- Campos relevantes: NOME, DOCUMENTO, DATANASC, SEXO, ENDERECO, CIDADE, ESTADO, CEP, EMAIL, CONVENIOID, PLANOID, MATRICULA, DDD, TELEFONE, TELEFONETIPO, EXCLUIDO, STATUS
- Tabelas filhas: PACIENTETELEFONES, PACIENTECONVENIOS, PACIENTEDOCUMENTOS

**MEDICOS** — PK MEDICOID
- Campos: CRM, NOME, TIPO, CPF, CONTATO, OBSERVACAO — versão demo está reduzida (correto)

**ESPECIALIDADES** — PK ESPECID | **DESCRICAO varchar(30)**
- Nota: varchar(30) truncou "Cirurgia Geral / Aparelho Digestivo" → demo usa varchar(50). Diferença documentada.

**MEDICOSESPEC** — PK (MEDICOID, ESPECID) | PADRAO char(1)

**CONVENIOS** — PK CONVENIOID | CONVENIOCOD, DESCRICAO + ~40 campos operacionais
**CONVENIOSPLANOS** — PK (CONVENIOID, PLANOID) | PLANODESCRICAO + ~30 campos

**LIVROS** — PK LIVROID | DESCRICAO, PERIODOUTILIZACAO, UNIDADEID
- "Livro" = agenda de um médico/setor. Ligação médico↔livro NÃO confirmada no script (ver riscos).

**LIVROSINTERVALOS** — PK (LIVROID, DIASEMANA, CONTADOR)
- Grade de disponibilidade: HORAINICIO, HORAFINAL, INTERVALO, QUANTIDADE, MEDREAID, EQUIPAMENTOID

**HORARIOS** — PK (LIVROID, DATA, HORA, CONTADOR)
- Slot de agenda: MEDREAID, HORREQID (→ solicitação), STATUS char(1), ENCAIXE, CONFIRMADO, REALIZADO

**HORARIOSEXAMES** — PK (LIVROID, DATA, HORA, CONTADOR, EXAMEINDICE)
- Exames agendados no slot: PROCID (→ procedimento), GUIA, SENHA

**HORARIOSREQUISICAO** — PK (UNIDADEID, HORREQID)
- Solicitação de agendamento: DATAAGENDAMENTO, HORAAGENDAMENTO, PACIENTEID→PACIENTE, DDD, FONE, MEDSOLID

**HORARIOSPACIENTES** — PK HORREQID
- Dados do paciente na solicitação (espelho de cadastro para a recepção)

### Relacionamento essencial (fluxo de agendamento XClinic)
```
LIVROSINTERVALOS (grade) → HORARIOS (slot materializado por data)
HORARIOS.HORREQID → HORARIOSREQUISICAO → PACIENTE
HORARIOS.EXAME → HORARIOSEXAMES → PROC
MEDICOSESPEC → MEDICOS + ESPECIALIDADES
PACIENTE.CONVENIOID/PLANOID → CONVENIOS/CONVENIOSPLANOS
```

**Lacuna não confirmada**: como LIVROS se liga a MEDICOS no XClinic (campo MEDREAID em HORARIOS/LIVROSINTERVALOS é candidato, mas não verificado). Resolver na Etapa 2 com consulta ao banco xsql ou com o responsável.

---

## 3. SUPABASE — whatzap_Atendimento

### Existente (NÃO recriar)
| Objeto | Função |
|--------|--------|
| `ai_conversations`, `ai_messages` | Histórico de conversas IA (clinic_id, owner_id) |
| `ai_documents`, `ai_document_versions`, `ai_chunks` | RAG (vector 1536, tenant whatzap-demo) |
| `wa_scheduled_message_state/events` | Scheduler de mensagens (desabilitado) |
| RPC `ai_match_chunks`, `ai_commit_turn` etc. | Retrieval e commit de turno |

### AUSENTE no Supabase (necessário para agenda espelhada)
- Cadastro de pacientes (espelho)
- Agenda/slots espelhados
- Solicitações de agendamento (fila offline)
- Resultados de atendimento / handoff
- Auditoria e histórico de sincronização
- Estado de conciliação SQL↔Supabase

Todas as tabelas novas devem seguir o padrão existente: `clinic_id text`, RLS habilitado, grants apenas `service_role`, RPCs `security invoker` com `search_path` fixo.

---

## 4. APLICATIVO — pontos de integração

| Arquivo | Papel atual | Impacto da agenda espelhada |
|---------|-------------|------------------------------|
| `src/lib/clinic/demo.ts` | `clinicQuery` spawna PowerShell query.ps1 (30s timeout) | Adicionar fallback Supabase quando spawn falhar/SQL offline |
| `scripts/clinic/query.ps1` | Ações: identify, availability, overview, patients, verifyPatient, request, confirm, cancel + novas XClinic (especialidades, medicosPorEspecialidade, convenios, slotsPorEspecialidade) | Adicionar ação `export` para dump completo (sync) |
| `src/lib/clinic/menu-router.ts` | Fluxo consultas passo a passo; `getAvailableDatesPrompt` chama clinicQuery | Trocar fonte de agenda: SQL→Supabase mirror com flag "sujeito a confirmação" |
| `src/lib/llm/attend.ts` | `flowStates` **em memória** (Map) — perdido em restart; deps.lookup/availability → clinicQuery | Persistir flow state (journal ou Supabase); availability com fallback |
| `src/lib/supabase/store.ts` | REST helper com clinic_id scoping | Reaproveitar para novas tabelas |
| `src/lib/clinic/identification.ts` | Identificação de paciente via CPF/nome | Passar a consultar espelho Supabase primeiro |

**Risco estrutural atual**: `flowStates` é in-memory — reinício do servidor perde o fluxo do paciente. Para operação weekend/offline, deve migrar para journal ou Supabase.

---

## 5. RESPONSABILIDADES (proposta)

| Sistema | Papel |
|---------|-------|
| **XClinic (SQL Server)** | Fonte oficial. SOMENTE leitura por integração. Desligado fins de semana. |
| **Supabase** | Espelho de agenda, novos pacientes, solicitações, resultados, auditoria, sync log |
| **MySQL WA-AKG** | Sessões WhatsApp, mensagens, atendentes, Journal/idempotência |
| **OpenAI/RAG** | Atendimento inteligente, fontes aprovadas |

Regra de ouro: **nunca prometer horário confirmado sem validação da fonte oficial**. Offline = "horário sujeito a confirmação pela recepção".

---

## 6. REQUISITO OFFLINE — análise

- SQL Server desliga fins de semana → última agenda sincronizada deve estar no Supabase.
- Atendimento continua: menu, especialidades, médicos, convênios (cadastros mudam pouco — podem ser espelhados junto).
- Paciente novo → cadastra no Supabase (não no XClinic).
- Solicitação de horário → registrada no Supabase como PENDING_MIRROR, nunca CONFIRMED.
- Reconexão → job de conciliação compara slots/pedidos e gera fila de divergências para recepção.

---

## 7. ENTREGA ETAPA 1 — RESUMO

### Reaproveitar
- Supabase: padrão `clinic_id` + service_role + RPC security invoker (copiar das migrations RAG/scheduler)
- Demo SQL: `query.ps1` como ponto único de acesso; ação `export` para sync
- App: `store.ts`/`rpc()`; `clinicQuery` com fallback; `flowStates` → persistir

### Ausente no Supabase
- `clinic_patients` (espelho), `clinic_slots` (espelho agenda), `clinic_appointment_requests` (fila), `clinic_sync_state`, `clinic_sync_log`, `clinic_attendance_results`

### Mapeamento XClinic → demo → Supabase
| XClinic | Demo atual | Supabase (proposta) |
|---------|-----------|---------------------|
| PACIENTE | Patients | clinic_patients (source='xclinic'|'whatsapp') |
| HORARIOS+LIVROSINTERVALOS | Slots+Professionals | clinic_slots (slot_key estável, professional_name, specialty, starts_at, status) |
| HORARIOSREQUISICAO | AppointmentRequests | clinic_appointment_requests (status PENDING_SYNC→CONFIRMED) |
| ESPECIALIDADES/MEDICOS/CONVENIOS | tabelas XClinic demo | clinic_catalog (tipo, codigo, descricao) — ou JSON em sync_state |

### Arquivos a adaptar (etapa 2)
- `supabase/migrations/2026XXXX_clinic_agenda_mirror.sql` (novo)
- `src/lib/clinic/agenda-store.ts` (novo — leitura/escrita espelho)
- `src/lib/clinic/sync.ts` (novo — export SQL → upsert Supabase)
- `src/lib/clinic/demo.ts` (fallback offline)
- `scripts/clinic/query.ps1` (ação `export`)
- `src/lib/clinic/menu-router.ts` (fonte agenda com flag offline)
- `src/lib/llm/attend.ts` (flow state persistente)

### Riscos
1. **Dupla reserva**: paciente pede horário no espelho enquanto SQL offline → status nunca CONFIRMED, sempre "solicitação registrada, confirmação pela recepção".
2. **Espelho desatualizado**: slot pode ter sido ocupado no XClinic → etiqueta obrigatória "horários aproximados".
3. **Divergência de identidade**: CPF/paciente demo vs real → chave de match por documento+telefone normalizado.
4. **Concorrência**: dois atendentes/operadores → RPCs com version/lock como ai_commit_turn.
5. **flowStates em memória**: perda em restart → migrar para journal/Supabase antes do go-live.
6. **LIVROS↔MEDICOS**: vínculo não confirmado no script → validar antes de modelar slots por médico.

### Proposta Etapa 2
1. Migration Supabase: 5 tabelas espelho + RPCs (list_slots, request_slot, sync_state).
2. `query.ps1` ação `export` (dump slots+profissionais+especialidades).
3. `sync.ts` job manual/agendado: SQL→Supabase com `synced_at` e hash de divergência.
4. `demo.ts`: try SQL → catch → Supabase mirror (flag `source: 'mirror'`).
5. menu-router: exibir "sujeito a confirmação" quando source=mirror.
6. Testes: offline simulado (derrubar SQL), solicitação PENDING, reconciliação.

**Aguardando homologação para iniciar a Etapa 2.**
