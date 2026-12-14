// ============================================================
// rag-eval.ts — FASE 1 BASELINE do RAG.
// Dataset rotulado (relevância por documento), métricas
// Recall@K / Precision@K / MRR / nDCG + latência, chunks e
// caminho de resposta (direto / LLM / fallback).
// Uso: npx tsx scripts/clinic/rag-eval.ts [--no-llm]
// ============================================================
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

import { embed, retrieveKnowledge, selectRelevantKnowledge, mergeKnowledgeSources, directPriceExcerptAnswer, directPriceAnswer, directConvenioAnswer, directPostExamAnswer, directKnowledgeAnswer, unsupportedKnowledgeFallback, type KnowledgeSource } from "../../src/lib/knowledge/rag";
import { rpc, clinicId } from "../../src/lib/supabase/store";
import { generateClinicReply } from "../../src/lib/llm/service";

import { CASES, DOC_KEYS, type Case, type DocKey } from "./rag-eval-data";

// ---------- Dataset rotulado (ver rag-eval-data.ts) ----------

// ---------- Métricas ----------
function gain(rel: number) { return rel > 0 ? 2 ** rel - 1 : 0; }
const log2 = (n: number) => Math.log2(n + 1);

function dcg(rels: number[]) { return rels.reduce((s, r, i) => s + gain(r) / log2(i + 1), 0); }
function ndcg(retrievedRels: number[], idealRels: number[], k: number) {
  const d = dcg(retrievedRels.slice(0, k));
  const idcg = dcg([...idealRels].sort((a, b) => b - a).slice(0, k));
  return idcg > 0 ? d / idcg : 0;
}

// rankedDocs: ids ordenados por relevância (dedup por documento).
// Relevância é por document_id: chaves de ouro que casam com vários
// documentos (ex.: dois "Orientações após exame") contam para cada um.
function metricsFor(rankedDocs: string[], docIndex: Map<string, DocKey>, gold: Case["gold"], k: number) {
  const relOf = (docId: string) => gold[docIndex.get(docId) ?? "" as DocKey] ?? 0;
  const retrieved = rankedDocs.slice(0, k);
  const retrievedRels = retrieved.map(relOf);
  // Ideal: cada chave de ouro é uma unidade de relevância (documentos
  // com o mesmo título/rótulo contam uma única vez).
  const idealRels = Object.values(gold).map(r => r ?? 0);
  const totalGain = idealRels.reduce((s, r) => s + gain(r), 0);
  const hitGain = retrievedRels.reduce((s, r) => s + gain(r), 0);
  const recall = totalGain ? hitGain / totalGain : (retrieved.length ? 0 : 1);
  const precision = retrieved.length ? retrievedRels.filter(r => r > 0).length / k : 0;
  const firstRel = retrievedRels.findIndex(r => r > 0);
  const mrr = firstRel >= 0 ? 1 / (firstRel + 1) : 0;
  const nd = ndcg(retrievedRels, idealRels, k);
  return { recall, precision, mrr, ndcg: nd, hit: firstRel >= 0 || !Object.keys(gold).length };
}

const pct = (n: number) => (n * 100).toFixed(1) + "%";

