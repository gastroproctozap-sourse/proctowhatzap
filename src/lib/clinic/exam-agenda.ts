import { storeConfigured } from "../supabase/store";
import * as agenda from "./agenda-store";
import { catalogModality, catalogModalities, catalogSynonyms, type CatalogModality } from "./agenda-store";
import {
  effectiveSlotKind,
  listClassifications,
  listScheduleRules,
  slotOffersKind,
  type SlotClassification,
} from "./slot-agenda";
import { listRealOfferableSlots } from "./real-agenda";

// ============================================================
// exam-agenda.ts — fonte operacional de exames/procedimentos
// para o fluxo de WhatsApp. Usa SOMENTE o espelho Supabase +
// agenda dinâmica (classificações/regras). Nunca consulta o
// SQL Server demo — os rótulos "Consulta ... DEMO" não podem
// vazar para a lista de exames.
// ============================================================

export interface ExamProcedureOption {
  id: string;
  name: string;
  /** Modalidade configurada pela recepção (attributes.modalidade). null = não configurado. */
  modalidade?: CatalogModality | null;
  /** Sinônimos cadastrais (attributes.synonyms) — formas alternativas do nome. */
  synonyms?: string[];
}

export interface ExamSlotOption {
  id: string;
  startsAt: string;
  endsAt: string | null;
  professionalName: string | null;
  professionalId?: string | null;
}

export interface ExamProfessionalOption {
  id: string;
  name: string;
  /** Modalidade configurada pela recepção (attributes.modalidade). null = não configurado. */
  modalidade?: CatalogModality | null;
}

// Dependências do fluxo de exames injetáveis — mesma assinatura das
// funções reais, mas substituíveis em testes sem banco.
export interface ExamAgendaOps {
  listCatalog(): Promise<ExamProcedureOption[]>;
  listSlots(procedureId: string, limit?: number, professionalId?: string): Promise<ExamSlotOption[]>;
  listProfessionals(): Promise<ExamProfessionalOption[]>;
}

export const defaultExamAgendaOps: ExamAgendaOps = {
  listCatalog: () => listExamCatalog(),
  listSlots: (procedureId, limit, professionalId) => listExamSlots(procedureId, limit, professionalId),
  listProfessionals: () => listExamProfessionals(),
};

const now = () => new Date().toISOString();
const norm = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const byName = (a: ExamProcedureOption, b: ExamProcedureOption) =>
  a.name.localeCompare(b.name, "pt-BR");

// Slots bloqueados: solicitação pendente + intervalos cobertos por
// atendimentos >30min (attendance_context.covered_slot_ids).
async function pendingSlotIds(): Promise<Set<string>> {
  try {
    const rows = await agenda.listRequests(undefined, 500);
    const busy = new Set<string>();
    for (const r of rows) {
      if (!["PENDING", "PENDING_SYNC"].includes(r.status)) continue;
      if (r.slot_id) busy.add(r.slot_id);
      const ctx = r.attendance_context as { covered_slot_ids?: unknown } | null;
      const covered = ctx?.covered_slot_ids;
      if (Array.isArray(covered)) for (const id of covered) if (typeof id === "string") busy.add(id);
    }
    return busy;
  } catch {
    return new Set();
  }
}

async function professionalNames(): Promise<Map<string, string>> {
  // Somente médicos do cadastro de origem (MED:*) — registros legados
  // PROF:*/WAAGK:* nunca identificam profissional ofertável.
  const items = await agenda.listOriginProfessionals();
  return new Map(items.map(i => [i.id, i.name]));
}

// Slots de exame só são ofertáveis quando pertencem a médico MED:*.
async function medSlots<T extends { professional_id?: string | null }>(slots: T[]): Promise<T[]> {
  const ids = await agenda.originProfessionalIds();
  return slots.filter(s => !!s.professional_id && ids.has(s.professional_id));
}

// Um slot é "deste exame" quando:
//  - override do atendente aponta o procedure_id exato; ou
//  - não há override e a classe derivada do serviço é EXAME com o
//    nome do procedimento no rótulo ("EXAM: Colonoscopia").
// Override sem procedure_id = exame genérico → não casa com exame
// específico (a regra do produto exige tipo identificado).
function slotMatchesProcedure(
  slot: { service?: string | null },
  cls: SlotClassification | undefined,
  procedureId: string,
  procedureName: string,
): boolean {
  if (!slotOffersKind(effectiveSlotKind(slot, cls ?? null), "EXAME")) return false;
  if (cls?.procedure_id) return cls.procedure_id === procedureId;
  if (cls) return false;
  const svc = norm(slot.service ?? "");
  const pn = norm(procedureName);
  return !!pn && svc.includes(pn);
}

