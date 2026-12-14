// ============================================================
// rag-eval-hybrid.ts — FASE 2: avaliação offline do Hybrid Search
// (vector + FTS lexical + pg_trgm) com RRF, sem alterar o banco.
// Replica localmente o que a RPC ai_match_chunks_hybrid fará em SQL.
// Uso: npx tsx scripts/clinic/rag-eval-hybrid.ts
// ============================================================
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

import { embed } from "../../src/lib/knowledge/rag";
import { store, rpc, clinicId } from "../../src/lib/supabase/store";
import { CASES, DOC_KEYS, type Case, type DocKey } from "./rag-eval-data";

type Doc = { id: string; current_version: number; active: boolean; title: string };
type ChunkRow = { document_id: string; version: number; position: number; content: string; embedding: string };
type Chunk = {
  id: string; document_id: string; docKey: DocKey | null;
  vec: number[]; terms: Map<string, number>; compact: string;
  trigrams: Set<string>; tokens: Array<{ tris: Set<string> }>;
};

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const STOPWORDS = new Set((
  "a o e ou de do da dos das em no na nos nas num numa um uma uns umas para por com sem sob sobre entre ate apos antes depois durante " +
  "que se ao aos nem ja mais muito pouco todo toda todos todas outro outra outros outras mesmo mesma cada qual quais quanto quanta quantos " +
  "onde quando quem como porque pode posso podemos voce voces vc ele ela nos eles elas me te lhe vos meu minha meus minhas seu sua seus suas " +
  "nosso nossa nosso nossas dele dela deste desta desse dessa neste nesta nesse nessa aquele aquela aquilo isto esse essa isso " +
  "ser ter foi sao esta estao sera seria ha tem tinham fazem faz feito vai vou iremos irei deve devem " +
  "nao sim tambem ainda so apenas tudo bem aqui ali la ai olá ola por favor obrigado obrigada gentileza " +
  "quero queria gostaria preciso precisa precisamos digam diga fala fale explique explicar informa informar lista listar " +
  "marca marcar agendar agenda horario horarios valor preco custa custam custo cobra cobram atende atendem aceita aceitam " +
  "realiza realizam oferece oferecem funciona funcionam abre abrem fecha fecham"
).split(/\s+/).filter(Boolean));

function tokens(s: string): string[] {
  return norm(s).match(/[a-z0-9]{2,}/g) ?? [];
}
function contentTerms(s: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of tokens(s)) {
    if (!STOPWORDS.has(t)) m.set(t, (m.get(t) ?? 0) + 1);
  }
  return m;
}
function queryTerms(s: string): string[] {
  return [...new Set(tokens(s).filter(t => t.length >= 2 && !STOPWORDS.has(t)))];
}
function termHit(qt: string, dt: string): boolean {
  return qt === dt || (qt.length >= 4 && dt.startsWith(qt)) || (dt.length >= 4 && qt.startsWith(dt));
}

// FTS aproximado (ts_rank-like): cobertura IDF dos termos da query +
// bônus de bigrama adjacente + leve peso de frequência no documento.
// idf = log(N/df) — termos presentes em quase todos os chunks
// ("exame", "clínica") deixam de dominar a perna lexical.
function lexicalScore(qTerms: string[], qBigrams: Set<string>, chunk: Chunk, idf: Map<string, number>, nChunks: number): number {
  if (!qTerms.length) return 0;
  const docTerms = [...chunk.terms.keys()];
  let matched = 0, freq = 0, qWeight = 0, mWeight = 0;
  for (const qt of qTerms) {
    const w = idf.get(qt) ?? Math.log(nChunks + 1);
    qWeight += w;
    for (const dt of docTerms) {
      if (termHit(qt, dt)) { matched++; mWeight += w; freq += chunk.terms.get(dt) ?? 1; break; }
    }
  }
  if (!matched) return 0;
  const coverage = mWeight / qWeight;
  const phraseBonus = qBigrams.size
    ? [...qBigrams].filter(b => chunk.compact.includes(b)).length / qBigrams.size
    : 0;
  return coverage * (1 + Math.min(freq, 10) * 0.02) + phraseBonus * 0.25;
}