async function main() {
  const noLlm = process.argv.includes("--no-llm");
  // Catálogo de documentos ativos
  type Doc = { id: string; title: string };
  const docs = await rpc<Doc[]>("ai_list_documents", { p_clinic: clinicId() });
  const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
  const docIndex = new Map<string, DocKey>();
  for (const d of docs) {
    const t = norm(d.title);
    for (const key of DOC_KEYS) {
      const kn = norm(key === "DR ACÁCIO" ? "DR ACACIO" : key === "CONVÊNIO" ? "CONVENIO" : key === "ORIENTAÇÕES APÓS EXAME" ? "ORIENTACOES APOS EXAME" : key === "ENDEREÇO" ? "ENDERECO" : key);
      if (t.includes(kn)) { docIndex.set(d.id, key); break; }
    }
  }
  console.log(`Documentos mapeados: ${docIndex.size}/${docs.length}`);
  for (const d of docs) if (!docIndex.has(d.id)) console.log(`  ! sem rótulo: ${d.title}`);

  const results: Array<Record<string, unknown>> = [];
  const latencies: number[] = [];
  let llmCalls = 0;

  for (const c of CASES) {
    const t0 = Date.now();
    let raw: KnowledgeSource[] = [];
    let err = "";
    try {
      // p_limit=6 para medir K=4 e K=6 sem segunda chamada
      const [vector] = await embed([c.q]);
      raw = await rpc<KnowledgeSource[]>("ai_match_chunks", {
        p_clinic: clinicId(), p_embedding: JSON.stringify(vector), p_limit: 6,
      });
    } catch (e) { err = (e as Error).message; }
    const ms = Date.now() - t0;
    latencies.push(ms);

    // ranked docs dedup por unidade de relevância (rótulo/título) —
    // documentos duplicados com o mesmo título contam uma vez.
    const seen = new Set<string>();
    const rankedDocs: string[] = [];
    for (const s of raw) {
      const unit = docIndex.get(s.document_id) ?? s.document_id;
      if (!seen.has(unit)) { seen.add(unit); rankedDocs.push(s.document_id); }
    }

    const m4 = metricsFor(rankedDocs, docIndex, c.gold, 4);
    const m6 = metricsFor(rankedDocs, docIndex, c.gold, 6);
    const sel = selectRelevantKnowledge(c.q, raw.slice(0, 4), c.q);
    const direct = sel.length
      ? (directPriceExcerptAnswer(c.q, sel) ?? directPriceAnswer(c.q, sel)
        ?? directConvenioAnswer(c.q, sel) ?? directPostExamAnswer(c.q, sel)
        ?? directKnowledgeAnswer(c.q, sel))
      : null;

    let answerPath = err ? "ERRO" : direct ? "direto" : sel.length ? "LLM" : "fallback-sem-fontes";
    let answer = direct ? direct.slice(0, 140).replace(/\n/g, " ") : "";
    if (!direct && !err && !noLlm && sel.length) {
      try {
        llmCalls++;
        const merged = mergeKnowledgeSources(raw.slice(0, 4));
        const r = await generateClinicReply(
          [{ role: "user", content: c.q }], fetch,
          merged, { question: c.q, intentQuestion: c.q },
        );
        answer = r.message.content.slice(0, 140).replace(/\n/g, " ");
        answerPath = r.message.content === unsupportedKnowledgeFallback() ? "fallback-LLM" : "LLM";
      } catch (e) { answerPath = "LLM-ERRO"; answer = (e as Error).message.slice(0, 80); }
    }

    results.push({
      q: c.q, gold: c.gold, note: c.note ?? "", ms, chunks: raw.length,
      topSim: raw[0]?.similarity?.toFixed(3) ?? "-",
      docs: rankedDocs.map(id => docIndex.get(id) ?? "?").join(","),
      selN: sel.length, path: answerPath, answer,
      m4, m6,
    });

    console.log(`\nQ: ${c.q}${c.note ? `  [${c.note}]` : ""}`);
    console.log(`   gold: ${JSON.stringify(c.gold) || "∅"} | docs: ${rankedDocs.map(id => docIndex.get(id) ?? "?").join(" | ") || "nenhum"}`);
    console.log(`   R@4=${m4.recall.toFixed(2)} P@4=${m4.precision.toFixed(2)} MRR=${m4.mrr.toFixed(2)} nDCG@4=${m4.ndcg.toFixed(2)} | chunks=${raw.length} top=${raw[0]?.similarity?.toFixed(3) ?? "-"} sel=${sel.length} ${ms}ms → ${answerPath}`);
    if (answer) console.log(`   resp: ${answer}`);
    await new Promise(r => setTimeout(r, 150));
  }

  // ---------- Agregados ----------
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
  const sorted = [...latencies].sort((a, b) => a - b);
  const p = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const withGold = results.filter(r => Object.keys(r.gold as object).length > 0);
  const noGold = results.filter(r => !Object.keys(r.gold as object).length);

  const sum = (f: (m: any) => number, list: typeof results, which: "m4" | "m6") =>
    avg(list.map(r => f((r as any)[which])));

  console.log(`\n${"=".repeat(70)}\nBASELINE — pipeline atual (vector search puro, top-4/RPC, merge≤6)\n${"=".repeat(70)}`);
  console.log(`Perguntas: ${results.length} (${withGold.length} com ouro, ${noGold.length} sem ouro)`);
  console.log(`\n--- Com relevância rotulada (n=${withGold.length}) ---`);
  console.log(`Recall@4:   ${pct(sum(m => m.recall, withGold, "m4"))}`);
  console.log(`Recall@6:   ${pct(sum(m => m.recall, withGold, "m6"))}`);
  console.log(`Precision@4:${pct(sum(m => m.precision, withGold, "m4"))}`);
  console.log(`MRR:        ${sum(m => m.mrr, withGold, "m4").toFixed(3)}`);
  console.log(`nDCG@4:     ${sum(m => m.ndcg, withGold, "m4").toFixed(3)}`);
  console.log(`nDCG@6:     ${sum(m => m.ndcg, withGold, "m6").toFixed(3)}`);
  console.log(`Hit@4 (≥1 relevante): ${pct(withGold.filter(r => (r.m4 as any).hit).length / withGold.length)}`);
  console.log(`\n--- Sem ouro (n=${noGold.length}) — recuperação indevida ---`);
  for (const r of noGold) console.log(`  "${r.q}" → chunks=${r.chunks} top=${r.topSim} docs=${r.docs || "∅"}`);
  console.log(`\n--- Latência de retrieval (embed+RPC) ---`);
  console.log(`média=${avg(latencies).toFixed(0)}ms p50=${p(0.5)}ms p95=${p(0.95)}ms max=${sorted.at(-1)}ms`);
  console.log(`\n--- Caminho de resposta ---`);
  const paths: Record<string, number> = {};
  for (const r of results) paths[r.path as string] = (paths[r.path as string] ?? 0) + 1;
  for (const [k, v] of Object.entries(paths).sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${v}`);
  console.log(`Chamadas LLM: ${llmCalls}`);

  // piores casos
  console.log(`\n--- Piores Recall@4 ---`);
  [...withGold].sort((a, b) => (a.m4 as any).recall - (b.m4 as any).recall).slice(0, 8)
    .forEach(r => console.log(`  R=${(r.m4 as any).recall.toFixed(2)} "${r.q}" → ${r.docs || "∅"} gold=${JSON.stringify(r.gold)}`));
}
main().catch(e => { console.error("ERRO:", e); process.exit(1); });
