-- Transmissão em massa — Campanha consulta / Campanha Exames.
-- Persistência no Supabase operacional (mesma base de clinic_patients,
-- clinic_slots, clinic_appointments). Nenhuma alteração no MySQL.
--
-- clinic_campaigns: configuração por campanha (uma linha por tipo).
--   config jsonb:
--     leadMinutes    — antecedência do envio antes do agendamento (default 1440 = 24h)
--     windowStart    — horário mínimo de envio "HH:MM" (America/Sao_Paulo)
--     windowEnd      — horário máximo de envio "HH:MM"
--     weekdays       — dias permitidos [1..5] (1=segunda)
--     minIntervalSeconds — intervalo mínimo entre envios
--     maxPerHour     — limite de envios por hora
--     maxAttempts    — tentativas por destinatário antes de FAILED
--     failurePolicy  — "retry" | "skip"
--
-- clinic_campaign_recipients: fila de destinatários + resultado.
--   status: PENDING (elegível, ainda não na fila de envio) |
--           QUEUED  (aprovado para envio / manual confirmado) |
--           SENT    (mensagem entregue ao WhatsApp) |
--           FAILED  (falha definitiva) |
--           SKIPPED (descartado: opt-out, agenda mudou, etc.) |
--           RESPONDED (paciente respondeu à campanha)
--   response: CONFIRMED | CANNOT_ATTEND | RESCHEDULE | HUMAN | OTHER
--   idempotency_key UNIQUE — impede reenvio do mesmo par campanha+agendamento.
--
-- clinic_campaign_events: auditoria de ações administrativas e do pipeline.

create table if not exists public.clinic_campaigns (
  id          uuid primary key default gen_random_uuid(),
  clinic_id   text not null,
  kind        text not null check (kind in ('CONSULTA','EXAMES')),
  name        text not null,
  mode        text not null default 'MANUAL' check (mode in ('AUTO','MANUAL')),
  enabled     boolean not null default false,
  session_id  text,
  config      jsonb not null default '{}'::jsonb,
  created_by  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (clinic_id, kind)
);

create table if not exists public.clinic_campaign_recipients (
  id               uuid primary key default gen_random_uuid(),
  clinic_id        text not null,
  campaign_id      uuid not null references public.clinic_campaigns(id) on delete cascade,
  patient_id       uuid,
  jid              text,
  patient_name     text,
  appointment_key  text not null,
  appointment_kind text not null check (appointment_kind in ('CONSULTA','EXAMES')),
  slot_id          uuid,
  scheduled_for    timestamptz,
  service_label    text,
  professional_name text,
  message_text     text,
  status           text not null default 'PENDING'
                   check (status in ('PENDING','QUEUED','SENT','FAILED','SKIPPED','RESPONDED')),
  response         text check (response in ('CONFIRMED','CANNOT_ATTEND','RESCHEDULE','HUMAN','OTHER')),
  attempts         integer not null default 0,
  idempotency_key  text not null unique,
  last_error       text,
  sent_at          timestamptz,
  responded_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists clinic_campaign_recipients_campaign_idx
  on public.clinic_campaign_recipients (campaign_id, status);
create index if not exists clinic_campaign_recipients_jid_idx
  on public.clinic_campaign_recipients (jid, status);
create index if not exists clinic_campaign_recipients_scheduled_idx
  on public.clinic_campaign_recipients (status, scheduled_for);

create table if not exists public.clinic_campaign_events (
  id           uuid primary key default gen_random_uuid(),
  clinic_id    text not null,
  campaign_id  uuid,
  recipient_id uuid,
  event        text not null,
  payload      jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);

create index if not exists clinic_campaign_events_campaign_idx
  on public.clinic_campaign_events (campaign_id, created_at desc);

-- Opt-out de campanhas de lembrete por paciente (WA_AKG).
alter table public.clinic_patients
  add column if not exists campaign_opt_out boolean not null default false,
  add column if not exists campaign_opt_out_at timestamptz;

comment on table public.clinic_campaigns is 'Configuração das campanhas de transmissão em massa (consulta/exames).';
comment on table public.clinic_campaign_recipients is 'Fila de destinatários e resultado de envio/resposta por campanha.';
comment on table public.clinic_campaign_events is 'Auditoria de campanhas: ações administrativas e eventos do pipeline.';
comment on column public.clinic_patients.campaign_opt_out is 'Paciente pediu para não receber campanhas de lembrete.';