// ---------- Trigramas (aproximação pg_trgm) ----------
function trigramsOf(s: string): Set<string> {
  const padded = `  ${norm(s).replace(/[^a-z0-9]+/g, " ").trim()} `;
  const grams = new Set<string>();
  for (let i = 0; i + 3 <= padded.length; i++) grams.add(padded.slice(i, i + 3));
  return grams;
}
function triSim(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter++;
  return inter / (a.size + b.size - inter);
}
// word_similarity: máximo entre similaridade global, melhor token do
// documento e melhor par token×token (captura typos tipo "mnometria").
function trigramScore(qTris: Set<string>, qTokTris: Array<{ tris: Set<string> }>, chunk: Chunk): number {
  const full = triSim(qTris, chunk.trigrams);
  let bestToken = 0, bestPair = 0;
  for (const dt of chunk.tokens) {
    const s = triSim(qTris, dt.tris);
    if (s > bestToken) bestToken = s;
    for (const qt of qTokTris) {
      const p = triSim(qt.tris, dt.tris);
      if (p > bestPair) bestPair = p;
    }
  }
  return Math.max(full, bestToken * 0.8, bestPair * 0.9);
}

// ---------- RRF ----------
const RRF_K = 60;
function fuseToChunks(rankings: Array<{ list: Array<{ idx: number }>; weight: number }>, n: number): Array<{ idx: number; score: number }> {
  const score = new Map<number, number>();
  for (const { list, weight } of rankings) {
    list.forEach(({ idx }, rank) => score.set(idx, (score.get(idx) ?? 0) + weight / (RRF_K + rank + 1)));
  }
  return [...score.entries()].map(([idx, s]) => ({ idx, score: s })).sort((a, b) => b.score - a.score).slice(0, n);
}

// ---------- Métricas (idênticas ao baseline) ----------
function gain(rel: number) { return rel > 0 ? 2 ** rel - 1 : 0; }
const log2 = (n: number) => Math.log2(n + 1);
function dcg(rels: number[]) { return rels.reduce((s, r, i) => s + gain(r) / log2(i + 1), 0); }
function ndcg(retrievedRels: number[], idealRels: number[], k: number) {
  const d = dcg(retrievedRels.slice(0, k));
  const idcg = dcg([...idealRels].sort((a, b) => b - a).slice(0, k));
  return idcg > 0 ? d / idcg : 0;
}
function metricsFor(rankedKeys: (DocKey | null)[], gold: Case["gold"], k: number) {
  const relOf = (key: DocKey | null) => (key ? gold[key] ?? 0 : 0);
  const retrievedRels = rankedKeys.slice(0, k).map(relOf);
  const idealRels = Object.values(gold).map(r => r ?? 0);
  const totalGain = idealRels.reduce((s, r) => s + gain(r), 0);
  const hitGain = retrievedRels.reduce((s, r) => s + gain(r), 0);
  const recall = totalGain ? hitGain / totalGain : (rankedKeys.slice(0, k).length ? 0 : 1);
  const precision = rankedKeys.length ? retrievedRels.filter(r => r > 0).length / k : 0;
  const firstRel = retrievedRels.findIndex(r => r > 0);
  return {
    recall, precision,
    mrr: firstRel >= 0 ? 1 / (firstRel + 1) : 0,
    ndcg: ndcg(retrievedRels, idealRels, k),
    hit: firstRel >= 0 || !Object.keys(gold).length,
  };
}
const pct = (n: number) => (n * 100).toFixed(1) + "%";
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);

function dedupKeys(chunks: Chunk[]): (DocKey | null)[] {
  const seen = new Set<string>();
  const out: (DocKey | null)[] = [];
  for (const ch of chunks) {
    const unit = ch.docKey ?? ch.id;
    if (!seen.has(unit)) { seen.add(unit); out.push(ch.docKey); }
  }
  return out;
}

