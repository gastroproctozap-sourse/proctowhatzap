import { test } from "node:test";
import assert from "node:assert/strict";
import {
  INACTIVITY_WARN_AFTER_MS,
  INACTIVITY_CLOSE_AFTER_MS,
  INACTIVITY_WARN_ECHO_WINDOW_MS,
  MEDIA_INACTIVITY_WARN,
  MEDIA_INACTIVITY_CLOSE,
  INACTIVITY_WARN_TEXT,
  isInactivityWarn,
  isInactivityClose,
  parseInactivityClose,
  inactivityCloseContent,
  reconcileInactivityCycles,
  resetInactivityCycle,
  warnRowIsStale,
  runInactivityClose,
  type InactivityDeps,
  type InactivityMessage,
} from "../../src/lib/clinic/inactivity-service";

const SESSION_DB = "db-session-1";
const WA_SESSION = "fh8uql";
const JID = "5511999999999@s.whatsapp.net";
const USER_ID = "user-1";

type Row = { id: string; sessionId: string; jid: string; content: string | null; mediaType: string | null; sendAt: Date; createdAt: Date; status: string };

function fakeDeps(overrides: Partial<InactivityDeps> = {}) {
  const rows: Row[] = [];
  const events: Array<{ result: string; idempotencyKey: string; payload: Record<string, unknown> }> = [];
  const cleared: string[] = [];
  const calls = { cancelled: 0, warnRows: 0, closeRows: 0 };
  const state = {
    latestInbound: null as Date | null,
    inboundAfterWarn: false,
    humanBlocked: false,
    humanBlockedThrows: false,
    journalHuman: false,
    flow: null as { activeFlow: string | null } | null,
    now: new Date("2026-12-01T12:00:00Z"),
    echoAt: null as Date | null,
  };
  const deps: InactivityDeps = {
    cancelPendingRows: async () => { calls.cancelled++; return rows.filter(r => r.status === "PENDING" && (r.mediaType === MEDIA_INACTIVITY_WARN || r.mediaType === MEDIA_INACTIVITY_CLOSE)).length; },
    createWarnRow: async ({ sessionDbId, jid, sendAt }) => {
      calls.warnRows++;
      rows.push({ id: `warn-${calls.warnRows}`, sessionId: sessionDbId, jid, content: INACTIVITY_WARN_TEXT, mediaType: MEDIA_INACTIVITY_WARN, sendAt, createdAt: state.now, status: "PENDING" });
    },
    createCloseRow: async ({ sessionDbId, jid, sendAt, payload }) => {
      calls.closeRows++;
      rows.push({ id: `close-${calls.closeRows}`, sessionId: sessionDbId, jid, content: inactivityCloseContent(payload), mediaType: MEDIA_INACTIVITY_CLOSE, sendAt, createdAt: state.now, status: "PENDING" });
    },
    latestInboundAt: async () => state.latestInbound,
    inboundAfter: async () => state.inboundAfterWarn,
    humanBlocked: async () => {
      if (state.humanBlockedThrows) throw new Error("ledger down");
      return state.humanBlocked;
    },
    journalHumanActive: async () => state.journalHuman,
    flowState: async () => state.flow as never,
    clearFlow: async key => { cleared.push(key); state.flow = null; },
    recordEvent: async input => { events.push(input); },
    listSentWarns: async (notBefore: Date) =>
      rows.filter(r => r.mediaType === MEDIA_INACTIVITY_WARN && r.status === "SENT" && r.sendAt >= notBefore) as never,
    hasCloseRowFor: async (_s, _j, createdAfter) =>
      rows.some(r => r.mediaType === MEDIA_INACTIVITY_CLOSE && r.createdAt >= createdAfter),
    // Eco só "existe" se o timestamp cair dentro da janela pedida —
    // reproduz o filtro timestamp gte/lte do dep real de produção.
    warnEchoSentAt: async (_s, _j, notBefore: Date, notAfter: Date) =>
      state.echoAt && state.echoAt >= notBefore && state.echoAt <= notAfter ? state.echoAt : null,
    now: () => state.now,
    ...overrides,
  };
  return { deps, rows, events, cleared, calls, state };
}

