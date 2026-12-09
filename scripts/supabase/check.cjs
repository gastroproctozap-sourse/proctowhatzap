require('@next/env').loadEnvConfig(process.cwd());
(async () => {
  const raw = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!raw || !key || !process.env.CLINIC_TENANT_ID) throw new Error('Preencha SUPABASE_URL, SUPABASE_SECRET_KEY e CLINIC_TENANT_ID no .env.');
  const url = new URL(raw);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.supabase.co') || url.port || url.username || url.password) throw new Error('URL do projeto Supabase inválida.');
  const headers = { apikey: key };
  if (!key.startsWith('sb_secret_')) headers.Authorization = `Bearer ${key}`;
  for (const table of ['ai_conversations', 'ai_messages', 'ai_documents', 'ai_document_versions', 'ai_chunks']) {
    const response = await fetch(new URL(`/rest/v1/${table}?select=*&limit=0`, url), { headers, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Não foi possível acessar ${table} (HTTP ${response.status}). Confira a chave e execute a migração.`);
    console.log(`${table}: acessível`);
  }
  console.log('Conexão e tabelas verificadas. Nenhum conteúdo foi lido ou alterado.');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
