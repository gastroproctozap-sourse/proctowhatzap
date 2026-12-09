begin;

-- ============================================================
-- ETAPA 2 — BASE OPERACIONAL SUPABASE (agenda espelhada)
-- Clínica única Proctogastro. Aditivo: não altera tabelas ai_*/wa_*.
-- XClinic/SQL Server = fonte oficial somente leitura.
-- Supabase = espelho operacional + solicitações locais.
-- ============================================================

-- 2.1 PACIENTES ------------------------------------------------
create table public.clinic_patients (
  id uuid primary key default gen_random_uuid(),
  clinic_id text not null,
  source text not null check (source in ('XCLINIC','WA_AKG')),
  source_patient_id text,
  full_name text not null,
  phone text,
  -- Telefone normalizado (somente dígitos) para dedup e busca consistentes
  phone_digits text generated always as (
    nullif(regexp_replace(coalesce(phone,''),'\D','','g'),'')
  ) stored,
  document text,
  -- Identidade canônica WA_AKG: telefone + documento (ou nome normalizado
  -- quando não há documento). Coluna normal (não gerada) para permanecer
  -- estável após updates de backfill. Preenchida somente pelo RPC.
  wa_identity_key text,
  birth_date date,
  identification_state text not null default 'UNVERIFIED'
    check (identification_state in ('UNVERIFIED','CANDIDATE','CONFIRMED','MANUAL')),
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Chave natural por origem; WA_AKG pode ter vários sem source_patient_id
create unique index clinic_patients_source_key
  on public.clinic_patients(clinic_id, source, source_patient_id)
  where source_patient_id is not null;
create index clinic_patients_phone_idx on public.clinic_patients(clinic_id, phone_digits);
create index clinic_patients_document_idx on public.clinic_patients(clinic_id, document);
-- Dedup forte: identidade canônica WA_AKG = telefone + documento/nome.
-- Permite pessoas distintas compartilhando o mesmo número (identidades
-- diferentes) e impede duplicar a mesma pessoa sob concorrência ou
-- escrita direta via PostgREST.
create unique index clinic_patients_waakg_identity_key
  on public.clinic_patients(clinic_id, wa_identity_key)
  where source = 'WA_AKG' and wa_identity_key is not null;

-- 2.2 CATÁLOGO CLÍNICO ----------------------------------------
create table public.clinic_catalog_items (
  id uuid primary key default gen_random_uuid(),
  clinic_id text not null,
  kind text not null check (kind in (
    'SPECIALTY','PROFESSIONAL','PROFESSIONAL_SPECIALTY',
    'CONVENIO','CONVENIO_PLAN','PROCEDURE')),
  source text not null,
  source_id text not null,
  code text,
  name text not null,
  -- vínculos (somente os aplicáveis ao kind)
  professional_id uuid references public.clinic_catalog_items(id) on delete restrict,
  specialty_id uuid references public.clinic_catalog_items(id) on delete restrict,
  convenio_id uuid references public.clinic_catalog_items(id) on delete restrict,
  attributes jsonb not null default '{}',
  active boolean not null default true,
  source_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(clinic_id, kind, source, source_id)
);
create index clinic_catalog_kind_idx on public.clinic_catalog_items(clinic_id, kind, active);
create index clinic_catalog_prof_idx on public.clinic_catalog_items(clinic_id, professional_id) where professional_id is not null;
create index clinic_catalog_spec_idx on public.clinic_catalog_items(clinic_id, specialty_id) where specialty_id is not null;

-- 2.3 AGENDA (espelho) ----------------------------------------
create table public.clinic_slots (
  id uuid primary key default gen_random_uuid(),
  clinic_id text not null,
  source text not null,
  source_slot_key text not null,
  source_book_id text,
  source_schedule_id text,
  professional_id uuid references public.clinic_catalog_items(id) on delete restrict,
  specialty_id uuid references public.clinic_catalog_items(id) on delete restrict,
  service text,
  starts_at timestamptz not null,
  ends_at timestamptz,
  source_status text,
  status text not null default 'AVAILABLE'
    check (status in ('AVAILABLE','BOOKED','BLOCKED','CANCELLED','PAST')),
  is_local_request boolean not null default false,
  source_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(clinic_id, source, source_slot_key)
);
create index clinic_slots_window_idx on public.clinic_slots(clinic_id, starts_at) where status = 'AVAILABLE';
create index clinic_slots_specialty_idx on public.clinic_slots(clinic_id, specialty_id, starts_at);

-- 2.4 AGENDAMENTOS OFICIAIS (espelho) + SOLICITAÇÕES LOCAIS -----
create table public.clinic_appointments (
  id uuid primary key default gen_random_uuid(),
  clinic_id text not null,
  source text not null,
  source_appointment_key text not null,
  slot_id uuid references public.clinic_slots(id) on delete restrict,
  patient_id uuid references public.clinic_patients(id) on delete restrict,
  status text not null default 'CONFIRMED'
    check (status in ('CONFIRMED','CANCELLED','COMPLETED','NO_SHOW')),
  source_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(clinic_id, source, source_appointment_key)
);

create table public.clinic_appointment_requests (
  id uuid primary key default gen_random_uuid(),
  clinic_id text not null,
  patient_id uuid not null references public.clinic_patients(id) on delete restrict,
  slot_id uuid references public.clinic_slots(id) on delete restrict,
  modality text not null check (modality in ('CONVENIO','PARTICULAR')),
  consultation_type text check (consultation_type in ('PRIMEIRA','RETORNO')),
  specialty_id uuid references public.clinic_catalog_items(id) on delete restrict,
  professional_id uuid references public.clinic_catalog_items(id) on delete restrict,
  status text not null default 'PENDING'
    check (status in ('PENDING','PENDING_SYNC','CONFIRMED','CANCELLED','REJECTED')),
  idempotency_key text not null,
  source text not null default 'WA_AKG',
  attendance_context jsonb not null default '{}',
  conflict_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(clinic_id, idempotency_key)
);
-- Um paciente não pode ter duas solicitações ativas para o mesmo horário
create unique index clinic_requests_active_patient_slot
  on public.clinic_appointment_requests(clinic_id, patient_id, slot_id)
  where status in ('PENDING','PENDING_SYNC','CONFIRMED') and slot_id is not null;
create index clinic_requests_status_idx on public.clinic_appointment_requests(clinic_id, status, created_at desc);

-- 2.5 RESULTADOS DO ATENDIMENTO --------------------------------
create table public.clinic_attendance_results (
  id uuid primary key default gen_random_uuid(),
  clinic_id text not null,
  session_id text not null,
  conversation_id text not null,
  request_id text not null,
  patient_id uuid references public.clinic_patients(id) on delete restrict,
  menu_option text,
  modality text,
  consultation_type text,
  specialty_id uuid references public.clinic_catalog_items(id) on delete restrict,
  professional_id uuid references public.clinic_catalog_items(id) on delete restrict,
  requested_slot_id uuid references public.clinic_slots(id) on delete restrict,
  requested_date text,
  result text not null,
  human_handoff boolean not null default false,
  idempotency_key text not null,
  payload jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique(clinic_id, idempotency_key)
);
create index clinic_results_conversation_idx
  on public.clinic_attendance_results(clinic_id, conversation_id, created_at desc);

-- 2.6 SINCRONIZAÇÃO E AUDITORIA -------------------------------
create table public.clinic_sync_state (
  clinic_id text not null,
  source text not null,
  entity text not null,
  last_success_at timestamptz,
  last_batch_id uuid,
  last_status text,
  records_count integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (clinic_id, source, entity)
);

create table public.clinic_sync_log (
  id bigint generated always as identity primary key,
  clinic_id text not null,
  source text not null,
  entity text not null,
  batch_id uuid not null,
  status text not null check (status in ('SUCCESS','PARTIAL','FAILED')),
  records_in integer not null default 0,
  records_upserted integer not null default 0,
  records_skipped integer not null default 0,
  errors jsonb not null default '[]',
  divergences jsonb not null default '[]',
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index clinic_sync_log_idx on public.clinic_sync_log(clinic_id, source, entity, started_at desc);

-- ============================================================
-- RLS — somente backend (service_role); nenhum acesso anon/auth
-- ============================================================
-- updated_at automático para upserts diretos via PostgREST (sync da Etapa 3)
create or replace function public.clinic_touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger clinic_patients_touch before update on public.clinic_patients
  for each row execute function public.clinic_touch_updated_at();
create trigger clinic_catalog_touch before update on public.clinic_catalog_items
  for each row execute function public.clinic_touch_updated_at();
create trigger clinic_slots_touch before update on public.clinic_slots
  for each row execute function public.clinic_touch_updated_at();
create trigger clinic_appointments_touch before update on public.clinic_appointments
  for each row execute function public.clinic_touch_updated_at();
create trigger clinic_requests_touch before update on public.clinic_appointment_requests
  for each row execute function public.clinic_touch_updated_at();

alter table public.clinic_patients enable row level security;
alter table public.clinic_catalog_items enable row level security;
alter table public.clinic_slots enable row level security;
alter table public.clinic_appointments enable row level security;
alter table public.clinic_appointment_requests enable row level security;
alter table public.clinic_attendance_results enable row level security;
alter table public.clinic_sync_state enable row level security;
alter table public.clinic_sync_log enable row level security;

revoke all on public.clinic_patients, public.clinic_catalog_items, public.clinic_slots,
  public.clinic_appointments, public.clinic_appointment_requests,
  public.clinic_attendance_results, public.clinic_sync_state, public.clinic_sync_log
  from public, anon, authenticated;
grant all on public.clinic_patients, public.clinic_catalog_items, public.clinic_slots,
  public.clinic_appointments, public.clinic_appointment_requests,
  public.clinic_attendance_results, public.clinic_sync_state, public.clinic_sync_log
  to service_role;
grant usage, select on sequence public.clinic_sync_log_id_seq to service_role;

-- ============================================================
-- RPCs — escritas transacionais e idempotentes
-- ============================================================

-- Upsert de paciente (WA_AKG cria; XCLINIC referencia por source_patient_id)
create function public.clinic_upsert_patient(
  p_clinic text, p_source text, p_source_patient_id text,
  p_full_name text, p_phone text default null, p_document text default null,
  p_birth_date date default null, p_identification_state text default 'UNVERIFIED',
  p_metadata jsonb default '{}'
) returns jsonb language plpgsql security invoker set search_path from current as $$
declare p public.clinic_patients; v_phone text; v_doc text; v_identity text;
begin
  if p_clinic is null or p_clinic = '' or p_full_name is null or p_full_name = '' then
    raise exception 'invalid_patient';
  end if;
  if p_source not in ('XCLINIC','WA_AKG') then raise exception 'invalid_source'; end if;
  -- Telefone canônico: somente dígitos; NULL quando ausente/inválido.
  v_phone := nullif(regexp_replace(coalesce(p_phone,''),'\D','','g'),'');
  -- Documento canônico: somente dígitos (CPF); NULL quando ausente.
  v_doc := nullif(regexp_replace(coalesce(p_document,''),'\D','','g'),'');
  -- Identidade WA_AKG: telefone + documento; sem documento, telefone + nome
  -- normalizado. Pessoas distintas no mesmo número têm identidades distintas.
  v_identity := case when v_phone is not null then
    v_phone || '|' || coalesce(v_doc,
      lower(regexp_replace(btrim(coalesce(p_full_name,'')),'\s+',' ','g')))
    else null end;
  if p_source_patient_id is not null then
    insert into public.clinic_patients(clinic_id,source,source_patient_id,full_name,phone,document,birth_date,identification_state,metadata)
    values (p_clinic,p_source,p_source_patient_id,p_full_name,v_phone,p_document,p_birth_date,p_identification_state,p_metadata)
    on conflict (clinic_id, source, source_patient_id) where source_patient_id is not null
    do update set full_name=excluded.full_name, phone=coalesce(excluded.phone,clinic_patients.phone),
      document=coalesce(excluded.document,clinic_patients.document),
      birth_date=coalesce(excluded.birth_date,clinic_patients.birth_date),
      identification_state=excluded.identification_state, metadata=clinic_patients.metadata || excluded.metadata,
      updated_at=now()
    returning * into p;
  else
    -- WA_AKG sem id de origem: identidade canônica = telefone + documento
    -- (ou telefone + nome normalizado sem documento). O lock de transação
    -- serializa dedup+insert para a mesma identidade; o índice único
    -- clinic_patients_waakg_identity_key é a garantia final fora deste RPC.
    perform pg_advisory_xact_lock(hashtextextended(
      p_clinic || '|' || p_source || '|' || coalesce(v_identity, v_doc, ''), 0));
    select * into p from public.clinic_patients
      where clinic_id=p_clinic and source='WA_AKG'
        and (
          (v_identity is not null and wa_identity_key = v_identity)
          or (v_identity is null and v_doc is not null
            and nullif(regexp_replace(coalesce(document,''),'\D','','g'),'') = v_doc)
        )
      order by created_at
      limit 1;
    if found then
      -- Paciente já existe: completa campos ausentes, nunca duplica.
      -- wa_identity_key NÃO é alterado: a identidade é estável após o cadastro.
      update public.clinic_patients set
        full_name = coalesce(nullif(p_full_name,''), full_name),
        phone = coalesce(phone, v_phone),
        document = coalesce(document, p_document),
        birth_date = coalesce(birth_date, p_birth_date),
        metadata = metadata || p_metadata,
        updated_at = now()
      where id = p.id
      returning * into p;
    else
      begin
        insert into public.clinic_patients(clinic_id,source,full_name,phone,document,wa_identity_key,birth_date,identification_state,metadata)
        values (p_clinic,p_source,p_full_name,v_phone,p_document,v_identity,p_birth_date,p_identification_state,p_metadata)
        returning * into p;
      exception when unique_violation then
        -- Corrida residual (escrita direta concorrente): retorna o registro.
        select * into p from public.clinic_patients
          where clinic_id=p_clinic and source='WA_AKG' and wa_identity_key = v_identity
          order by created_at limit 1;
        if not found then raise; end if;
      end;
    end if;
  end if;
  return jsonb_build_object('id',p.id,'identification_state',p.identification_state,'source',p.source);
end $$;

-- Listar slots do espelho (filtros: especialidade, janela, status)
create function public.clinic_list_slots(
  p_clinic text, p_specialty_id uuid default null,
  p_from timestamptz default null, p_to timestamptz default null,
  p_status text default 'AVAILABLE', p_limit integer default 50
) returns table(
  id uuid, source text, source_slot_key text, service text,
  starts_at timestamptz, ends_at timestamptz, status text,
  professional_id uuid, specialty_id uuid, is_local_request boolean,
  source_synced_at timestamptz
) language sql stable security invoker set search_path from current as $$
  select s.id, s.source, s.source_slot_key, s.service, s.starts_at, s.ends_at,
         s.status, s.professional_id, s.specialty_id, s.is_local_request, s.source_synced_at
  from public.clinic_slots s
  where s.clinic_id = p_clinic
    and (p_specialty_id is null or s.specialty_id = p_specialty_id)
    and (p_from is null or s.starts_at >= p_from)
    and (p_to is null or s.starts_at <= p_to)
    and (p_status is null or p_status = '' or s.status = p_status)
  order by s.starts_at
  limit least(greatest(p_limit,1),200);
$$;

-- Solicitação de agendamento: trava o slot, idempotente, nunca CONFIRMED
create function public.clinic_request_appointment(
  p_clinic text, p_patient_id uuid, p_slot_id uuid,
  p_modality text, p_consultation_type text default null,
  p_specialty_id uuid default null, p_professional_id uuid default null,
  p_idempotency_key text default null, p_attendance_context jsonb default '{}',
  p_conflict_note text default null
) returns jsonb language plpgsql security invoker set search_path from current as $$
declare r public.clinic_appointment_requests; s public.clinic_slots; key text; v_patient_clinic text;
begin
  if p_clinic is null or p_clinic = '' or p_patient_id is null then raise exception 'invalid_request'; end if;
  if p_modality not in ('CONVENIO','PARTICULAR') then raise exception 'invalid_modality'; end if;
  -- Isolamento: paciente precisa pertencer à mesma clínica da solicitação.
  select clinic_id into v_patient_clinic from public.clinic_patients where id = p_patient_id;
  if v_patient_clinic is null then raise exception 'patient_not_found'; end if;
  if v_patient_clinic <> p_clinic then raise exception 'patient_clinic_mismatch'; end if;
  key := coalesce(p_idempotency_key, gen_random_uuid()::text);

  -- Idempotência: mesma chave retorna o registro existente
  select * into r from public.clinic_appointment_requests
    where clinic_id=p_clinic and idempotency_key=key;
  if found then return jsonb_build_object('id',r.id,'status',r.status,'idempotent',true); end if;

  -- Trava o slot para concorrência
  if p_slot_id is not null then
    select * into s from public.clinic_slots
      where id=p_slot_id and clinic_id=p_clinic for update;
    if not found then raise exception 'slot_not_found'; end if;
    if s.status <> 'AVAILABLE' then
      raise exception 'slot_unavailable' using errcode='P0001';
    end if;
    -- Slot já tem solicitação ativa de outro paciente? registra conflito, não bloqueia
    if exists(select 1 from public.clinic_appointment_requests q
              where q.slot_id=p_slot_id and q.clinic_id=p_clinic
                and q.status in ('PENDING','PENDING_SYNC','CONFIRMED')
                and q.patient_id<>p_patient_id) then
      p_conflict_note := coalesce(p_conflict_note,'') || 'slot_has_other_pending';
    end if;
  end if;

  insert into public.clinic_appointment_requests(
    clinic_id, patient_id, slot_id, modality, consultation_type,
    specialty_id, professional_id, status, idempotency_key,
    attendance_context, conflict_note)
  values (p_clinic,p_patient_id,p_slot_id,p_modality,p_consultation_type,
    p_specialty_id,p_professional_id,'PENDING',key,p_attendance_context,p_conflict_note)
  on conflict (clinic_id, idempotency_key) do nothing
  returning * into r;

  if r.id is null then
    select * into r from public.clinic_appointment_requests
      where clinic_id=p_clinic and idempotency_key=key;
    return jsonb_build_object('id',r.id,'status',r.status,'idempotent',true);
  end if;
  return jsonb_build_object('id',r.id,'status',r.status,'idempotent',false,'conflict',p_conflict_note is not null);
exception
  when unique_violation then
    -- Corrida: outra transação gravou a mesma idempotency_key ou uma
    -- solicitação ativa do paciente para o mesmo slot. Retorna a existente.
    select * into r from public.clinic_appointment_requests
      where clinic_id=p_clinic and idempotency_key=key;
    if not found and p_slot_id is not null then
      select * into r from public.clinic_appointment_requests
        where clinic_id=p_clinic and patient_id=p_patient_id and slot_id=p_slot_id
          and status in ('PENDING','PENDING_SYNC','CONFIRMED')
        order by created_at desc limit 1;
    end if;
    if found then
      return jsonb_build_object('id',r.id,'status',r.status,'idempotent',true,'conflict',r.conflict_note is not null);
    end if;
    raise;
end $$;

-- Registrar resultado do atendimento (idempotente por evento)
create function public.clinic_record_attendance_result(
  p_clinic text, p_session_id text, p_conversation_id text, p_request_id text,
  p_patient_id uuid default null, p_menu_option text default null,
  p_modality text default null, p_consultation_type text default null,
  p_specialty_id uuid default null, p_professional_id uuid default null,
  p_requested_slot_id uuid default null, p_requested_date text default null,
  p_result text default 'COMPLETED', p_human_handoff boolean default false,
  p_idempotency_key text default null, p_payload jsonb default '{}'
) returns jsonb language plpgsql security invoker set search_path from current as $$
declare a public.clinic_attendance_results; key text; v_patient_clinic text;
begin
  if p_clinic is null or p_clinic = '' or p_session_id is null or p_conversation_id is null then
    raise exception 'invalid_result';
  end if;
  if p_patient_id is not null then
    select clinic_id into v_patient_clinic from public.clinic_patients where id = p_patient_id;
    if v_patient_clinic is null then raise exception 'patient_not_found'; end if;
    if v_patient_clinic <> p_clinic then raise exception 'patient_clinic_mismatch'; end if;
  end if;
  key := coalesce(p_idempotency_key, p_request_id);
  select * into a from public.clinic_attendance_results
    where clinic_id=p_clinic and idempotency_key=key;
  if found then return jsonb_build_object('id',a.id,'idempotent',true); end if;
  insert into public.clinic_attendance_results(
    clinic_id, session_id, conversation_id, request_id, patient_id, menu_option,
    modality, consultation_type, specialty_id, professional_id, requested_slot_id,
    requested_date, result, human_handoff, idempotency_key, payload)
  values (p_clinic,p_session_id,p_conversation_id,p_request_id,p_patient_id,p_menu_option,
    p_modality,p_consultation_type,p_specialty_id,p_professional_id,p_requested_slot_id,
    p_requested_date,p_result,p_human_handoff,key,p_payload)
  on conflict (clinic_id, idempotency_key) do nothing
  returning * into a;
  if a.id is null then
    select * into a from public.clinic_attendance_results
      where clinic_id=p_clinic and idempotency_key=key;
    return jsonb_build_object('id',a.id,'idempotent',true);
  end if;
  return jsonb_build_object('id',a.id,'idempotent',false);
end $$;

-- Marcar sincronização (state + log) — usado pelo job da Etapa 3
create function public.clinic_sync_mark(
  p_clinic text, p_source text, p_entity text, p_batch_id uuid,
  p_status text, p_records_in integer default 0, p_records_upserted integer default 0,
  p_records_skipped integer default 0, p_errors jsonb default '[]',
  p_divergences jsonb default '[]'
) returns jsonb language plpgsql security invoker set search_path from current as $$
begin
  if p_status not in ('SUCCESS','PARTIAL','FAILED') then raise exception 'invalid_sync_status'; end if;
  insert into public.clinic_sync_log(clinic_id,source,entity,batch_id,status,records_in,records_upserted,records_skipped,errors,divergences,finished_at)
  values (p_clinic,p_source,p_entity,p_batch_id,p_status,p_records_in,p_records_upserted,p_records_skipped,p_errors,p_divergences,now());
  insert into public.clinic_sync_state(clinic_id,source,entity,last_success_at,last_batch_id,last_status,records_count,updated_at)
  values (p_clinic,p_source,p_entity,
    case when p_status='SUCCESS' then now() else null end,
    p_batch_id,p_status,p_records_upserted,now())
  on conflict (clinic_id,source,entity) do update set
    last_success_at = case when p_status='SUCCESS' then now() else clinic_sync_state.last_success_at end,
    last_batch_id = excluded.last_batch_id,
    last_status = excluded.last_status,
    records_count = excluded.records_count,
    updated_at = now();
  return jsonb_build_object('ok',true);
end $$;

revoke all on function public.clinic_upsert_patient(text,text,text,text,text,text,date,text,jsonb) from public,anon,authenticated;
revoke all on function public.clinic_list_slots(text,uuid,timestamptz,timestamptz,text,integer) from public,anon,authenticated;
revoke all on function public.clinic_request_appointment(text,uuid,uuid,text,text,uuid,uuid,text,jsonb,text) from public,anon,authenticated;
revoke all on function public.clinic_record_attendance_result(text,text,text,text,uuid,text,text,text,uuid,uuid,uuid,text,text,boolean,text,jsonb) from public,anon,authenticated;
revoke all on function public.clinic_sync_mark(text,text,text,uuid,text,integer,integer,integer,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.clinic_upsert_patient(text,text,text,text,text,text,date,text,jsonb) to service_role;
grant execute on function public.clinic_list_slots(text,uuid,timestamptz,timestamptz,text,integer) to service_role;
grant execute on function public.clinic_request_appointment(text,uuid,uuid,text,text,uuid,uuid,text,jsonb,text) to service_role;
grant execute on function public.clinic_record_attendance_result(text,text,text,text,uuid,text,text,text,uuid,uuid,uuid,text,text,boolean,text,jsonb) to service_role;
grant execute on function public.clinic_sync_mark(text,text,text,uuid,text,integer,integer,integer,jsonb,jsonb) to service_role;

commit;
