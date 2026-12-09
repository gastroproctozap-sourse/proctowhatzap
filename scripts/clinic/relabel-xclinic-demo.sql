-- ============================================================
-- Relabel único: WhatzapClinicDemo → source='XCLINIC_DEMO'
-- Executar SOMENTE após 202611190001_clinic_source_xclinic_demo.sql,
-- com o servidor WA-AKG parado (nenhuma sync em andamento).
--
-- Proveniência comprovada por IDENTIFICADORES/METADADOS, não contagens:
--   slots:        source_slot_key LIKE 'DEMO:%' (slots do demo) ou 'E2-%'
--                 (artefatos de validação Etapa 2 — também não-oficiais);
--   catálogo:     source_id com prefixo do demo (ESPEC:, MED:, MS:,
--                 CONV:, PLAN:, PROC:, PROF:, PROFSPEC:) ou 'E2-';
--   agendamentos: source_appointment_key LIKE 'AREQ:%';
--   pacientes:    source_patient_id LIKE 'PAT:%' ( Patients do demo);
--   sync_state/log: toda linha 'XCLINIC' é demo porque o XClinic oficial
--                 NUNCA foi conectado (verificado: sem CLINIC_SQLSERVER_CS
--                 e sem banco oficial acessível nesta máquina).
--
-- Pré-condições (qualquer falha → RAISE → rollback completo):
--   1) tenant whatzap-demo existe na base operacional;
--   2) nenhuma linha 'XCLINIC' sem proveniência demo conhecida;
--   3) após os updates, zero linhas 'XCLINIC' restantes no tenant.
-- Lock advisory de transação serializa execuções concorrentes deste script.
-- Idempotente: segunda execução não encontra linhas 'XCLINIC' → no-op,
-- mas a pré-condição 3 continua válida (0 = 0).
-- NÃO reexecutar depois que existir sync oficial XCLINIC.
-- ============================================================
set search_path = public, pg_catalog;
begin;

-- Serializa com outras execuções deste script (não substitui parar o servidor).
select pg_advisory_xact_lock(hashtext('waakg_clinic_relabel'));

-- Pré-condição 1: tenant existe
do $$
begin
  if not exists (select 1 from public.clinic_sync_state where clinic_id='whatzap-demo' limit 1)
     and not exists (select 1 from public.clinic_slots where clinic_id='whatzap-demo' limit 1) then
    raise exception 'RELABEL_ABORT: tenant whatzap-demo não encontrado';
  end if;
end $$;

-- Pré-condição 2: nenhuma linha XCLINIC inexplicada (proveniência não-demo)
do $$
declare v_bad bigint;
begin
  select
    (select count(*) from public.clinic_slots s
      where s.clinic_id='whatzap-demo' and s.source='XCLINIC'
        and s.source_slot_key not like 'DEMO:%' and s.source_slot_key not like 'E2-%')
  + (select count(*) from public.clinic_catalog_items c
      where c.clinic_id='whatzap-demo' and c.source='XCLINIC'
        and c.source_id !~ '^(ESPEC|MED|MS|CONV|PLAN|PROC|PROF|PROFSPEC|E2)[:\-]')
  + (select count(*) from public.clinic_appointments a
      where a.clinic_id='whatzap-demo' and a.source='XCLINIC'
        and a.source_appointment_key not like 'AREQ:%')
  + (select count(*) from public.clinic_patients p
      where p.clinic_id='whatzap-demo' and p.source='XCLINIC'
        and (p.source_patient_id is null or p.source_patient_id not like 'PAT:%'))
  into v_bad;
  if v_bad > 0 then
    raise exception 'RELABEL_ABORT: % linha(s) XCLINIC sem proveniência demo comprovada', v_bad;
  end if;
end $$;

-- Updates somente em linhas com proveniência demo comprovada
update public.clinic_slots s
   set source='XCLINIC_DEMO'
 where s.clinic_id='whatzap-demo' and s.source='XCLINIC'
   and (s.source_slot_key like 'DEMO:%' or s.source_slot_key like 'E2-%');

update public.clinic_catalog_items c
   set source='XCLINIC_DEMO'
 where c.clinic_id='whatzap-demo' and c.source='XCLINIC'
   and c.source_id ~ '^(ESPEC|MED|MS|CONV|PLAN|PROC|PROF|PROFSPEC|E2)[:\-]';

update public.clinic_appointments a
   set source='XCLINIC_DEMO'
 where a.clinic_id='whatzap-demo' and a.source='XCLINIC'
   and a.source_appointment_key like 'AREQ:%';

update public.clinic_patients p
   set source='XCLINIC_DEMO'
 where p.clinic_id='whatzap-demo' and p.source='XCLINIC'
   and p.source_patient_id like 'PAT:%';

update public.clinic_sync_state
   set source='XCLINIC_DEMO'
 where clinic_id='whatzap-demo' and source='XCLINIC';

update public.clinic_sync_log
   set source='XCLINIC_DEMO'
 where clinic_id='whatzap-demo' and source='XCLINIC';

-- Pré-condição 3: nada oficial pode ter sido tocado; zero XCLINIC restantes
do $$
declare v_left bigint;
begin
  select
    (select count(*) from public.clinic_slots           where clinic_id='whatzap-demo' and source='XCLINIC')
  + (select count(*) from public.clinic_catalog_items   where clinic_id='whatzap-demo' and source='XCLINIC')
  + (select count(*) from public.clinic_appointments    where clinic_id='whatzap-demo' and source='XCLINIC')
  + (select count(*) from public.clinic_patients        where clinic_id='whatzap-demo' and source='XCLINIC')
  + (select count(*) from public.clinic_sync_state      where clinic_id='whatzap-demo' and source='XCLINIC')
  + (select count(*) from public.clinic_sync_log        where clinic_id='whatzap-demo' and source='XCLINIC')
  into v_left;
  if v_left > 0 then
    raise exception 'RELABEL_ABORT: % linha(s) XCLINIC remanescentes após relabel', v_left;
  end if;
end $$;

commit;
