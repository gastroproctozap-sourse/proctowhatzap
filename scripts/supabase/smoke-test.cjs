const assert = require('node:assert/strict');
require('@next/env').loadEnvConfig(process.cwd());
const base = process.env.BASE_URL || 'http://localhost:3000';
const jar = new Map();
async function call(path, options = {}, authenticated = true) {
  const headers = { ...options.headers };
  if (authenticated) headers.Cookie = [...jar.values()].join('; ');
  const response = await fetch(base + path, { ...options, headers, redirect: 'manual' });
  if (authenticated) for (const raw of response.headers.getSetCookie()) { const part = raw.split(';')[0]; jar.set(part.split('=')[0], part); }
  const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data };
}
(async () => {
  for (const path of ['/api/conversations', '/api/knowledge']) assert.equal((await call(path, {}, false)).status, 401);
  const csrf = await call('/api/auth/csrf');
  await call('/api/auth/callback/credentials', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrfToken: csrf.data.csrfToken, email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD, callbackUrl: base + '/dashboard' }) });
  assert.equal((await call('/api/auth/session')).data.user.email, process.env.ADMIN_EMAIL);
  const configured = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY && process.env.CLINIC_TENANT_ID);
  const knowledge = await call('/api/knowledge'); assert.equal(knowledge.status, 200, JSON.stringify(knowledge.data));
  assert.equal(knowledge.data.configured, configured);
  assert.ok(Array.isArray(knowledge.data.documents));
  const history = await call('/api/conversations'); assert.equal(history.status, 200, JSON.stringify(history.data));
  assert.equal(history.data.configured, configured);
  const headers = { 'Content-Type': 'application/json', Origin: base };
  assert.equal((await call('/api/knowledge', { method: 'POST', headers, body: JSON.stringify({ approved: false }) })).status, 400);
  assert.equal((await call('/api/knowledge', { method: 'POST', headers: { ...headers, Origin: 'https://invalid.example' }, body: '{}' })).status, 403);
  for (const path of ['/dashboard/knowledge', '/dashboard/assistant']) assert.equal((await call(path)).status, 200);
  console.log('PASS: rotas privadas; histórico; base de conhecimento; aprovação obrigatória; origem; páginas HTTP 200. Nenhum conteúdo criado e nenhuma chamada à OpenAI.');
})().catch(error => { console.error(error); process.exitCode = 1; });