function closeMessage(overrides: Partial<InactivityMessage> = {}): InactivityMessage {
  const warnSentAt = new Date("2026-12-01T12:00:00Z");
  return {
    id: "close-row-1",
    sessionId: SESSION_DB,
    jid: JID,
    content: inactivityCloseContent({ warnSentAt: warnSentAt.toISOString(), cycleId: "warn-1" }),
    mediaType: MEDIA_INACTIVITY_CLOSE,
    sendAt: new Date(warnSentAt.getTime() + INACTIVITY_CLOSE_AFTER_MS),
    createdAt: warnSentAt,
    session: { sessionId: WA_SESSION, userId: USER_ID },
    ...overrides,
  };
}

test("markers distinguem linhas de inatividade de agendamentos comuns", () => {
  assert.equal(isInactivityWarn(MEDIA_INACTIVITY_WARN), true);
  assert.equal(isInactivityWarn("image"), false);
  assert.equal(isInactivityWarn(null), false);
  assert.equal(isInactivityClose(MEDIA_INACTIVITY_CLOSE), true);
  assert.equal(isInactivityClose(MEDIA_INACTIVITY_WARN), false);
  const payload = parseInactivityClose(inactivityCloseContent({ warnSentAt: "2026-12-01T12:00:00Z", cycleId: "c1" }));
  assert.deepEqual(payload, { warnSentAt: "2026-12-01T12:00:00Z", cycleId: "c1" });
  assert.equal(parseInactivityClose("texto comum"), null);
  assert.equal(parseInactivityClose(null), null);
});

test("resetInactivityCycle cria aviso para +3h", async () => {
  const { deps, rows, calls } = fakeDeps();
  await resetInactivityCycle(deps, { sessionDbId: SESSION_DB, jid: JID });
  assert.equal(calls.warnRows, 1);
  const warn = rows.find(r => r.mediaType === MEDIA_INACTIVITY_WARN)!;
  assert.equal(warn.content, INACTIVITY_WARN_TEXT);
  assert.equal(warn.sendAt.getTime() - deps.now().getTime(), INACTIVITY_WARN_AFTER_MS);
  assert.equal(warn.jid, JID);
});

test("warnRowIsStale: inbound posterior à criação torna a linha obsoleta", async () => {
  const { deps, state } = fakeDeps();
  const msg = { id: "w1", sessionId: SESSION_DB, jid: JID, content: "x", mediaType: MEDIA_INACTIVITY_WARN, sendAt: new Date(), createdAt: new Date("2026-12-01T10:00:00Z") } as InactivityMessage;
  state.latestInbound = new Date("2026-12-01T10:30:00Z"); // depois da criação
  assert.equal(await warnRowIsStale(deps, msg), true);
  state.latestInbound = new Date("2026-12-01T09:00:00Z"); // antes da criação
  assert.equal(await warnRowIsStale(deps, msg), false);
  state.latestInbound = null;
  assert.equal(await warnRowIsStale(deps, msg), false);
});

test("fechamento limpo: limpa fluxo e registra INACTIVITY_CLOSED", async () => {
  const { deps, events, cleared } = fakeDeps();
  const out = await runInactivityClose(deps, closeMessage());
  assert.equal(out.closed, true);
  assert.equal(cleared.length, 1);
  assert.equal(events.at(-1)?.result, "INACTIVITY_CLOSED");
  assert.equal(events.at(-1)?.idempotencyKey, "wa-inact:close:warn-1:done");
});

