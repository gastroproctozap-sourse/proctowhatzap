-- ============================================================
-- 202612010002_clinic_dynamic_agenda_clinic_id_text.sql
-- Correção da migração 202612010001: clinic_id deve ser text
-- (tenant = CLINIC_TENANT_ID, ex.: 'whatzap-demo'), igual a todas
-- as demais tabelas clinic_*. A versão uuid impedia qualquer
-- escrita via PostgREST (22P02 invalid input syntax for uuid).
-- Ambas as tabelas estão vazias — conversão trivial e segura.
-- ============================================================

alter table public.clinic_schedule_rules
  alter column clinic_id type text;

alter table public.clinic_slot_classifications
  alter column clinic_id type text;
