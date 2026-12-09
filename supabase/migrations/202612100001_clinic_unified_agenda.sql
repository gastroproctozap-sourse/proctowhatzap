-- Agenda unificada da clínica:
--  - clinic_schedule_rules.valid_from/valid_to: janela de validade da
--    programação padrão (a regra só classifica slots dentro do período).
--  - clinic_slot_classifications.duration_minutes: duração do
--    atendimento pontual — >30min consome intervalos consecutivos de
--    30min do XClinic (ver validateConsecutiveSpan em slot-agenda.ts).
-- Colunas aditivas e anuláveis: sem backfill, sem quebra do legado.

alter table public.clinic_schedule_rules
  add column if not exists valid_from date,
  add column if not exists valid_to date;

alter table public.clinic_slot_classifications
  add column if not exists duration_minutes integer;

comment on column public.clinic_schedule_rules.valid_from is 'Início da validade da programação padrão (date, America/Sao_Paulo). Nulo = sem limite.';
comment on column public.clinic_schedule_rules.valid_to is 'Fim da validade da programação padrão (date, America/Sao_Paulo). Nulo = sem limite.';
comment on column public.clinic_slot_classifications.duration_minutes is 'Duração do atendimento em minutos. >30 consome N slots consecutivos de 30min.';