// Catálogo de EXAMES oferecível: procedimentos que aparecem em
// regras semanais EXAME ativas OU em slots futuros classificados
// como EXAME (override ou derivado). Itens de consulta nunca entram.
export async function listExamCatalog(): Promise<ExamProcedureOption[]> {
  if (!storeConfigured()) return [];
  const [rawSlots, rules, procedures] = await Promise.all([
    agenda.listMirrorSlots({ from: now(), status: "AVAILABLE", limit: 500 }),
    listScheduleRules({ activeOnly: true }).catch(() => []),
    agenda.listCatalog("PROCEDURE"),
  ]);
  const slots = await medSlots(rawSlots);
  if (!procedures.length) return [];
  const byId = new Map(procedures.map(p => [p.id, p]));
  const wanted = new Set<string>();
  const medIds = await agenda.originProfessionalIds();

  for (const r of rules) {
    // Regras legadas vinculadas a profissionais não-MED não ofertam exames.
    if (!medIds.has(r.professional_id)) continue;
    if (r.classification === "EXAME" && r.procedure_id && byId.has(r.procedure_id)) {
      wanted.add(r.procedure_id);
    }
  }

  if (slots.length) {
    const cls = await listClassifications(slots.map(s => s.id)).catch(() => new Map<string, SlotClassification>());
    for (const s of slots) {
      const c = cls.get(s.id);
      const kind = effectiveSlotKind(s, c ?? null);
      if (!slotOffersKind(kind, "EXAME")) continue;
      if (c?.procedure_id) {
        if (byId.has(c.procedure_id)) wanted.add(c.procedure_id);
        continue;
      }
      if (c) continue; // override genérico sem procedimento
      const svc = norm(s.service ?? "");
      for (const p of procedures) {
        const pn = norm(p.name);
        if (pn && svc.includes(pn)) wanted.add(p.id);
      }
    }
  }

  // Slots reais XCLINIC classificados como EXAME entram no catálogo —
  // o procedure_id vem da regra ou do override pontual.
  const real = await listRealOfferableSlots({ wanted: "EXAME", limit: 500 }).catch(() => []);
  for (const r of real) {
    if (r.effective.procedureId && byId.has(r.effective.procedureId)) wanted.add(r.effective.procedureId);
  }

  return procedures
    .filter(p => wanted.has(p.id))
    .map(p => ({
      id: p.id,
      name: p.name,
      modalidade: catalogModality(p.attributes),
      synonyms: catalogSynonyms(p.attributes),
    }))
    .sort(byName);
}

// Horários ofertáveis de um exame específico: futuros, AVAILABLE,
// sem solicitação pendente, classe efetiva EXAME e procedure_id
// correspondente (override) ou nome no serviço derivado.
export async function listExamSlots(
  procedureId: string,
  limit = 8,
  professionalId?: string,
): Promise<ExamSlotOption[]> {
  if (!storeConfigured()) return [];
  const [rawSlots, busy, names, procedures, real] = await Promise.all([
    agenda.listMirrorSlots({ from: now(), status: "AVAILABLE", limit: 500 }),
    pendingSlotIds(),
    professionalNames(),
    agenda.listCatalog("PROCEDURE"),
    listRealOfferableSlots({ wanted: "EXAME", procedureId, professionalId, limit: 500 }).catch(() => []),
  ]);
  const slots = await medSlots(rawSlots);
  const proc = procedures.find(p => p.id === procedureId);
  const cls = slots.length
    ? await listClassifications(slots.map(s => s.id)).catch(() => new Map<string, SlotClassification>())
    : new Map<string, SlotClassification>();
  const legacy = !proc
    ? []
    : slots
        .filter(s => !busy.has(s.id))
        .filter(s => !professionalId || s.professional_id === professionalId)
        .filter(s => slotMatchesProcedure(s, cls.get(s.id), procedureId, proc.name))
        .map(s => ({
          id: s.id,
          startsAt: s.starts_at,
          endsAt: s.ends_at,
          professionalId: s.professional_id ?? null,
          professionalName: s.professional_id ? names.get(s.professional_id) ?? null : null,
        }));
  // listRealOfferableSlots já exclui pendentes e valida duração.
  const realSlots = real.map(r => ({
    id: r.slot.id,
    startsAt: r.slot.starts_at,
    endsAt: r.slot.ends_at,
    professionalId: r.slot.professional_id ?? null,
    professionalName: r.slot.professional_id ? names.get(r.slot.professional_id) ?? null : null,
  }));
  return dedupeExamSlots([...legacy, ...realSlots])
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    .slice(0, limit);
}