test("paciente respondeu após o aviso: encerramento cancelado", async () => {
  const { deps, events, cleared } = fakeDeps();
  // inboundAfter retorna true — simula reply dentro dos 30min
  const d = { ...deps, inboundAfter: async () => true };
  const out = await runInactivityClose(d, closeMessage());
  assert.equal(out.closed, false);
  assert.equal(out.reason, "patient_replied");
  assert.equal(cleared.length, 0);
  assert.equal(events.at(-1)?.result, "INACTIVITY_CLOSE_SKIPPED");
});

test("atendimento humano ativo (serviço): não encerra", async () => {
  const { deps, cleared, state } = fakeDeps();
  state.humanBlocked = true;
  const out = await runInactivityClose(deps, closeMessage());
  assert.equal(out.closed, false);
  assert.equal(out.reason, "human_active");
  assert.equal(cleared.length, 0);
});

test("journal marca chat humano: não encerra", async () => {
  const { deps, cleared, state } = fakeDeps();
  state.journalHuman = true;
  const out = await runInactivityClose(deps, closeMessage());
  assert.equal(out.closed, false);
  assert.equal(out.reason, "human_active");
  assert.equal(cleared.length, 0);
});

test("falha/indisponibilidade na checagem humana: não encerra (fail-closed)", async () => {
  const { deps, cleared, state } = fakeDeps();
  state.humanBlockedThrows = true;
  const out = await runInactivityClose(deps, closeMessage());
  assert.equal(out.closed, false);
  assert.equal(out.reason, "human_active");
  assert.equal(cleared.length, 0);
});

test("fluxo de agenda/exame pendente: não encerra", async () => {
  const { deps, cleared, state } = fakeDeps();
  state.flow = { activeFlow: "consultations" };
  const out = await runInactivityClose(deps, closeMessage());
  assert.equal(out.closed, false);
  assert.equal(out.reason, "flow_active");
  assert.equal(cleared.length, 0);
});

test("payload inválido ou sessão ausente: não encerra", async () => {
  const { deps, cleared } = fakeDeps();
  const bad = closeMessage({ content: "lixo" });
  const out = await runInactivityClose(deps, bad);
  assert.equal(out.closed, false);
  assert.equal(out.reason, "invalid_payload");
  const noSession = closeMessage({ session: null });
  const out2 = await runInactivityClose(deps, noSession);
  assert.equal(out2.closed, false);
  assert.equal(cleared.length, 0);
});

test("idempotência do evento: mesmo close row gera mesma chave", async () => {
  const { deps, events } = fakeDeps();
  await runInactivityClose(deps, closeMessage());
  await runInactivityClose(deps, closeMessage());
  const keys = events.filter(e => e.result === "INACTIVITY_CLOSED").map(e => e.idempotencyKey);
  assert.deepEqual(keys, ["wa-inact:close:warn-1:done", "wa-inact:close:warn-1:done"]);
});

// ---------- Reconciliação de ciclos órfãos ----------

function sentWarnRow(overrides: Partial<Row> = {}): Row {
  const sendAt = new Date("2026-12-01T11:00:00Z");
  return {
    id: "warn-orphan-1",
    sessionId: SESSION_DB,
    jid: JID,
    content: INACTIVITY_WARN_TEXT,
    mediaType: MEDIA_INACTIVITY_WARN,
    sendAt,
    createdAt: new Date("2026-12-01T08:00:00Z"),
    status: "SENT",
    ...overrides,
  };
}

test("reconcile: aviso SENT sem fechamento cria close com timestamp real do eco", async () => {
  const { deps, rows, state } = fakeDeps();
  rows.push(sentWarnRow());
  const echo = new Date("2026-12-01T11:00:05Z"); // eco persistido 5s após sendAt
  state.echoAt = echo;
  const out = await reconcileInactivityCycles(deps);
  assert.equal(out.scanned, 1);
  assert.equal(out.created, 1);
  const close = rows.find(r => r.mediaType === MEDIA_INACTIVITY_CLOSE)!;
  assert.equal(close.sendAt.getTime(), echo.getTime() + INACTIVITY_CLOSE_AFTER_MS);
  const payload = parseInactivityClose(close.content)!;
  assert.equal(payload.cycleId, "warn-orphan-1");
  assert.equal(payload.warnSentAt, echo.toISOString());
});

