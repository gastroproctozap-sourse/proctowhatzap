-- ============================================================
-- 202611190001 — Origem XCLINIC_DEMO na base operacional
-- A agenda demonstrativa (WhatzapClinicDemo) passa a ser gravada
-- com source='XCLINIC_DEMO', separada do XClinic oficial ('XCLINIC').
-- Mudança aditiva: amplia CHECK e validação do RPC; não apaga dados.
-- search_path fixo: todo objeto é qualificado como public.* e a função
-- mantém "set search_path from current" (resolvido para public aqui).
-- ============================================================
set search_path = public, pg_catalog;
begin;

alter table public.clinic_patients
  drop constraint if exists clinic_patients_source_check;
alter table public.clinic_patients
  add constraint clinic_patients_source_check
  check (source in ('XCLINIC','XCLINIC_DEMO','WA_AKG'));

create or replace function public.clinic_upsert_patient(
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
  if p_source not in ('XCLINIC','XCLINIC_DEMO','WA_AKG') then raise exception 'invalid_source'; end if;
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

commit;
