import { test } from "node:test";
import assert from "node:assert/strict";
import { splitDocument, embed, hasValidKnowledgeCitations, knowledgeInstructions, retrieveKnowledge, selectRelevantKnowledge, unsupportedKnowledgeFallback } from "../../src/lib/knowledge/rag";
import { contextForReply } from "../../src/lib/supabase/conversations";
import { store, storeConfigured, StoreError } from "../../src/lib/supabase/store";

test("RAG and storage contracts without external requests", async t => {
  const original = { ...process.env }; t.after(() => { process.env = original; });
  process.env.SUPABASE_URL = "https://demo-project.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.CLINIC_TENANT_ID = "demo";
  process.env.OPENAI_API_KEY = "test-key-not-real";
  await t.test("missing configuration fails closed", async () => {
    delete process.env.SUPABASE_SECRET_KEY;
    assert.equal(storeConfigured(), false);
    await assert.rejects(store("ai_messages", {}, async () => { throw new Error("Must not call"); }), StoreError);
    process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  });
  await t.test("server keys stay in request headers and unsupported hosts are rejected", async () => {
    await store("ai_documents?limit=0", {}, async (url, init) => {
      assert.match(String(url), /^https:\/\/demo-project.supabase.co\/rest\/v1\/ai_documents/);
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("apikey"), "sb_secret_test"); assert.equal(headers.has("Authorization"), false);
      return Response.json([]);
    });
    process.env.SUPABASE_URL = "https://untrusted.example";
    await assert.rejects(store("ai_documents", {}, async () => Response.json([])), StoreError);
    process.env.SUPABASE_URL = "https://demo-project.supabase.co";
  });
  await t.test("concurrent modification returns conflict instead of silently overwriting", async () => {
    await assert.rejects(store("rpc/test", {}, async () => Response.json({ code: "40001", message: "private details" }, { status: 500 })), (e: unknown) => e instanceof StoreError && e.status === 409 && !e.message.includes("private details"));
  });
  await t.test("chunking preserves coverage and bounded size with overlap", () => {
    const text = "abcde".repeat(1000); const parts = splitDocument(text);
    assert.ok(parts.every(p => p.length <= 1200));
    assert.equal(parts[0].slice(-200), parts[1].slice(0, 200));
    assert.equal(parts[parts.length - 1].slice(-100), text.slice(-100));
    assert.deepEqual(splitDocument("  "), []);
  });
  await t.test("embeddings use the fixed model and dimension and reject invalid vectors", async () => {
    const vectors = await embed(["conteúdo"], async (_, init) => {
      const body = JSON.parse(init!.body as string);
      assert.equal(body.model, "text-embedding-3-small"); assert.equal(body.dimensions, 1536);
      return Response.json({ data: [{ index: 0, embedding: Array(1536).fill(0.1) }] });
    });
    assert.equal(vectors[0].length, 1536);
    await assert.rejects(embed(["conteúdo"], async () => Response.json({ data: [{ index: 0, embedding: [1] }] })), StoreError);
  });
  await t.test("UTF-8 Portuguese question survives JSON serialization exactly", () => {
    const question = "Quais orientações aprovadas existem para o preparo da colonoscopia?";
    const serialized = JSON.stringify({ question });
    const roundTrip = JSON.parse(Buffer.from(serialized, "utf8").toString("utf8")) as { question: string };
    assert.equal(roundTrip.question, question);
    assert.ok(roundTrip.question.includes("orientações"));
  });
  await t.test("retrieval uses one clinic-scoped, bounded read-only vector RPC", async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: URL; method: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      calls.push({ url, method: init?.method || "GET", body: JSON.parse(String(init?.body)) });
      if (url.hostname === "api.openai.com") {
        const request = calls.at(-1)!;
        assert.equal(url.pathname, "/v1/embeddings");
        assert.equal(request.body.model, "text-embedding-3-small");
        assert.deepEqual(request.body.input, ["Quais orientações aprovadas existem para o preparo da colonoscopia?"]);
        return Response.json({ data: [{ index: 0, embedding: Array(1536).fill(0.1) }] });
      }
      assert.equal(url.hostname, "demo-project.supabase.co");
      assert.equal(url.pathname, "/rest/v1/rpc/ai_match_chunks");
      assert.equal(init?.method, "POST");
      assert.equal((JSON.parse(String(init?.body)) as Record<string, unknown>).p_clinic, "demo");
      assert.equal((JSON.parse(String(init?.body)) as Record<string, unknown>).p_limit, 4);
      return Response.json([{
        document_id: "approved-current",
        version: 3,
        title: "Orientação aprovada",
        source: "Manual revisado",
        content: "Trecho de teste sobre preparo.",
        similarity: 0.8,
      }]);
    };
    try {
      const sources = await retrieveKnowledge("Quais orientações aprovadas existem para o preparo da colonoscopia?");
      assert.equal(sources.length, 1);
      assert.equal(sources[0].version, 3);
      assert.equal(calls.length, 2);
      assert.deepEqual(calls.map(call => call.url.pathname), ["/v1/embeddings", "/rest/v1/rpc/ai_match_chunks"]);
    } finally { globalThis.fetch = originalFetch; }
  });
  await t.test("Supabase retrieval failure stops without a write or second query", async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async (input, init) => {
      calls++;
      const url = new URL(String(input));
      if (url.hostname === "api.openai.com") return Response.json({ data: [{ index: 0, embedding: Array(1536).fill(0.1) }] });
      assert.equal(url.pathname, "/rest/v1/rpc/ai_match_chunks");
      assert.equal(init?.method, "POST");
      return Response.json({ message: "private database detail" }, { status: 500 });
    };
    try {
      await assert.rejects(retrieveKnowledge("Pergunta sintética"), (error: unknown) => error instanceof StoreError && !error.message.includes("private database detail"));
      assert.equal(calls, 2);
    } finally { globalThis.fetch = originalFetch; }
  });
  await t.test("embedding quota errors fail without retry", async () => {
    let calls = 0;
    await assert.rejects(embed(["consulta"], async () => {
      calls++;
      return Response.json({ error: { code: "insufficient_quota", type: "billing_error" } }, { status: 429 });
    }), (error: unknown) => error instanceof StoreError && error.status === 429 && /cota/.test(error.message));
    assert.equal(calls, 1);
  });
  await t.test("transient embedding rate limits honor Retry-After and retry once", async () => {
    let calls = 0;
    const vectors = await embed(["consulta"], async () => {
      calls++;
      if (calls === 1) return Response.json({ error: { code: "rate_limit_exceeded", type: "rate_limit_error" } }, { status: 429, headers: { "Retry-After": "0" } });
      return Response.json({ data: [{ index: 0, embedding: Array(1536).fill(0.2) }] });
    });
    assert.equal(calls, 2);
    assert.equal(vectors[0].length, 1536);
  });
  await t.test("embedding rate-limit retry is bounded", async () => {
    let calls = 0;
    await assert.rejects(embed(["consulta"], async () => {
      calls++;
      return Response.json({ error: { code: "rate_limit_exceeded", type: "rate_limit_error" } }, { status: 429, headers: { "Retry-After": "0" } });
    }), (error: unknown) => error instanceof StoreError && error.status === 429);
    assert.equal(calls, 2);
  });
  await t.test("context is bounded in complete turns and preserves latest question", () => {
    const history = Array.from({ length: 100 }, (_, i) => ({ role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant", content: "x".repeat(2000) }));
    const context = contextForReply(history, "pergunta atual");
    assert.ok(context.length <= 23); assert.equal(context[0].role, "user");
    assert.ok(context.reduce((n, m) => n + m.content.length, 0) <= 24000);
    assert.equal(context.at(-1)?.content, "pergunta atual");
    assert.match(knowledgeInstructions([]), /Não invente/);
  });
  await t.test("approved excerpts are numbered, restricted and citation policy is explicit", () => {
    const sources = [
      { document_id: "approved-a", version: 1, title: "Fonte A", source: "Revisão", content: "Conteúdo sobre jejum e colonoscopia A", similarity: 0.8 },
      { document_id: "approved-b", version: 2, title: "Fonte B", source: "Revisão", content: "Conteúdo sobre jejum e colonoscopia A", similarity: 0.7 },
    ];
    const instructions = knowledgeInstructions(sources);
    assert.match(instructions, /"referencia":1/);
    assert.match(instructions, /"referencia":2/);
    assert.match(instructions, /reproduza o texto completo de um único trecho/);
    assert.match(instructions, /não torna verdadeira/);
    assert.equal(hasValidKnowledgeCitations("Conteúdo sobre jejum e colonoscopia A [1].", sources, "orientações sobre jejum da clínica"), true);
    assert.equal(hasValidKnowledgeCitations("Conteúdo sobre jejum e colonoscopia A [1] [2].", sources, "orientações sobre jejum da clínica"), true);
    assert.equal(hasValidKnowledgeCitations("Use a orientação indicada [1].", sources, "orientações sobre jejum da clínica"), false);
    assert.equal(hasValidKnowledgeCitations("Use a orientação indicada [3].", sources, "orientações sobre jejum da clínica"), false);
    assert.equal(hasValidKnowledgeCitations("Use a orientação indicada [1] no começo.", sources, "orientações sobre jejum da clínica"), false);
    assert.equal(hasValidKnowledgeCitations("O documento recomenda preparo.", sources, "orientações sobre jejum da clínica"), false);
    assert.equal(hasValidKnowledgeCitations("Prepare-se conforme [1]. Isso confirma o exame.", sources, "orientações sobre jejum da clínica"), false);
    assert.equal(hasValidKnowledgeCitations("O documento relata endereço [1].", sources, "endereço da clínica"), false);
    assert.equal(hasValidKnowledgeCitations("Faça jejum por oito horas [1].", sources, "preparo de colonoscopia"), false);
    assert.match(unsupportedKnowledgeFallback(), /recepção precisa verificar/);
    assert.match(knowledgeInstructions([]), /Encaminhe ao atendente/);
  });
  await t.test("temporal RAG relevance distinguishes pre-procedure preparation from post-procedure care", () => {
    const before = { document_id: "before", version: 1, title: "Preparo para colonoscopia", source: "Manual aprovado", content: "Na véspera da colonoscopia, siga a dieta indicada e faça jejum antes do exame.", similarity: 0.8 };
    const after = { document_id: "after", version: 1, title: "Cuidados após colonoscopia", source: "Manual aprovado", content: "Após a colonoscopia, ao chegar em casa, inicie dieta leve e retome a medicação habitual.", similarity: 0.9 };
    const mixed = { document_id: "mixed", version: 1, title: "Colonoscopia", source: "Manual aprovado", content: "Antes da colonoscopia, siga o preparo indicado. Após o exame, retome a alimentação gradualmente.", similarity: 0.7 };
    const irrelevant = { document_id: "irrelevant", version: 1, title: "Colonoscopia", source: "Manual aprovado", content: "A colonoscopia é um exame realizado pela equipe da clínica.", similarity: 0.6 };
    const question = "Quais orientações aprovadas existem para o preparo da colonoscopia?";
    assert.deepEqual(selectRelevantKnowledge(question, [before, after, mixed, irrelevant]).map(source => source.document_id), ["before", "mixed"]);
    assert.deepEqual(selectRelevantKnowledge("Quais cuidados após a colonoscopia?", [before, after, mixed, irrelevant]).map(source => source.document_id), ["after", "mixed"]);
    assert.deepEqual(selectRelevantKnowledge(question, [after]), []);
    assert.deepEqual(selectRelevantKnowledge(question, []), []);
    assert.deepEqual(selectRelevantKnowledge("Quais orientações aprovadas existem para o preparo da colonoscopia?", [before]).map(source => source.document_id), ["before"]);
  });
  await t.test("only the fixed human handoff is exempt from source matching", () => {
    const sources = [{ document_id: "approved-a", version: 1, title: "Fonte A", source: "Revisão", content: "Conteúdo sobre jejum e colonoscopia A", similarity: 0.8 }];
    const handoff = "As orientações específicas para o preparo da colonoscopia não foram fornecidas nas fontes disponíveis. Para informações detalhadas sobre o preparo, seria necessário entrar em contato com a recepção da clínica. Posso ajudar com mais alguma informação?";
    assert.equal(hasValidKnowledgeCitations(handoff, sources, "preparo da colonoscopia"), false);
    assert.equal(hasValidKnowledgeCitations("Não consegui confirmar essa informação nas fontes aprovadas. A recepção precisa verificar; solicite atendimento humano para essa dúvida.", [], "preparo da colonoscopia"), true);
    assert.equal(hasValidKnowledgeCitations("Faça jejum por oito horas antes da colonoscopia.", sources, "preparo da colonoscopia"), false);
    assert.equal(hasValidKnowledgeCitations("Não encontrei essa informação nas fontes aprovadas. A recepção precisa verificar, mas tome oito horas de jejum.", sources, "preparo da colonoscopia"), false);
  });
});
