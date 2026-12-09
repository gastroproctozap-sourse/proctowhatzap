const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
require('@next/env').loadEnvConfig(process.cwd());
const base = process.env.BASE_URL || 'http://localhost:3000';
const jar = new Map();
async function call(path, options = {}) {
  const headers = { ...options.headers, Cookie: [...jar.values()].join('; ') };
  const response = await fetch(base + path, { ...options, headers, redirect: 'manual', signal: AbortSignal.timeout(120000) });
  for (const raw of response.headers.getSetCookie()) { const part = raw.split(';')[0]; jar.set(part.split('=')[0], part); }
  const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = {}; }
  return { status: response.status, data };
}
async function post(path, body) {
  return call(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body) });
}
function ok(result) { assert.equal(result.status, 200, JSON.stringify(result.data)); return result.data; }
(async () => {
  const csrf = ok(await call('/api/auth/csrf'));
  await call('/api/auth/callback/credentials', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrfToken: csrf.csrfToken, email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD, callbackUrl: base + '/dashboard' }) });
  assert.equal(ok(await call('/api/auth/session')).user.email, process.env.ADMIN_EMAIL);
  const status = ok(await call('/api/llm'));
  assert.equal(status.persistentHistory, true); assert.equal(status.ragEnabled, true);
  const documentId = randomUUID(); let published = false;
  const title = 'DEMONSTRAÇÃO — recepção fictícia Whatzap';
  const question = 'Neste teste fictício Whatzap, qual é o ponto de encontro da recepção e o código de conferência?';
  const content = (room, code) => `Este conteúdo é exclusivamente fictício para testar a base de conhecimento Whatzap. Não descreve uma clínica real nem um atendimento médico. No teste fictício Whatzap, o ponto de encontro da recepção é a ${room}. O código de conferência desse ponto de encontro é ${code}. São informações administrativas de demonstração, sem orientações de exame ou preparo.`;
  try {
    const first = ok(await post('/api/knowledge', { id: documentId, expectedVersion: 0, title, source: 'Teste automatizado com dados fictícios', content: content('Sala Aurora Demo', 'DEMO-A71'), approved: true }));
    published = true; assert.equal(first.version, 1);
    console.log('Publicação e embeddings v1: OK');
    const conversationId = randomUUID(); const requestId = randomUUID();
    const answer = ok(await post('/api/llm', { conversationId, requestId, message: question }));
    assert.ok(answer.sources.some(s => s.document_id === documentId && s.version === 1), 'Fonte v1 não recuperada');
    assert.match(answer.message.content, /Aurora|DEMO-A71/i);
    const saved = ok(await call('/api/conversations?id=' + conversationId));
    assert.equal(saved.messages.length, 2); assert.equal(saved.messages[1].content, answer.message.content);
    const replay = ok(await post('/api/llm', { conversationId, requestId, message: question }));
    assert.equal(replay.message.content, answer.message.content);
    assert.equal(ok(await call('/api/conversations?id=' + conversationId)).messages.length, 2);
    console.log('RAG, histórico e reenvio sem duplicação: OK');
    const updated = ok(await post('/api/knowledge', { id: documentId, expectedVersion: 1, title, source: 'Teste automatizado — conteúdo atualizado', content: content('Sala Horizonte Demo', 'DEMO-H52'), approved: true }));
    assert.equal(updated.version, 2);
    const next = ok(await post('/api/llm', { conversationId: randomUUID(), requestId: randomUUID(), message: question }));
    assert.ok(next.sources.some(s => s.document_id === documentId && s.version === 2));
    assert.ok(!next.sources.some(s => s.document_id === documentId && s.version === 1));
    assert.match(next.message.content, /Horizonte|DEMO-H52/i);
    assert.ok(!/Aurora|DEMO-A71/i.test(next.message.content));
    console.log('Atualização v2 e exclusão da versão antiga da busca: OK');
    console.log('Resposta v1:', answer.message.content);
    console.log('Resposta v2:', next.message.content);
  } finally {
    if (published) { ok(await call('/api/knowledge?id=' + documentId, { method: 'DELETE', headers: { Origin: base } })); console.log('Conteúdo fictício desativado; versões e conversas de demonstração preservadas.'); }
  }
  console.log('PASS: teste real OpenAI + Supabase + RAG + histórico + atualização de conteúdo.');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