test("reconcile: aviso SENT com fechamento existente não duplica", async () => {
  const { deps, rows, state, calls } = fakeDeps();
  const warn = sentWarnRow();
  rows.push(warn);
  // close row criada DEPOIS do sendAt do aviso (mesmo ciclo)
  rows.push({
    id: "close-existing", sessionId: SESSION_DB, jid: JID,
    content: inactivityCloseContent({ warnSentAt: warn.sendAt.toISOString(), cycleId: warn.id }),
    mediaType: MEDIA_INACTIVITY_CLOSE, sendAt: new Date(), createdAt: new Date(warn.sendAt.getTime() + 1000), status: "PENDING",
  });
  state.echoAt = new Date("2026-12-01T11:00:05Z");
  const out = await reconcileInactivityCycles(deps);
  assert.equal(out.created, 0);
  assert.equal(calls.closeRows, 0);
  assert.equal(rows.filter(r => r.mediaType === MEDIA_INACTIVITY_CLOSE).length, 1);
});

test("reconcile: eco ainda não persistido não cria fechamento prematuro", async () => {
  const { deps, rows, state } = fakeDeps();
  rows.push(sentWarnRow());
  state.echoAt = null; // eco ausente neste tick
  const out = await reconcileInactivityCycles(deps);
  assert.equal(out.created, 0);
  assert.equal(rows.filter(r => r.mediaType === MEDIA_INACTIVITY_CLOSE).length, 0);
  // próximo tick, eco aparece → cria
  state.echoAt = new Date("2026-12-01T11:00:05Z");
  const out2 = await reconcileInactivityCycles(deps);
  assert.equal(out2.created, 1);
});

test("reconcile: eco com conteúdo divergente é rejeitado pelo dep (warnEchoSentAt=null)", async () => {
  const { deps, rows } = fakeDeps({
    // dep real filtra content=INACTIVITY_WARN_TEXT; divergente → null
    warnEchoSentAt: async () => null,
  });
  rows.push(sentWarnRow());
  const out = await reconcileInactivityCycles(deps);
  assert.equal(out.created, 0);
  assert.equal(rows.filter(r => r.mediaType === MEDIA_INACTIVITY_CLOSE).length, 0);
});

test("reconcile: close de ciclo anterior não suprime fechamento do ciclo órfão", async () => {
  const { deps, rows, state } = fakeDeps();
  const warn = sentWarnRow();
  rows.push(warn);
  // close row de ciclo VELHO: createdAt ANTES do sendAt deste aviso
  rows.push({
    id: "close-old-cycle", sessionId: SESSION_DB, jid: JID,
    content: inactivityCloseContent({ warnSentAt: "2026-11-30T10:00:00Z", cycleId: "warn-velho" }),
    mediaType: MEDIA_INACTIVITY_CLOSE, sendAt: new Date("2026-11-30T10:30:00Z"),
    createdAt: new Date("2026-11-30T10:00:10Z"), status: "SENT",
  });
  state.echoAt = new Date("2026-12-01T11:00:05Z");
  const out = await reconcileInactivityCycles(deps);
  assert.equal(out.created, 1);
});

test("reconcile: ciclo fora da janela de 24h não é reconciliado", async () => {
  const { deps, rows, state } = fakeDeps();
  rows.push(sentWarnRow({ sendAt: new Date("2026-11-29T10:00:00Z") })); // >24h atrás
  state.echoAt = new Date("2026-11-29T10:00:05Z");
  const out = await reconcileInactivityCycles(deps);
  assert.equal(out.scanned, 0);
  assert.equal(out.created, 0);
});