async function main() {
  const docs = await rpc<Doc[]>("ai_list_documents", { p_clinic: clinicId() });
  const active = docs.filter(d => d.active !== false);
  const ids = active.map(d => d.id).join(",");
  const rows = await store<ChunkRow[]>(
    `ai_chunks?document_id=in.(${ids})&select=document_id,version,position,content,embedding&limit=2000`,
    { method: "GET" },
  );
  const docByIdVer = new Map(active.map(d => [`${d.id}:${d.current_version}`, d]));
  const keyForTitle = (title: string): DocKey | null => {
    const t = norm(title).replace(/\s+/g, " ").trim();
    const alias = (k: DocKey) => norm(k === "DR ACÁCIO" ? "DR ACACIO" : k === "CONVÊNIO" ? "CONVENIO" : k === "ORIENTAÇÕES APÓS EXAME" ? "ORIENTACOES APOS EXAME" : k === "ENDEREÇO" ? "ENDERECO" : k).replace(/\s+/g, " ").trim();
    for (const key of DOC_KEYS) if (t.includes(alias(key))) return key;
    return null;
  };

  const chunks: Chunk[] = [];
  for (const r of rows) {
    const d = docByIdVer.get(`${r.document_id}:${r.version}`);
    if (!d) continue;
    let vec: number[] = [];
    try { vec = JSON.parse(r.embedding); } catch { continue; }
    if (!Array.isArray(vec) || vec.length !== 1536) continue;
    const text = `${d.title}\n${r.content}`;
    chunks.push({
      id: `${r.document_id}:${r.version}:${r.position}`,
      document_id: r.document_id, docKey: keyForTitle(d.title),
      vec, terms: contentTerms(text),
      compact: norm(text).replace(/[^a-z0-9]+/g, ""),
      trigrams: trigramsOf(text),
      tokens: [...new Set(tokens(text))].map(t => ({ tris: trigramsOf(t) })),
    });
  }
  console.log(`Chunks carregados: ${chunks.length} (docs ativos: ${active.length})\n`);

  // DF/IDF sobre os chunks — termos em muitos documentos valem menos.
  const df = new Map<string, number>();
  for (const ch of chunks) for (const t of ch.terms.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const idf = new Map<string, number>();
  for (const [t, d] of df) idf.set(t, Math.log((chunks.length + 1) / (d + 0.5)));

  const results: Array<Record<string, unknown>> = [];
  const lat: number[] = [];

  for (const cs of CASES) {
    const t0 = Date.now();
    const [qvec] = await embed([cs.q]);
    lat.push(Date.now() - t0);

    // Perna vetorial — cosseno (mesma matemática do operador <=>)
    const vecRanked = chunks.map((ch, idx) => {
      let dot = 0, na = 0, nb = 0;
      for (let i = 0; i < 1536; i++) { dot += qvec[i] * ch.vec[i]; na += qvec[i] * qvec[i]; nb += ch.vec[i] * ch.vec[i]; }
      return { idx, sim: na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0 };
    }).sort((a, b) => b.sim - a.sim);

    // Pernas lexicais
    const qT = queryTerms(cs.q);
    const qBigrams = new Set<string>();
    for (let i = 0; i + 1 < qT.length; i++) qBigrams.add(qT[i] + qT[i + 1]);
    const lexRanked = chunks.map((ch, idx) => ({ idx, score: lexicalScore(qT, qBigrams, ch, idf, chunks.length) }))
      .filter(x => x.score > 0).sort((a, b) => b.score - a.score);
    const qTris = trigramsOf(cs.q);
    const qTokTris = qT.map(t => ({ tris: trigramsOf(t) }));
    const triRanked = chunks.map((ch, idx) => ({ idx, score: trigramScore(qTris, qTokTris, ch) }))
      .filter(x => x.score >= 0.25).sort((a, b) => b.score - a.score);

    // Baseline vetorial — threshold 0.35 como ai_match_chunks
    const vecKeys = dedupKeys(vecRanked.filter(x => x.sim >= 0.35).slice(0, 6).map(x => chunks[x.idx]));
    const mVec4 = metricsFor(vecKeys, cs.gold, 4);
    const mVec6 = metricsFor(vecKeys, cs.gold, 6);

    // Hybrid RRF — top20 de cada perna; HYB = pesos iguais,
    // HYBW = vetorial dominante (1.0) + lexicais (0.6)
    const legs = [
      { list: vecRanked.slice(0, 20).map(x => ({ idx: x.idx })), weight: 1 },
      { list: lexRanked.slice(0, 20).map(x => ({ idx: x.idx })), weight: 1 },
      { list: triRanked.slice(0, 20).map(x => ({ idx: x.idx })), weight: 1 },
    ];
    const legsW = [
      { list: vecRanked.slice(0, 20).map(x => ({ idx: x.idx })), weight: 1 },
      { list: lexRanked.slice(0, 20).map(x => ({ idx: x.idx })), weight: 0.6 },
      { list: triRanked.slice(0, 20).map(x => ({ idx: x.idx })), weight: 0.6 },
    ];
    // HYB2: vetorial ainda mais dominante — lexical/trgm só desempata
    const legs2 = [
      { list: vecRanked.slice(0, 20).map(x => ({ idx: x.idx })), weight: 1.6 },
      { list: lexRanked.slice(0, 20).map(x => ({ idx: x.idx })), weight: 0.4 },
      { list: triRanked.slice(0, 20).map(x => ({ idx: x.idx })), weight: 0.4 },
    ];
    // HYB3 "vector-first": mantém a ordem vetorial (≥0.35) e só usa as
    // pernas lexicais para resgatar chunks que o vetor não trouxe —
    // lexical nunca reordena o que o vetor já ranqueou bem.
    const vecPrimary = vecRanked.filter(x => x.sim >= 0.35).slice(0, 6);
    const rescueScore = new Map<number, number>();
    for (const x of lexRanked.slice(0, 20)) rescueScore.set(x.idx, (rescueScore.get(x.idx) ?? 0) + x.score);
    for (const x of triRanked.slice(0, 20)) rescueScore.set(x.idx, (rescueScore.get(x.idx) ?? 0) + x.score * 2);
    const rescue = [...rescueScore.entries()]
      .filter(([idx]) => !vecPrimary.some(v => v.idx === idx))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([idx]) => ({ idx }));
    const hyb3Ranked = [...vecPrimary, ...rescue];
    const hyb3Keys = dedupKeys(hyb3Ranked.map(x => chunks[x.idx]));
    const m34 = metricsFor(hyb3Keys, cs.gold, 4);
    const m36 = metricsFor(hyb3Keys, cs.gold, 6);

    const hybKeys = dedupKeys(fuseToChunks(legs, 12).map(x => chunks[x.idx]));
    const hybWKeys = dedupKeys(fuseToChunks(legsW, 12).map(x => chunks[x.idx]));
    const hyb2Keys = dedupKeys(fuseToChunks(legs2, 12).map(x => chunks[x.idx]));
    const mHyb4 = metricsFor(hybKeys, cs.gold, 4);
    const mHyb6 = metricsFor(hybKeys, cs.gold, 6);
    const mW4 = metricsFor(hybWKeys, cs.gold, 4);
    const mW6 = metricsFor(hybWKeys, cs.gold, 6);
    const m24 = metricsFor(hyb2Keys, cs.gold, 4);
    const m26 = metricsFor(hyb2Keys, cs.gold, 6);

    results.push({ q: cs.q, gold: cs.gold, note: cs.note ?? "", vecKeys, hybKeys, hybWKeys, hyb2Keys, hyb3Keys, mVec4, mVec6, mHyb4, mHyb6, mW4, mW6, m24, m26, m34, m36 });
    console.log(`${cs.q}${cs.note ? `  [${cs.note}]` : ""}`);
    console.log(`  VETOR @4 R=${mVec4.recall.toFixed(2)} P=${mVec4.precision.toFixed(2)} MRR=${mVec4.mrr.toFixed(2)} nDCG=${mVec4.ndcg.toFixed(2)} | ${vecKeys.join(",") || "∅"}`);
    console.log(`  HYB  @4 R=${mHyb4.recall.toFixed(2)} P=${mHyb4.precision.toFixed(2)} MRR=${mHyb4.mrr.toFixed(2)} nDCG=${mHyb4.ndcg.toFixed(2)} | ${hybKeys.join(",") || "∅"}`);
    console.log(`  HYBW @4 R=${mW4.recall.toFixed(2)} P=${mW4.precision.toFixed(2)} MRR=${mW4.mrr.toFixed(2)} nDCG=${mW4.ndcg.toFixed(2)} | ${hybWKeys.join(",") || "∅"}`);
    console.log(`  HYB2 @4 R=${m24.recall.toFixed(2)} P=${m24.precision.toFixed(2)} MRR=${m24.mrr.toFixed(2)} nDCG=${m24.ndcg.toFixed(2)} | ${hyb2Keys.join(",") || "∅"}`);
    console.log(`  HYB3 @4 R=${m34.recall.toFixed(2)} P=${m34.precision.toFixed(2)} MRR=${m34.mrr.toFixed(2)} nDCG=${m34.ndcg.toFixed(2)} | ${hyb3Keys.join(",") || "∅"}`);
    await new Promise(r => setTimeout(r, 120));
  }

  // ---------- Agregados ----------
  const withGold = results.filter(r => Object.keys(r.gold as object).length > 0);
  const noGold = results.filter(r => !Object.keys(r.gold as object).length);
  const sum = (f: (m: any) => number, list: typeof results, which: string) =>
    avg(list.map(r => f((r as any)[which])));
  const row = (name: string, f: (m: any) => number) =>
    console.log(`${name.padEnd(18)} VETOR@4 ${pct(sum(f, withGold, "mVec4"))}  HYB@4 ${pct(sum(f, withGold, "mHyb4"))}  HYBW@4 ${pct(sum(f, withGold, "mW4"))}  HYB2@4 ${pct(sum(f, withGold, "m24"))}  HYB3@4 ${pct(sum(f, withGold, "m34"))}  |  VETOR@6 ${pct(sum(f, withGold, "mVec6"))}  HYB@6 ${pct(sum(f, withGold, "mHyb6"))}  HYBW@6 ${pct(sum(f, withGold, "mW6"))}  HYB2@6 ${pct(sum(f, withGold, "m26"))}  HYB3@6 ${pct(sum(f, withGold, "m36"))}`);

  console.log(`\n${"=".repeat(74)}\nCOMPARATIVO — vetorial puro vs hybrid RRF (vector + FTS lexical + trgm)\n${"=".repeat(74)}`);
  console.log(`Perguntas: ${results.length} (${withGold.length} com ouro, ${noGold.length} sem ouro)\n`);
  console.log(`--- Com relevância rotulada (n=${withGold.length}) ---`);
  row("Recall", m => m.recall);
  row("Precision", m => m.precision);
  row("MRR", m => m.mrr);
  row("nDCG", m => m.ndcg);
  const hitV = withGold.filter(r => (r.mVec4 as any).hit).length / withGold.length;
  const hitH = withGold.filter(r => (r.mHyb4 as any).hit).length / withGold.length;
  const hitW = withGold.filter(r => (r.mW4 as any).hit).length / withGold.length;
  const hit2 = withGold.filter(r => (r.m24 as any).hit).length / withGold.length;
  const hit3 = withGold.filter(r => (r.m34 as any).hit).length / withGold.length;
  console.log(`Hit@4               VETOR ${pct(hitV)}  HYB ${pct(hitH)}  HYBW ${pct(hitW)}  HYB2 ${pct(hit2)}  HYB3 ${pct(hit3)}`);

  console.log(`\n--- Ganhos do HYBW vs VETOR (nDCG@4 +>0.01) ---`);
  for (const r of withGold.filter(r => (r.mW4 as any).ndcg > (r.mVec4 as any).ndcg + 0.01)) {
    console.log(`  "${r.q}" nDCG ${((r.mVec4 as any).ndcg).toFixed(2)}→${((r.mW4 as any).ndcg).toFixed(2)}`);
  }
  console.log(`\n--- Perdas do HYBW vs VETOR (nDCG@4 -<0.01) ---`);
  for (const r of withGold.filter(r => (r.mW4 as any).ndcg < (r.mVec4 as any).ndcg - 0.01)) {
    console.log(`  "${r.q}" nDCG ${((r.mVec4 as any).ndcg).toFixed(2)}→${((r.mW4 as any).ndcg).toFixed(2)}  V:[${(r.vecKeys as any[]).join(",")}] H:[${(r.hybWKeys as any[]).join(",")}]`);
  }
  console.log(`\n--- Sem ouro: top docs recuperados ---`);
  for (const r of noGold) console.log(`  "${r.q}" V:[${(r.vecKeys as any[]).join(",")}] H:[${(r.hybKeys as any[]).join(",")}]`);
  console.log(`\nLatência embed+fetch: média=${avg(lat).toFixed(0)}ms (scoring lexical/trgm local; em SQL ~+5-15ms)`);
}

main().catch(e => { console.error("ERRO:", e); process.exit(1); });
