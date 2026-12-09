begin;

create table public.wa_scheduled_message_state (
  clinic_id text not null,
  schedule_id text not null,
  status text not null default 'PENDING'
    check (status in ('PENDING','PROCESSING','SENT','FAILED','UNKNOWN_REVIEW','UNTRACKED_REVIEW')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  lease_expires_at timestamptz,
  last_error_code text,
  updated_at timestamptz not null default now(),
  primary key (clinic_id, schedule_id),
  check ((status = 'PROCESSING') = (lease_expires_at is not null))
);

create index wa_scheduled_message_state_recovery_idx
  on public.wa_scheduled_message_state (clinic_id, lease_expires_at)
  where status = 'PROCESSING';

create table public.wa_scheduled_message_events (
  id bigint generated always as identity primary key,
  clinic_id text not null,
  schedule_id text not null,
  event_type text not null,
  attempt_count integer not null,
  error_code text,
  created_at timestamptz not null default now(),
  foreign key (clinic_id, schedule_id)
    references public.wa_scheduled_message_state(clinic_id, schedule_id)
    on delete restrict
);
create index wa_scheduled_message_events_schedule_idx
  on public.wa_scheduled_message_events (clinic_id, schedule_id, created_at);

alter table public.wa_scheduled_message_state enable row level security;
alter table public.wa_scheduled_message_events enable row level security;
revoke all on public.wa_scheduled_message_state, public.wa_scheduled_message_events from public, anon, authenticated;
grant select, insert, update on public.wa_scheduled_message_state to service_role;
grant select, insert on public.wa_scheduled_message_events to service_role;
grant usage, select on sequence public.wa_scheduled_message_events_id_seq to service_role;

create function public.wa_claim_scheduled_message(p_clinic text, p_schedule_id text, p_allow_new boolean)
returns jsonb language plpgsql security invoker set search_path from current as $$
declare s public.wa_scheduled_message_state;
begin
  if p_clinic is null or p_clinic = '' or p_schedule_id is null or p_schedule_id = '' then
    raise exception 'invalid_scheduler_scope';
  end if;

  if p_allow_new then
    insert into public.wa_scheduled_message_state(clinic_id, schedule_id)
    values (p_clinic, p_schedule_id)
    on conflict (clinic_id, schedule_id) do nothing;
  end if;

  select * into s
  from public.wa_scheduled_message_state
  where clinic_id = p_clinic and schedule_id = p_schedule_id
  for update;

  if not found then
    insert into public.wa_scheduled_message_state(clinic_id, schedule_id, status)
    values (p_clinic, p_schedule_id, 'UNTRACKED_REVIEW')
    on conflict (clinic_id, schedule_id) do nothing;
    insert into public.wa_scheduled_message_events(clinic_id, schedule_id, event_type, attempt_count, error_code)
    values (p_clinic, p_schedule_id, 'untracked_legacy_processing', 0, 'UNTRACKED_REVIEW');
    return jsonb_build_object('status', 'UNTRACKED_REVIEW', 'claimed', false, 'attempt_count', 0);
  end if;

  if s.status = 'PROCESSING' and s.lease_expires_at <= now() then
    update public.wa_scheduled_message_state
    set status = 'UNKNOWN_REVIEW', lease_expires_at = null, last_error_code = 'LEASE_EXPIRED', updated_at = now()
    where clinic_id = p_clinic and schedule_id = p_schedule_id;
    insert into public.wa_scheduled_message_events(clinic_id, schedule_id, event_type, attempt_count, error_code)
    values (p_clinic, p_schedule_id, 'unknown_requires_review', s.attempt_count, 'LEASE_EXPIRED');
    return jsonb_build_object('status', 'UNKNOWN_REVIEW', 'claimed', false, 'attempt_count', s.attempt_count);
  end if;

  if s.status <> 'PENDING' then
    return jsonb_build_object('status', s.status, 'claimed', false, 'attempt_count', s.attempt_count);
  end if;

  update public.wa_scheduled_message_state
  set status = 'PROCESSING', attempt_count = attempt_count + 1,
      lease_expires_at = now() + interval '15 minutes', last_error_code = null, updated_at = now()
  where clinic_id = p_clinic and schedule_id = p_schedule_id
  returning * into s;
  insert into public.wa_scheduled_message_events(clinic_id, schedule_id, event_type, attempt_count)
  values (p_clinic, p_schedule_id, 'claimed', s.attempt_count);
  return jsonb_build_object('status', s.status, 'claimed', true, 'attempt_count', s.attempt_count);
end $$;

create function public.wa_finish_scheduled_message(p_clinic text, p_schedule_id text, p_attempt_count integer, p_outcome text, p_error_code text default null)
returns boolean language plpgsql security invoker set search_path from current as $$
declare s public.wa_scheduled_message_state;
begin
  if p_clinic is null or p_clinic = '' or p_schedule_id is null or p_schedule_id = '' or p_attempt_count is null or p_attempt_count < 1 then
    raise exception 'invalid_scheduler_scope';
  end if;
  if p_outcome is null or p_outcome not in ('PENDING','SENT','FAILED','UNKNOWN_REVIEW') then
    raise exception 'invalid_scheduler_outcome';
  end if;

  select * into s
  from public.wa_scheduled_message_state
  where clinic_id = p_clinic and schedule_id = p_schedule_id
  for update;
  if not found or s.status <> 'PROCESSING' or s.attempt_count <> p_attempt_count then
    return false;
  end if;
  if s.lease_expires_at <= now() then
    update public.wa_scheduled_message_state
    set status = 'UNKNOWN_REVIEW', lease_expires_at = null, last_error_code = 'LEASE_EXPIRED', updated_at = now()
    where clinic_id = p_clinic and schedule_id = p_schedule_id;
    insert into public.wa_scheduled_message_events(clinic_id, schedule_id, event_type, attempt_count, error_code)
    values (p_clinic, p_schedule_id, 'unknown_requires_review', s.attempt_count, 'LEASE_EXPIRED');
    return false;
  end if;

  update public.wa_scheduled_message_state
  set status = p_outcome,
      lease_expires_at = null,
      last_error_code = case when p_outcome = 'UNKNOWN_REVIEW' then coalesce(p_error_code, 'UNKNOWN_OUTCOME') else p_error_code end,
      updated_at = now()
  where clinic_id = p_clinic and schedule_id = p_schedule_id
  returning * into s;
  insert into public.wa_scheduled_message_events(clinic_id, schedule_id, event_type, attempt_count, error_code)
  values (p_clinic, p_schedule_id, lower(p_outcome), s.attempt_count, s.last_error_code);
  return true;
end $$;

revoke all on function public.wa_claim_scheduled_message(text,text,boolean) from public, anon, authenticated;
revoke all on function public.wa_finish_scheduled_message(text,text,integer,text,text) from public, anon, authenticated;
grant execute on function public.wa_claim_scheduled_message(text,text,boolean) to service_role;
grant execute on function public.wa_finish_scheduled_message(text,text,integer,text,text) to service_role;

commit;
