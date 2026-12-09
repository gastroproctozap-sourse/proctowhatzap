begin;
create schema if not exists extensions;
create extension if not exists vector with schema extensions;
grant usage on schema public,extensions to service_role;

-- IF NOT EXISTS preserves the schema of a previously installed extension.
-- Resolve it instead of assuming extensions.vector or relocating shared objects.
do $$
declare vector_schema text;
begin
 select n.nspname into vector_schema
 from pg_catalog.pg_extension e join pg_catalog.pg_namespace n on n.oid=e.extnamespace
 where e.extname='vector';
 if vector_schema is null then raise exception 'pgvector is not installed'; end if;
 perform pg_catalog.set_config('search_path',pg_catalog.format('pg_catalog,%I,public',vector_schema),true);
 execute pg_catalog.format('grant usage on schema %I to service_role',vector_schema);
end $$;

create table public.ai_conversations (
 id uuid primary key, clinic_id text not null, owner_id text not null,
 title text not null, version integer not null default 0,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index on public.ai_conversations(clinic_id,owner_id,updated_at desc);
create table public.ai_messages (
 id bigint generated always as identity primary key,
 conversation_id uuid not null references public.ai_conversations(id) on delete cascade,
 request_id uuid not null, position integer not null,
 role text not null check(role in ('user','assistant')), content text not null,
 sources jsonb not null default '[]', created_at timestamptz not null default now(),
 unique(conversation_id,position), unique(conversation_id,request_id,role)
);
create table public.ai_documents (
 id uuid primary key, clinic_id text not null, current_version integer not null default 0,
 active boolean not null default true, updated_at timestamptz not null default now()
);
create table public.ai_document_versions (
 document_id uuid not null references public.ai_documents(id) on delete cascade,
 version integer not null, title text not null, content text not null, source text not null,
 approved_by text not null, created_at timestamptz not null default now(),
 primary key(document_id,version)
);
create table public.ai_chunks (
 id bigint generated always as identity primary key,
 document_id uuid not null, version integer not null, position integer not null,
 content text not null, embedding vector(1536) not null,
 foreign key(document_id,version) references public.ai_document_versions(document_id,version) on delete cascade,
 unique(document_id,version,position)
);
create index on public.ai_chunks(document_id,version);

-- NextAuth is the app's identity provider. Only the authenticated server may
-- use these tables. Every server query must scope clinic and conversation owner.
alter table public.ai_conversations enable row level security;
alter table public.ai_messages enable row level security;
alter table public.ai_documents enable row level security;
alter table public.ai_document_versions enable row level security;
alter table public.ai_chunks enable row level security;
revoke all on public.ai_conversations,public.ai_messages,public.ai_documents,public.ai_document_versions,public.ai_chunks from anon,authenticated;
grant all on public.ai_conversations,public.ai_messages,public.ai_documents,public.ai_document_versions,public.ai_chunks to service_role;
grant usage,select on sequence public.ai_messages_id_seq,public.ai_chunks_id_seq to service_role;

create function public.ai_commit_turn(p_clinic text,p_owner text,p_conversation uuid,p_request uuid,p_expected integer,p_user text,p_assistant text,p_sources jsonb)
returns jsonb language plpgsql security invoker set search_path from current as $$
declare c ai_conversations; previous jsonb;
begin
 insert into ai_conversations(id,clinic_id,owner_id,title) values(p_conversation,p_clinic,p_owner,left(p_user,80)) on conflict(id) do nothing;
 select * into c from ai_conversations where id=p_conversation and clinic_id=p_clinic and owner_id=p_owner for update;
 if not found then raise exception 'conversation_not_found' using errcode='P0002'; end if;
 select jsonb_build_object('message',jsonb_build_object('role',role,'content',content),'sources',sources,'conversationId',p_conversation) into previous from ai_messages where conversation_id=c.id and request_id=p_request and role='assistant';
 if previous is not null then return previous; end if;
 if c.version<>p_expected then raise exception 'conversation_changed' using errcode='40001'; end if;
 insert into ai_messages(conversation_id,request_id,position,role,content,sources) values
 (c.id,p_request,c.version*2,'user',p_user,'[]'),(c.id,p_request,c.version*2+1,'assistant',p_assistant,p_sources);
 update ai_conversations set version=version+1,updated_at=now() where id=c.id;
 return jsonb_build_object('message',jsonb_build_object('role','assistant','content',p_assistant),'sources',p_sources,'conversationId',p_conversation);
end $$;

create function public.ai_publish_document(p_clinic text,p_document uuid,p_expected integer,p_title text,p_content text,p_source text,p_actor text,p_chunks jsonb)
returns jsonb language plpgsql security invoker set search_path from current as $$
declare d ai_documents; next_version integer;
begin
 insert into ai_documents(id,clinic_id) values(p_document,p_clinic) on conflict(id) do nothing;
 select * into d from ai_documents where id=p_document and clinic_id=p_clinic for update;
 if not found then raise exception 'document_not_found' using errcode='P0002'; end if;
 if d.current_version<>p_expected then raise exception 'document_changed' using errcode='40001'; end if;
 if jsonb_array_length(p_chunks)<1 then raise exception 'chunks_required'; end if;
 next_version=d.current_version+1;
 insert into ai_document_versions(document_id,version,title,content,source,approved_by) values(d.id,next_version,p_title,p_content,p_source,p_actor);
 insert into ai_chunks(document_id,version,position,content,embedding)
 select d.id,next_version,(item.ordinality-1)::integer,item.value->>'content',(item.value->>'embedding')::vector
 from jsonb_array_elements(p_chunks) with ordinality as item(value,ordinality);
 update ai_documents set current_version=next_version,active=true,updated_at=now() where id=d.id;
 return jsonb_build_object('id',d.id,'version',next_version);
end $$;

create function public.ai_list_documents(p_clinic text)
returns table(id uuid,current_version integer,active boolean,updated_at timestamptz,title text,content text,source text,approved_by text)
language sql stable security invoker set search_path from current as $$
 select d.id,d.current_version,d.active,d.updated_at,v.title,v.content,v.source,v.approved_by from ai_documents d join ai_document_versions v on v.document_id=d.id and v.version=d.current_version where d.clinic_id=p_clinic order by d.updated_at desc;
$$;

create function public.ai_match_chunks(p_clinic text,p_embedding vector(1536),p_limit integer default 4)
returns table(document_id uuid,version integer,title text,source text,content text,similarity double precision)
language sql stable security invoker set search_path from current as $$
 select d.id,v.version,v.title,v.source,c.content,1-(c.embedding <=> p_embedding)
 from ai_chunks c join ai_documents d on d.id=c.document_id and d.current_version=c.version and d.active
 join ai_document_versions v on v.document_id=c.document_id and v.version=c.version
 where d.clinic_id=p_clinic and 1-(c.embedding <=> p_embedding)>=0.35
 order by c.embedding <=> p_embedding limit least(greatest(p_limit,1),6);
$$;

revoke all on function public.ai_commit_turn(text,text,uuid,uuid,integer,text,text,jsonb) from public,anon,authenticated;
revoke all on function public.ai_publish_document(text,uuid,integer,text,text,text,text,jsonb) from public,anon,authenticated;
revoke all on function public.ai_list_documents(text) from public,anon,authenticated;
revoke all on function public.ai_match_chunks(text,vector,integer) from public,anon,authenticated;
grant execute on function public.ai_commit_turn(text,text,uuid,uuid,integer,text,text,jsonb),public.ai_publish_document(text,uuid,integer,text,text,text,text,jsonb),public.ai_list_documents(text),public.ai_match_chunks(text,vector,integer) to service_role;
commit;