test("reconcile: reexecução do tick não duplica fechamento", async () => {
  const { deps, rows, state } = fakeDeps();
  rows.push(sentWarnRow());
  state.echoAt = new Date("2026-12-01T11:00:05Z");
  const first = await reconcileInactivityCycles(deps);
  const second = await reconcileInactivityCycles(deps);
  assert.equal(first.created, 1);
  assert.equal(second.created, 0);
  assert.equal(rows.filter(r => r.mediaType === MEDIA_INACTIVITY_CLOSE).length, 1);
});

test("reconcile: execuções concorrentes não criam duas linhas", async () => {
  const { deps, rows, state } = fakeDeps();
  rows.push(sentWarnRow());
  state.echoAt = new Date("2026-12-01T11:00:05Z");
  // Simula overlap: hasCloseRowFor atrasado para ambos passarem do check
  // antes do primeiro createCloseRow — a guarda in-flight deve segurar.
  const slowDeps: InactivityDeps = {
    ...deps,
    hasCloseRowFor: async () => { await new Promise(r => setTimeout(r, 20)); return deps.hasCloseRowFor(SESSION_DB, JID, sentWarnRow().sendAt); },
  };
  const [a, b] = await Promise.all([reconcileInactivityCycles(slowDeps), reconcileInactivityCycles(slowDeps)]);
  assert.equal(a.created + b.created, 1);
  assert.equal(rows.filter(r => r.mediaType === MEDIA_INACTIVITY_CLOSE).length, 1);
});

// ---------- Correlação eco↔aviso (múltiplos ciclos no mesmo chat) ----------

// Dep que reproduz a semântica real: escolhe o eco MAIS ANTIGO dentro da
// janela [notBefore, notAfter] — igual ao orderBy asc + gte/lte do Prisma.
function echoPicker(echoes: Date[]) {
  const sorted = [...echoes].sort((a, b) => a.getTime() - b.getTime());
  return async (_s: string, _j: string, notBefore: Date, notAfter: Date) =>
    sorted.find(e => e >= notBefore && e <= notAfter) ?? null;
}

test("reconcile: dois avisos do mesmo chat associam cada um ao seu eco", async () => {
  const { deps, rows } = fakeDeps({
    warnEchoSentAt: echoPicker([
      new Date("2026-12-01T11:00:05Z"),  // eco do warn-1
      new Date("2026-12-01T17:00:05Z"),  // eco do warn-2 (~6h depois)
    ]),
  });
  rows.push(sentWarnRow({ id: "warn-c1", sendAt: new Date("2026-12-01T11:00:00Z") }));
  rows.push(sentWarnRow({ id: "warn-c2", sendAt: new Date("2026-12-01T17:00:00Z") }));
  const out = await reconcileInactivityCycles(deps);
  assert.equal(out.created, 2);
  const closes = rows.filter(r => r.mediaType === MEDIA_INACTIVITY_CLOSE);
  const p1 = parseInactivityClose(closes.find(c => c.content.includes("warn-c1"))!.content)!;
  const p2 = parseInactivityClose(closes.find(c => c.content.includes("warn-c2"))!.content)!;
  assert.equal(p1.warnSentAt, "2026-12-01T11:00:05.000Z");
  assert.equal(p2.warnSentAt, "2026-12-01T17:00:05.000Z");
  // janelas disjuntas: nenhum close compartilha o warnSentAt do outro ciclo
  assert.notEqual(p1.warnSentAt, p2.warnSentAt);
});