// Deduplicação na consolidação legado+real: o mesmo slot físico pode
// chegar por mais de um caminho (classificação legada + agenda
// unificada real). Chave estável = id do slot; fallback =
// profissional+início para fontes distintas que representem o mesmo
// horário. Nunca remove horários legítimos de profissionais,
// origens ou datas diferentes.
export function dedupeExamSlots<T extends { id: string; startsAt: string; professionalId?: string | null; professionalName?: string | null }>(options: T[]): T[] {
  const seenIds = new Set<string>();
  const seenDisplay = new Set<string>();
  return options.filter(o => {
    if (o.id && seenIds.has(o.id)) return false;
    const displayKey = `${o.professionalId ?? o.professionalName ?? ""}|${o.startsAt}`;
    if (seenDisplay.has(displayKey)) return false;
    if (o.id) seenIds.add(o.id);
    seenDisplay.add(displayKey);
    return true;
  });
}

// Profissionais ofertáveis para exames — mesma base de identidade
// MED:* usada no restante da agenda (inclui origens DEMO quando
// houver slots WA_AKG materializados).
export async function listExamProfessionals(): Promise<ExamProfessionalOption[]> {
  if (!storeConfigured()) return [];
  const items = await agenda.listOriginProfessionals().catch(() => []);
  return items.map(i => ({ id: i.id, name: i.name, modalidade: catalogModalities(i.attributes).exame }));
}

// Distância de edição pequena (programação dinâmica) — usada só para
// tolerar erros comuns de digitação em nomes de exame.
function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// Todos os nomes pelos quais o exame pode ser chamado: nome oficial +
// sinônimos cadastrais. Sinônimo nunca substitui o nome oficial — só
// amplia o reconhecimento; a identidade interna permanece a mesma.
function examNames(p: ExamProcedureOption): string[] {
  return [p.name, ...(p.synonyms ?? [])].filter(Boolean);
}

// Interpreta a resposta do paciente como nome de exame do catálogo.
// Casa o nome completo normalizado (oficial ou sinônimo); fallback por
// token distintivo (>=6 letras); última etapa tolera erro de digitação
// comum via distância de edição — somente quando a correspondência é
// inequívoca (exatamente um exame do catálogo).
export function matchExamProcedure(
  message: string,
  catalog: ExamProcedureOption[],
): ExamProcedureOption | null {
  const n = norm(message);
  if (!n) return null;
  let best: ExamProcedureOption | null = null;
  for (const p of catalog) {
    for (const name of examNames(p)) {
      const pn = norm(name);
      if (pn && n.includes(pn) && (!best || pn.length > norm(best.name).length)) best = p;
    }
  }
  if (best) return best;
  for (const p of catalog) {
    const tokens = examNames(p).flatMap(name => norm(name).split(/[^a-z0-9]+/)).filter(t => t.length >= 6);
    if (tokens.some(t => n.includes(t))) return p;
  }
  // Fuzzy: token do catálogo (>=8 letras) vs token da mensagem com
  // distância <=2 — captura omissões/trocas típicas ("coloscopia").
  // Múltiplos exames candidatos => ambíguo => null (pergunta ao paciente).
  const msgTokens = n.split(/[^a-z0-9]+/).filter(t => t.length >= 8);
  if (!msgTokens.length) return null;
  const hits = new Set<ExamProcedureOption>();
  for (const p of catalog) {
    for (const name of examNames(p)) {
      for (const ct of norm(name).split(/[^a-z0-9]+/)) {
        if (ct.length < 8) continue;
        const allowed = ct.length >= 11 ? 2 : 1;
        for (const mt of msgTokens) {
          if (Math.abs(mt.length - ct.length) > allowed) continue;
          if (levenshtein(mt, ct) <= allowed) { hits.add(p); break; }
        }
        if (hits.has(p)) break;
      }
      if (hits.has(p)) break;
    }
  }
  return hits.size === 1 ? [...hits][0] : null;
}

const HONORIFIC_RE = /^(?:dr|dra|doutor|doutora)\.?\s*/i;

// Interpreta a resposta do paciente como médico do catálogo:
// casa o nome do profissional (sem tratamento) dentro da mensagem —
// "quero exame com dr acacio" → "Dr. Acácio". Somente nomes de uma
// palavra ou o nome completo normalizado; ambiguidade (ex.: dois
// "Dr. Daniel") retorna null para não filtrar errado.
export function matchExamProfessional(
  message: string,
  professionals: ExamProfessionalOption[],
): ExamProfessionalOption | null {
  const n = norm(message);
  if (!n) return null;
  const matches = professionals.filter(p => {
    const pname = norm(p.name.replace(HONORIFIC_RE, ""));
    if (!pname) return false;
    if (n.includes(pname)) return true;
    const tokens = pname.split(/[^a-z0-9]+/).filter(t => t.length >= 4);
    return tokens.length === 1 && n.includes(tokens[0]);
  });
  // Ambiguidade (ex.: dois "Dr. Daniel" no catálogo) retorna null —
  // filtrar por um UUID arbitrário esconderia o outro médico.
  return matches.length === 1 ? matches[0] : null;
}
