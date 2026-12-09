-- ============================================================
-- 202612010001_clinic_dynamic_agenda.sql
-- Agenda dinâmica WA-AKG: classificação por horário + programação
-- semanal por profissional. NÃO APLICAR sem autorização expressa.
--
-- Princípios:
--  - clinic_slots continua sendo o espelho oficial (sync XClinic
--    sobrescreve status/service) — classificações NÃO moram lá.
--  - clinic_slot_classifications é o overlay autoritativo por slot:
--    o que o atendente classificou prevalece sobre qualquer sync.
--  - clinic_schedule_rules guarda a programação semanal de referência
--    (profissional × dia × janela × tipo de atendimento). Geração de
--    slots só ocorre quando duration_minutes estiver configurada —
--    nunca inventamos duração/intervalo.
--  - Auditoria é append-only em clinic_attendance_results (já existe).
--  - Acesso exclusivo service_role (backend); RLS sem policies =
--    nenhum acesso anon/authenticated, igual às demais tabelas.
-- ============================================================

-- ---------- Programação semanal de referência ----------
create table if not exists public.clinic_schedule_rules (
  id uuid primary key default gen_random_uuid(),
  clinic_id text not null,
  professional_id uuid not null references public.clinic_catalog_items(id) on delete restrict,
  -- 0=domingo ... 6=sábado (getDay/JS e date_trunc dow do Postgres)
  weekday smallint not null check (weekday between 0 and 6),
  -- Bloco contínuo no horário local da clínica (America/Belem, UTC-3)
  window_start time not null,
  window_end time not null check (window_end > window_start),
  classification text not null
    check (classification in ('CONSULTA','EXAME','PROCEDIMENTO','CIRURGIA')),
  -- Obrigatório na prática para EXAME/PROCEDIMENTO (validado na aplicação);
  -- deve referenciar clinic_catalog_items.kind='PROCEDURE'.
  procedure_id uuid references public.clinic_catalog_items(id) on delete restrict,
  -- Duração e intervalo REAIS por atendimento — NULL = ainda não
  -- configurado; sem eles nenhum slot é gerado (regra do produto).
  duration_minutes integer check (duration_minutes is null or duration_minutes > 0),
  interval_minutes integer check (interval_minutes is null or interval_minutes >= 0),
  active boolean not null default true,
  note text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- EXAME/PROCEDIMENTO devem identificar o tipo específico quando a
  -- regra for usada para gerar oferta — a exigência é validada na
  -- aplicação para não travar regras ainda em cadastro.
  check (procedure_id is null or classification in ('EXAME','PROCEDIMENTO'))
);

create index if not exists clinic_schedule_rules_lookup_idx
  on public.clinic_schedule_rules(clinic_id, professional_id, weekday, active);

-- ---------- Classificação pontual por slot ----------
create table if not exists public.clinic_slot_classifications (
  id uuid primary key default gen_random_uuid(),
  clinic_id text not null,
  slot_id uuid not null references public.clinic_slots(id) on delete cascade,
  classification text not null
    check (classification in ('CONSULTA','EXAME','PROCEDIMENTO','CIRURGIA','BLOQUEADO')),
  procedure_id uuid references public.clinic_catalog_items(id) on delete restrict,
  note text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (clinic_id, slot_id)
);

create index if not exists clinic_slot_classifications_slot_idx
  on public.clinic_slot_classifications(clinic_id, slot_id);

-- updated_at automático (mesmo trigger function das tabelas do espelho)
create trigger clinic_schedule_rules_touch before update on public.clinic_schedule_rules
  for each row execute function public.clinic_touch_updated_at();
create trigger clinic_slot_classifications_touch before update on public.clinic_slot_classifications
  for each row execute function public.clinic_touch_updated_at();

alter table public.clinic_schedule_rules enable row level security;
alter table public.clinic_slot_classifications enable row level security;

revoke all on public.clinic_schedule_rules, public.clinic_slot_classifications
  from public, anon, authenticated;
grant all on public.clinic_schedule_rules, public.clinic_slot_classifications
  to service_role;