test("reconcile: eco de ciclo posterior NÃO é reutilizado quando o do ciclo falta", async () => {
  const { deps, rows } = fakeDeps({
    // Somente o eco do warn-2 existe — o do warn-1 nunca foi persistido.
    warnEchoSentAt: echoPicker([new Date("2026-12-01T17:00:05Z")]),
  });
  rows.push(sentWarnRow({ id: "warn-c1", sendAt: new Date("2026-12-01T11:00:00Z") }));
  rows.push(sentWarnRow({ id: "warn-c2", sendAt: new Date("2026-12-01T17:00:00Z") }));
  const out = await reconcileInactivityCycles(deps);
  // warn-c1: sem eco na SUA janela → não fecha (fail-safe, retenta depois)
  // warn-c2: tem eco → fecha normalmente
  assert.equal(out.created, 1);
  const closes = rows.filter(r => r.mediaType === MEDIA_INACTIVITY_CLOSE);
  assert.equal(closes.length, 1);
  assert.ok(closes[0].content.includes("warn-c2"));
});

test("reconcile: eco fora da janela superior não associa (além de 30min)", async () => {
  const { deps, rows, state } = fakeDeps();
  const warn = sentWarnRow(); // sendAt 11:00
  rows.push(warn);
  // Eco 1s além da janela máxima — não pode ser associado a este ciclo
  state.echoAt = new Date(warn.sendAt.getTime() + INACTIVITY_WARN_ECHO_WINDOW_MS + 1000);
  const out = await reconcileInactivityCycles(deps);
  assert.equal(out.created, 0);
  assert.equal(rows.filter(r => r.mediaType === MEDIA_INACTIVITY_CLOSE).length, 0);
  // No limite exato da janela → associa normalmente
  state.echoAt = new Date(warn.sendAt.getTime() + INACTIVITY_WARN_ECHO_WINDOW_MS);
  const out2 = await reconcileInactivityCycles(deps);
  assert.equal(out2.created, 1);
});

test("reconcile: ciclo reiniciado — warn antigo CANCELLED não entra na varredura", async () => {
  const { deps, rows, state } = fakeDeps();
  // Ciclo antigo: warn foi substituído por resposta do paciente → CANCELLED
  rows.push(sentWarnRow({ id: "warn-antigo", status: "CANCELLED" }));
  // Ciclo novo: warn SENT órfão
  rows.push(sentWarnRow({ id: "warn-novo", sendAt: new Date("2026-12-01T17:00:00Z"), createdAt: new Date("2026-12-01T14:00:00Z") }));
  state.echoAt = new Date("2026-12-01T17:00:05Z");
  const out = await reconcileInactivityCycles(deps);
  assert.equal(out.scanned, 1); // só o SENT
  assert.equal(out.created, 1);
  const close = rows.find(r => r.mediaType === MEDIA_INACTIVITY_CLOSE)!;
  assert.ok(close.content.includes("warn-novo"));
});

test("reconcile: avisos colados no limite — ecos distintos não se misturam", async () => {
  // Dois warns a 3h05 de distância (mínimo teórico: reply + nova janela de 3h)
  const { deps, rows } = fakeDeps({
    warnEchoSentAt: echoPicker([
      new Date("2026-12-01T11:00:05Z"),
      new Date("2026-12-01T14:05:05Z"),
    ]),
  });
  rows.push(sentWarnRow({ id: "warn-a", sendAt: new Date("2026-12-01T11:00:00Z") }));
  rows.push(sentWarnRow({ id: "warn-b", sendAt: new Date("2026-12-01T14:05:00Z") }));
  const out = await reconcileInactivityCycles(deps);
  assert.equal(out.created, 2);
  const pA = parseInactivityClose(rows.find(r => r.mediaType === MEDIA_INACTIVITY_CLOSE && r.content.includes("warn-a"))!.content)!;
  const pB = parseInactivityClose(rows.find(r => r.mediaType === MEDIA_INACTIVITY_CLOSE && r.content.includes("warn-b"))!.content)!;
  assert.equal(pA.warnSentAt, "2026-12-01T11:00:05.000Z");
  assert.equal(pB.warnSentAt, "2026-12-01T14:05:05.000Z");
});
