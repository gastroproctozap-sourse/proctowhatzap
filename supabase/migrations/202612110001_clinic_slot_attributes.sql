-- Observação do horário importada do XClinic (HORARIOS.MOTIVOBLOQUEIO
-- + observbloq) — usada pela conciliação de confirmações: a recepção
-- pode gravar o protocolo WA-AKG-XXXXXXXX na observação do slot e o
-- sync passa a reconhecer o vínculo explícito slot ↔ solicitação.
-- Coluna aditiva com default: sem backfill, sem quebra do legado.

alter table public.clinic_slots
  add column if not exists attributes jsonb not null default '{}'::jsonb;

comment on column public.clinic_slots.attributes is 'Metadados da origem. Chave xclinic_obs: observação do horário no XClinic (pode conter protocolo WA-AKG-*).';
