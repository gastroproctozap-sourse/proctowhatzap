import type { ConversationFlowState } from "./menu-router";
import { logger } from "../logger";

// ============================================================
// flow-state-store.ts — estado persistente do fluxo de menu
// Usa ResponseJournal (criptografado, com lock) quando disponível;
// fallback permanente em memória se AUTH_SECRET/journal indisponível.
// Chave: clinicId + ownerId + conversationId (escopo único por conversa).
// ============================================================

export interface FlowStateStore {
  get(key: string): Promise<ConversationFlowState | null>;
  set(key: string, state: ConversationFlowState | null): Promise<void>;
}

const JOURNAL_KEY_PREFIX = "clinic-flow-state";
const FLOW_TTL_MS = 24 * 60 * 60 * 1000; // 24h — fluxos abandonados expiram

type StoredFlowState = ConversationFlowState & { savedAt: number };

function isFlowState(value: unknown): value is StoredFlowState {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    (v.activeFlow === null || typeof v.activeFlow === "string") &&
    typeof v.data === "object" && v.data !== null &&
    typeof v.savedAt === "number"
  );
}

function stripMeta(v: StoredFlowState): ConversationFlowState {
  const { savedAt: _s, ...state } = v;
  return state as ConversationFlowState;
}

class MemoryFlowStateStore implements FlowStateStore {
  private map = new Map<string, StoredFlowState>();
  async get(key: string) {
    const v = this.map.get(key);
    if (!v) return null;
    if (Date.now() - v.savedAt > FLOW_TTL_MS) { this.map.delete(key); return null; }
    return stripMeta(v);
  }
  async set(key: string, state: ConversationFlowState | null) {
    if (!state || !state.activeFlow) { this.map.delete(key); return; }
    this.map.set(key, { ...state, savedAt: Date.now() });
  }
}

type JournalLike = {
  read<T>(key: string): Promise<T | null>;
  write(key: string, value: unknown): Promise<void>;
  locked<T>(scope: string, work: () => Promise<T>): Promise<T>;
};

export class JournalFlowStateStore implements FlowStateStore {
  private journalPromise: Promise<JournalLike> | null = null;
  private unavailable = false;
  private opFailed = false;

  constructor(private journalFactory?: () => Promise<JournalLike>) {}

  private async journal() {
    if (this.unavailable) throw new Error("JOURNAL_UNAVAILABLE");
    if (!this.journalPromise) {
      this.journalPromise = (this.journalFactory
        ? this.journalFactory()
        : import("../../modules/whatsapp/ai/journal").then(m => m.createResponseJournal())
      ).catch(() => { this.unavailable = true; throw new Error("JOURNAL_UNAVAILABLE"); });
    }
    return this.journalPromise;
  }

  private key(scope: string) { return `${JOURNAL_KEY_PREFIX}:${scope}`; }

  async get(scope: string): Promise<ConversationFlowState | null> {
    this.opFailed = false;
    try {
      const j = await this.journal();
      const value = await j.read<unknown>(this.key(scope));
      if (!isFlowState(value)) return null;
      if (Date.now() - value.savedAt > FLOW_TTL_MS) {
        await this.set(scope, null).catch(() => {});
        return null;
      }
      const state = stripMeta(value);
      return state.activeFlow ? state : null;
    } catch (e) {
      if (e instanceof Error && e.message === "JOURNAL_UNAVAILABLE") this.unavailable = true;
      else { this.opFailed = true; logger.warn("FlowState", "journal read failed, using memory fallback", { error: e instanceof Error ? e.message : String(e) }); }
      return null;
    }
  }

  async set(scope: string, state: ConversationFlowState | null): Promise<void> {
    this.opFailed = false;
    let j: JournalLike;
    try {
      j = await this.journal();
    } catch {
      this.unavailable = true;
      return;
    }
    const k = this.key(scope);
    const write = async () => j.locked(k, async () => {
      if (!state || !state.activeFlow) {
        await j.write(k, { savedAt: Date.now(), activeFlow: null, data: {} } satisfies StoredFlowState);
        return;
      }
      await j.write(k, { ...state, savedAt: Date.now() } satisfies StoredFlowState);
    });
    // Retry com backoff: falhas transitórias de FS/antivírus (EPERM) não
    // devem rebaixar o estado para memória sem nova tentativa.
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await write();
        return;
      } catch (e) {
        lastError = e;
        if (attempt < 2) await new Promise(r => setTimeout(r, 150 * (attempt + 1)));
      }
    }
    this.opFailed = true;
    logger.warn("FlowState", "journal write failed after retries, state kept in memory only", {
      error: lastError instanceof Error ? lastError.message : String(lastError),
    });
    // Falha de journal não deve derrubar o atendimento; memória já tem o estado
    // e AdaptiveFlowStateStore marca a chave para regravação na próxima leitura.
  }

  get isUnavailable() { return this.unavailable; }
  get isDegraded() { return this.opFailed; }
}

class AdaptiveFlowStateStore implements FlowStateStore {
  private journal = new JournalFlowStateStore();
  private memory = new MemoryFlowStateStore();
  // Chaves cujo journal está atrás da memória (falha de escrita). Enquanto
  // marcadas, a memória é a autoridade e cada leitura tenta regravar o journal.
  private journalLagging = new Set<string>();

  async get(key: string) {
    if (this.journalLagging.has(key)) {
      const mem = await this.memory.get(key);
      if (mem) {
        // Auto-recuperação: regrava o journal em background; se falhar de
        // novo, o warn já é emitido por JournalFlowStateStore.set.
        void this.set(key, mem).catch(() => {});
        return mem;
      }
      this.journalLagging.delete(key);
    }
    if (this.journal.isUnavailable) return this.memory.get(key);
    const v = await this.journal.get(key);
    if (v) return v;
    if (this.journal.isDegraded) {
      const mem = await this.memory.get(key);
      if (mem) { this.journalLagging.add(key); return mem; }
    }
    return this.memory.get(key);
  }
  async set(key: string, state: ConversationFlowState | null) {
    // Write-through: memória primeiro garante que falha do journal não
    // perca o estado do atendimento dentro do processo.
    await this.memory.set(key, state);
    if (this.journal.isUnavailable) { this.journalLagging.add(key); return; }
    await this.journal.set(key, state);
    if (this.journal.isDegraded) this.journalLagging.add(key);
    else this.journalLagging.delete(key);
  }
}

let instance: FlowStateStore | null = null;
let testInstance: FlowStateStore | null = null;

export function getFlowStateStore(): FlowStateStore {
  // Em modo de teste o journal é substituído por memória: evita escrita em
  // disco e estado residual entre execuções da suíte.
  if (process.env.WA_AKG_TEST_MODE === "true" || process.env.NODE_ENV === "test") {
    if (!testInstance) testInstance = new MemoryFlowStateStore();
    return testInstance;
  }
  if (!instance) instance = new AdaptiveFlowStateStore();
  return instance;
}

export function createMemoryFlowStateStore(): FlowStateStore {
  return new MemoryFlowStateStore();
}
