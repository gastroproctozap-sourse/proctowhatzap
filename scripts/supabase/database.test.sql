\if :{?WA_AKG_ALLOW_INTEGRATION_TESTS}
\else
\echo 'Requires -v WA_AKG_ALLOW_INTEGRATION_TESTS=true'
\quit
\endif
\if :{?WA_AKG_ALLOW_PERSISTENT_TEST_WRITES}
\else
\echo 'Requires -v WA_AKG_ALLOW_PERSISTENT_TEST_WRITES=true'
\quit
\endif
\if :WA_AKG_ALLOW_INTEGRATION_TESTS
\else
\echo 'WA_AKG_ALLOW_INTEGRATION_TESTS must be true'
\quit
\endif
\if :WA_AKG_ALLOW_PERSISTENT_TEST_WRITES
\else
\echo 'WA_AKG_ALLOW_PERSISTENT_TEST_WRITES must be true'
\quit
\endif
\set ON_ERROR_STOP on
do $$
declare vector_schema text;
begin
 select n.nspname into vector_schema from pg_catalog.pg_extension e join pg_catalog.pg_namespace n on n.oid=e.extnamespace where e.extname='vector';
 perform pg_catalog.set_config('search_path',pg_catalog.format('pg_catalog,%I,public',vector_schema),false);
end $$;
do $$
declare answer jsonb; matches integer; vector_value vector(1536):=to_jsonb(array_fill(1,array[1536]))::text::vector;
begin
 answer=ai_commit_turn('clinic-a','user-a','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',0,'Pergunta fictícia','Resposta fictícia','[]');
 perform ai_commit_turn('clinic-a','user-a','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',0,'Pergunta repetida','Resposta repetida','[]');
 if (select count(*) from ai_messages)<>2 then raise exception 'Idempotency failed'; end if;
 begin
  perform ai_commit_turn('clinic-a','user-a','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003',0,'Stale','Stale','[]');
  raise exception 'Expected version conflict';
 exception when serialization_failure then null; end;
 begin
  perform ai_commit_turn('clinic-a','user-b','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000004',1,'Other owner','Other owner','[]');
  raise exception 'Expected owner rejection';
 exception when no_data_found then null; end;
 if (select version from ai_conversations limit 1)<>1 then raise exception 'Failed rollback/version'; end if;
 perform ai_publish_document('clinic-a','00000000-0000-4000-8000-000000000005',0,'Documento demo v1','Conteúdo fictício inicial','Manual demo','admin-a',jsonb_build_array(jsonb_build_object('content','Conteúdo fictício inicial','embedding',vector_value::text)));
 select count(*) into matches from ai_match_chunks('clinic-a',vector_value,4);
 if matches<>1 then raise exception 'Initial RAG match failed'; end if;
 if exists(select 1 from ai_match_chunks('clinic-b',vector_value,4)) then raise exception 'Cross-clinic retrieval'; end if;
 perform ai_publish_document('clinic-a','00000000-0000-4000-8000-000000000005',1,'Documento demo v2','Conteúdo fictício atualizado','Manual demo','admin-a',jsonb_build_array(jsonb_build_object('content','Conteúdo fictício atualizado','embedding',vector_value::text)));
 if (select count(*) from ai_document_versions)<>2 then raise exception 'Version history missing'; end if;
 if exists(select 1 from ai_match_chunks('clinic-a',vector_value,4) where version<>2) then raise exception 'Obsolete version retrieved'; end if;
 begin
  perform ai_publish_document('clinic-a','00000000-0000-4000-8000-000000000005',1,'Stale doc','Stale content','Manual demo','admin-a',jsonb_build_array(jsonb_build_object('content','Stale content','embedding',vector_value::text)));
  raise exception 'Expected document conflict';
 exception when serialization_failure then null; end;
 update ai_documents set active=false;
 if exists(select 1 from ai_match_chunks('clinic-a',vector_value,4)) then raise exception 'Inactive document retrieved'; end if;
end $$;
set role anon;
do $$ begin
 begin perform 1 from public.ai_messages; raise exception 'Public messages exposed'; exception when insufficient_privilege then null; end;
 begin perform public.ai_list_documents('clinic-a'); raise exception 'Public function exposed'; exception when insufficient_privilege then null; end;
end $$;
reset role;
set role service_role;
select count(*) as server_readable_messages from public.ai_messages;
select count(*) as server_queryable_sources from public.ai_match_chunks('clinic-a',to_jsonb(array_fill(1,array[1536]))::text::vector,4);
select count(*) as server_queryable_documents from public.ai_list_documents('clinic-a');
reset role;
select 'PASS: atomic turns, idempotency, owner isolation, conflict rollback, versioned RAG, clinic isolation, inactive exclusion, private tables/functions.' as result;
