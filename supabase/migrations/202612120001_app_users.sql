-- Cadastro de usuarios do painel (WA-AKG).
-- Fonte de verdade para autenticacao/autorizacao; a tabela MySQL `user`
-- permanece como ancora de FKs (session, webhook, notification,
-- sessionaccess, conversationattendance) e e mantida em espelho.

create table if not exists public.app_users (
  id          text primary key,
  name        text,
  email       text not null unique,
  password    text not null,
  role        text not null default 'OWNER',
  api_key     text unique,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create trigger app_users_touch before update on public.app_users
  for each row execute function public.clinic_touch_updated_at();

alter table public.app_users enable row level security;
