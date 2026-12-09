import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ResponseJournal } from "../../src/modules/whatsapp/ai/journal";
import {
  createMemoryFlowStateStore,
  JournalFlowStateStore,
  type FlowStateStore,
} from "../../src/lib/clinic/flow-state-store";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";

const SECRET = "test-secret-flow-state";

function sampleState(step: number): ConversationFlowState {
  return {
    activeFlow: "consultations",
    data: { modality: "convenio", consultationType: "primeira", specialty: "Proctologia" },
    step,
    lastQuestion: "specialty",
  };
}

test("flow-state-store: MemoryFlowStateStore", async (t) => {
  await t.test("set/get/delete básico", async () => {
    const store = createMemoryFlowStateStore();
    assert.equal(await store.get("k1"), null);
    await store.set("k1", sampleState(3));
    const got = await store.get("k1");
    assert.equal(got?.activeFlow, "consultations");
    assert.equal(got?.step, 3);
    assert.equal(got?.data.specialty, "Proctologia");
    await store.set("k1", null);
    assert.equal(await store.get("k1"), null);
  });

  await t.test("estado nulo ou sem activeFlow é removido", async () => {
    const store = createMemoryFlowStateStore();
    await store.set("k2", sampleState(1));
    await store.set("k2", { activeFlow: null, data: {} });
    assert.equal(await store.get("k2"), null);
  });

  await t.test("isolamento por chave (clínica/sessão/conversa)", async () => {
    const store = createMemoryFlowStateStore();
    await store.set("clinicA:user1:conv1", sampleState(2));
    await store.set("clinicB:user1:conv1", { activeFlow: "exams", data: {}, step: 1 });
    const a = await store.get("clinicA:user1:conv1");
    const b = await store.get("clinicB:user1:conv1");
    assert.equal(a?.activeFlow, "consultations");
    assert.equal(b?.activeFlow, "exams");
    assert.equal(await store.get("clinicA:user2:conv1"), null);
  });
});

test("flow-state-store: JournalFlowStateStore persiste entre instâncias", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-journal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const factory = async () => new ResponseJournal(dir, SECRET);

  await t.test("estado sobrevive a nova instância (restart simulado)", async () => {
    const store1 = new JournalFlowStateStore(factory);
    await store1.set("whatzap-demo:user1:conv1", sampleState(4));

    // Nova instância = processo reiniciado; journal em disco persiste
    const store2 = new JournalFlowStateStore(factory);
    const got = await store2.get("whatzap-demo:user1:conv1");
    assert.ok(got);
    assert.equal(got.activeFlow, "consultations");
    assert.equal(got.step, 4);
    assert.equal(got.data.modality, "convenio");
    // savedAt não vaza para o estado
    assert.equal((got as any).savedAt, undefined);
  });

  await t.test("limpeza remove estado persistido", async () => {
    const store = new JournalFlowStateStore(factory);
    await store.set("scope-x", sampleState(2));
    assert.ok(await store.get("scope-x"));
    await store.set("scope-x", null);
    assert.equal(await store.get("scope-x"), null);
  });

  await t.test("journal corrompido retorna null sem quebrar", async () => {
    const store = new JournalFlowStateStore(async () => ({
      read: async () => { throw new Error("JOURNAL_INTEGRITY_FAILED"); },
      write: async () => {},
      locked: async (_s: string, w: () => Promise<unknown>) => w(),
    }));
    assert.equal(await store.get("bad"), null);
  });

  await t.test("journal indisponível marca fallback", async () => {
    const store = new JournalFlowStateStore(async () => { throw new Error("JOURNAL_SECRET_REQUIRED"); });
    assert.equal(await store.get("k"), null);
    assert.equal(store.isUnavailable, true);
  });
});

test("flow-state-store: estados inválidos são rejeitados", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-journal-bad-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new JournalFlowStateStore(async () => new ResponseJournal(dir, SECRET));

  await t.test("objeto sem activeFlow/data válidos retorna null", async () => {
    const j = new ResponseJournal(dir, SECRET);
    await j.write("clinic-flow-state:bad1", { foo: "bar" });
    assert.equal(await store.get("bad1"), null);
  });
});
