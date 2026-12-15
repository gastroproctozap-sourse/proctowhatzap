"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RefreshCw, Search, CalendarClock, CalendarDays, CheckCircle2, Clock, XCircle, AlertTriangle, MessageCircle, Inbox } from "lucide-react";
import { useSession } from "@/components/dashboard/session-provider";
import { chatJidToPath } from "@/lib/chat-jid-path";
import { AgendaCalendar, type CalMonthDay, type CalSlot, type CalView } from "./agenda-calendar";
import { AgendaDatePicker } from "./agenda-date-picker";
import { AgendaKanban, type KanbanItem } from "./agenda-kanban";

type MirrorPatient = {
  id: string;
  source: "XCLINIC" | "XCLINIC_DEMO" | "WA_AKG";
  source_patient_id: string | null;
  full_name: string;
  phone: string | null;
  document: string | null;
  birth_date: string | null;
  identification_state: string;
  created_at: string;
};

type MirrorRequest = {
  id: string;
  patient_id: string;
  slot_id: string | null;
  modality: string;
  consultation_type: string | null;
  specialty_id: string | null;
  professional_id: string | null;
  status: string;
  source: string;
  conflict_note: string | null;
  idempotency_key: string;
  slot_starts_at?: string | null;
  pending_on_slot?: number;
  convenio_name?: string | null;
  campaign?: { status: string; response: string | null; responded_at: string | null; sent_at: string | null } | null;
  patient?: {
    full_name: string;
    phone: string | null;
    document: string | null;
    birth_date: string | null;
    identification_state: string;
    source: string;
  } | null;
  created_at: string;
};

type WaitingConversation = {
  sessionId: string;
  sessionName: string;
  jid: string;
  phone: string;
  name: string | null;
  notify: string | null;
  lastMessage: { content: string | null; timestamp: string; type: string } | null;
};

type RequestEvent = {
  id: string;
  result: string;
  label: string;
  kind: "reception" | "whatsapp";
  payload: Record<string, unknown>;
  created_at: string;
};

type RequestDetail = {
  request: MirrorRequest & {
    slot_ends_at?: string | null;
    slot_service?: string | null;
    slot_status?: string | null;
    slot_source?: string | null;
  };
  patient: {
    id: string;
    full_name: string;
    phone: string | null;
    document: string | null;
    birth_date: string | null;
    identification_state: string;
    source: string;
    source_patient_id: string | null;
    created_at: string;
  } | null;
  events: RequestEvent[];
};

const RECEPTION_ACTIONS = [
  { value: "RECEIVED", label: "Solicitação recebida" },
  { value: "IDENTIFICATION_PENDING", label: "Identificação pendente" },
  { value: "DATA_VERIFIED", label: "Dados conferidos" },
  { value: "HUMAN_HANDOFF", label: "Encaminhamento para atendimento humano" },
  { value: "SCHEDULE_ADJUSTMENT", label: "Necessidade de ajuste de horário" },
  { value: "CLOSED", label: "Solicitação encerrada" },
  { value: "CANCELLED", label: "Solicitação cancelada" },
] as const;

type SyncState = {
  source: string;
  entity: string;
  last_success_at: string | null;
  last_status: string | null;
  records_count: number;
};

type CatalogItem = {
  id: string;
  kind: string;
  name: string;
  source_id: string;
  source?: string;
  active?: boolean;
  professional_id?: string | null;
  specialty_id?: string | null;
  attributes?: Record<string, unknown> | null;
};
type SlotClassificationRow = {
  id: string;
  classification: string;
  procedure_id: string | null;
  duration_minutes?: number | null;
  note: string | null;
  updated_by: string | null;
  updated_at: string;
};
type MirrorSlot = {
  id: string;
  source: string;
  source_slot_key: string;
  service: string | null;
  starts_at: string;
  ends_at: string | null;
  status: string;
  professional_id: string | null;
  specialty_id: string | null;
  is_local_request: boolean;
  classification?: SlotClassificationRow | null;
  effective_kind?: string | null;
  effective_source?: "override" | "rule" | "service" | "none" | null;
  effective_rule_id?: string | null;
  effective_procedure_id?: string | null;
  effective_duration_minutes?: number | null;
  effective_specialty_id?: string | null;
  appointment?: { status: string; patient: { full_name: string; phone: string | null; document: string | null } | null } | null;
  pending_requests?: number;
  pending_request_details?: Array<{ id: string; patient_name: string | null; protocol: string }>;
};
type ScheduleRule = {
  id: string;
  professional_id: string;
  weekday: number;
  window_start: string;
  window_end: string;
  classification: string;
  procedure_id: string | null;
  duration_minutes: number | null;
  interval_minutes: number | null;
  valid_from?: string | null;
  valid_to?: string | null;
  active: boolean;
  note: string | null;
};
type ClassificationEvent = {
  id: string;
  result: string;
  payload: Record<string, unknown>;
  created_at: string;
};
type MirrorAppointment = {
  id: string;
  slot_id: string | null;
  status: string;
  patient?: { full_name: string; phone: string | null; document: string | null } | null;
  slot?: { starts_at: string; service: string | null; status: string } | null;
};

type MirrorKpis = {
  date: string | null;
  total: number;
  confirmed: number;
  pending: number;
  cancelled: number;
  review: number;
};

type MirrorData = {
  patients: MirrorPatient[];
  requests: MirrorRequest[];
  sync: SyncState[];
  catalog: { specialties: CatalogItem[]; professionals: CatalogItem[]; procedures?: CatalogItem[] };
  kpis?: MirrorKpis;
  kanban?: KanbanItem[];
  agenda: {
    date: string | null;
    view?: CalView;
    from?: string | null;
    to?: string | null;
    slots: MirrorSlot[];
    rangeSlots?: CalSlot[];
    appointments: MirrorAppointment[];
    month?: CalMonthDay[];
  };
};

const EMPTY: MirrorData = {
  patients: [], requests: [], sync: [],
  catalog: { specialties: [], professionals: [] },
  kpis: { date: null, total: 0, confirmed: 0, pending: 0, cancelled: 0, review: 0 },
  kanban: [],
  agenda: { date: null, slots: [], appointments: [] },
};

const formatDate = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(new Date(value))
    : "—";

const formatTime = (value: string) =>
  new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }).format(new Date(value));

const waitingTimeLabel = (value: string | null | undefined) => {
  if (!value) return "";
  const t = Date.parse(value);
  if (Number.isNaN(t)) return "";
  const mins = Math.floor((Date.now() - t) / 60000);
  if (mins < 1) return "agora";
  if (mins < 60) return `há ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `há ${hours} h`;
  return formatDate(value);
};

const requestStatusLabel: Record<string, string> = {
  PENDING: "Pendente",
  PENDING_SYNC: "Pendente de sincronização",
  CONFIRMED: "Confirmada",
  CANCELLED: "Cancelada",
  REJECTED: "Rejeitada",
};

const slotStatusLabel: Record<string, string> = {
  AVAILABLE: "Livre",
  BOOKED: "Ocupado",
  BLOCKED: "Bloqueado",
  CANCELLED: "Cancelado",
  PAST: "Passado",
};

// Classificações da agenda dinâmica (overlay do atendente).
const KIND_OPTIONS = [
  { value: "CONSULTA", label: "Consulta" },
  { value: "EXAME", label: "Exame" },
  { value: "PROCEDIMENTO", label: "Procedimento" },
  { value: "CIRURGIA", label: "Cirurgia" },
  { value: "BLOQUEADO", label: "Bloqueado" },
] as const;
const kindLabel = (k: string | null | undefined) => KIND_OPTIONS.find(o => o.value === k)?.label ?? (k ?? "—");
const WEEKDAY_LABELS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

// Situação derivada para exibição: distingue pendente de confirmação,
// confirmado na origem e horários já decorridos.
function slotDisplay(slot: MirrorSlot): { label: string; tone: string } {
  if ((slot.pending_requests ?? 0) > 0) return { label: "Pendente de confirmação", tone: "text-amber-700" };
  if (slot.appointment?.status === "CONFIRMED") return { label: "Confirmado na origem", tone: "text-emerald-700" };
  const base = slotStatusLabel[slot.status] ?? slot.status;
  if (slot.status === "AVAILABLE" && new Date(slot.starts_at).getTime() < Date.now()) {
    return { label: "Passado", tone: "text-muted-foreground" };
  }
  return { label: base, tone: slot.status === "AVAILABLE" ? "text-emerald-700" : "" };
}

const sourceLabel: Record<string, string> = { XCLINIC: "XClinic", XCLINIC_DEMO: "XClinic (demo)", WA_AKG: "WhatsApp" };

const identificationLabel: Record<string, string> = {
  UNVERIFIED: "Não verificada",
  CANDIDATE: "Candidata",
  CONFIRMED: "Confirmada",
  MANUAL: "Conferida manualmente",
};

const modalityLabel = (r: { modality: string; convenio_name?: string | null }) =>
  r.modality === "CONVENIO" ? `Convênio${r.convenio_name ? ` — ${r.convenio_name}` : ""}` : "Particular";

const consultationTypeLabel = (t: string | null) =>
  t === "RETORNO" ? "Retorno" : t === "PRIMEIRA" ? "Primeira consulta" : "—";

async function api<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Falha ao consultar a agenda.");
  return result;
}

export function ClinicMirror({ view = "agenda" }: { view?: "agenda" | "settings" | "pendencias" }) {
  const router = useRouter();
  const [data, setData] = useState<MirrorData>(EMPTY);
  const [waiting, setWaiting] = useState<WaitingConversation[]>([]);
  const { sessionId: activeSessionId, setSessionId: setActiveSessionId } = useSession();
  const [status, setStatus] = useState("");
  const [date, setDate] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }));
  const spDate = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400000).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const [genFrom, setGenFrom] = useState(() => spDate(0));
  const [genTo, setGenTo] = useState(() => spDate(30));
  const [professionalId, setProfessionalId] = useState("");
  const [specialtyId, setSpecialtyId] = useState("");
  const [slotStatus, setSlotStatus] = useState("");
  const [slotSource, setSlotSource] = useState("");
  // Seleção múltipla para alteração pontual em lote (agenda única).
  const [selectedSlots, setSelectedSlots] = useState<Set<string>>(new Set());
  const [bulkKind, setBulkKind] = useState("CONSULTA");
  const [bulkProcedureId, setBulkProcedureId] = useState("");
  const [bulkDuration, setBulkDuration] = useState("");
  const [bulkNote, setBulkNote] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMessage, setBulkMessage] = useState("");
  const [requestQuery, setRequestQuery] = useState("");
  const [requestProfessionalId, setRequestProfessionalId] = useState("");
  const [requestSpecialtyId, setRequestSpecialtyId] = useState("");
  const [requestDate, setRequestDate] = useState("");
  const [requestConfirmation, setRequestConfirmation] = useState("");
  const [calView, setCalView] = useState<CalView>("day");
  // Abas da agenda: apenas organização visual — todo o estado (data,
  // filtros, seleções) permanece no componente e sobrevive à troca.
  const [agendaTab, setAgendaTab] = useState<"calendar" | "day" | "requests">("calendar");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [expandedRequest, setExpandedRequest] = useState<string | null>(null);
  const requestsSectionRef = useRef<HTMLElement | null>(null);
  const [requestDetail, setRequestDetail] = useState<RequestDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [actionValue, setActionValue] = useState("RECEIVED");
  const [actionNote, setActionNote] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  // Agenda dinâmica — classificação por horário
  const [classEditing, setClassEditing] = useState<string | null>(null);
  const [classKind, setClassKind] = useState("CONSULTA");
  const [classProcedureId, setClassProcedureId] = useState("");
  const [classDuration, setClassDuration] = useState("");
  const [classNote, setClassNote] = useState("");
  const [classBusy, setClassBusy] = useState(false);
  const [classMessage, setClassMessage] = useState("");
  const [slotHistory, setSlotHistory] = useState<Record<string, ClassificationEvent[]>>({});
  const [historyOpen, setHistoryOpen] = useState<string | null>(null);
  // Programação semanal + catálogo
  const [rules, setRules] = useState<ScheduleRule[]>([]);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [ruleForm, setRuleForm] = useState({ professionalId: "", weekday: 1, windowStart: "", windowEnd: "", classification: "CONSULTA", procedureId: "", durationMinutes: "", intervalMinutes: "", validFrom: "", validTo: "", note: "" });
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [catalogForm, setCatalogForm] = useState({ kind: "PROCEDURE", name: "", code: "", modalidade: "", synonyms: "" });
  // Administração do catálogo: listas completas (inclui inativos) por
  // tipo — a tabela de especialidades abaixo passa a usar esta fonte
  // para refletir ativação/desativação imediatamente.
  const [adminCatalog, setAdminCatalog] = useState<{ procedures: CatalogItem[]; professionals: CatalogItem[]; specialties: CatalogItem[] }>({ procedures: [], professionals: [], specialties: [] });
  const [editingItem, setEditingItem] = useState<{ id: string; kind: string; name: string; modality: string; modalityConsulta: string; modalityExame: string; synonyms: string } | null>(null);
  const [detailsItemId, setDetailsItemId] = useState<string | null>(null);
  // O painel de edição fica no topo da seção — rola até ele para que
  // "Editar" nas tabelas inferiores (médicos, especialidades) seja
  // visível sem o usuário precisar procurar.
  useEffect(() => {
    if (editingItem) document.getElementById("catalog-edit-panel")?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [editingItem]);
  // Vínculos médico × especialidade (somente profissionais XCLINIC reais)
  const [profSpecLinks, setProfSpecLinks] = useState<CatalogItem[]>([]);
  const [linkForm, setLinkForm] = useState({ professionalId: "", specialtyId: "", padrao: false });
  const [agendaBusy, setAgendaBusy] = useState(false);
  const [agendaMessage, setAgendaMessage] = useState("");


  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (status) params.set("status", status);
      if (date) params.set("date", date);
      if (requestQuery.trim()) params.set("rq", requestQuery.trim());
      if (requestProfessionalId) params.set("professional_id", requestProfessionalId);
      if (requestSpecialtyId) params.set("specialty_id", requestSpecialtyId);
      if (requestDate) params.set("request_date", requestDate);
      if (requestConfirmation) params.set("confirmation", requestConfirmation);
      if (date) params.set("view", calView);
      const result = await api<MirrorData>(`/api/clinic/mirror?${params}`);
      setData({ ...EMPTY, ...result, catalog: result.catalog ?? EMPTY.catalog, agenda: result.agenda ?? EMPTY.agenda });
      // Fila de atendimento humano (aba Pendências): vive no journal do
      // WhatsApp, não no espelho da agenda — endpoint separado.
      if (view === "pendencias") {
        try {
          const w = await api<{ items: WaitingConversation[] }>("/api/clinic/mirror/waiting");
          setWaiting(w.items ?? []);
        } catch {
          setWaiting([]);
        }
      } else {
        setWaiting([]);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [status, date, requestQuery, requestProfessionalId, requestSpecialtyId, requestDate, requestConfirmation, calView, view]);

  useEffect(() => { void load(); }, [load]);

  const loadRules = useCallback(async () => {
    setRulesLoading(true);
    try {
      const res = await api<{ rules: ScheduleRule[] }>("/api/clinic/agenda/rules?all=1");
      setRules(res.rules ?? []);
    } catch {
      setRules([]);
    } finally {
      setRulesLoading(false);
    }
  }, []);

  useEffect(() => { void loadRules(); }, [loadRules]);

  const loadLinks = useCallback(async () => {
    try {
      const res = await api<{ items: CatalogItem[] }>("/api/clinic/catalog?kind=PROFESSIONAL_SPECIALTY");
      setProfSpecLinks(res.items ?? []);
    } catch {
      setProfSpecLinks([]);
    }
  }, []);

  useEffect(() => { void loadLinks(); }, [loadLinks]);

  const saveLink = useCallback(async () => {
    setAgendaBusy(true);
    setAgendaMessage("");
    try {
      const res = await fetch("/api/clinic/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "PROFESSIONAL_SPECIALTY",
          professionalId: linkForm.professionalId,
          specialtyId: linkForm.specialtyId,
          padrao: linkForm.padrao,
        }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || "Não foi possível gravar o vínculo.");
      setAgendaMessage(result.created ? "Vínculo criado." : "Vínculo já existia — padrão atualizado.");
      setLinkForm(f => ({ ...f, specialtyId: "", padrao: false }));
      await loadLinks();
      await load();
    } catch (e) {
      setAgendaMessage((e as Error).message);
    } finally {
      setAgendaBusy(false);
    }
  }, [linkForm, loadLinks, load]);

  const saveLinkAsDefault = useCallback(async (professionalId: string, specialtyId: string) => {
    setAgendaBusy(true);
    setAgendaMessage("");
    try {
      const res = await fetch("/api/clinic/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "PROFESSIONAL_SPECIALTY", professionalId, specialtyId, padrao: true }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || "Não foi possível definir o padrão.");
      setAgendaMessage("Especialidade padrão atualizada.");
      await loadLinks();
      await load();
    } catch (e) {
      setAgendaMessage((e as Error).message);
    } finally {
      setAgendaBusy(false);
    }
  }, [loadLinks, load]);

  const removeLink = useCallback(async (linkId: string) => {
    if (!window.confirm("Remover este vínculo médico × especialidade?")) return;
    setAgendaBusy(true);
    setAgendaMessage("");
    try {
      const res = await fetch(`/api/clinic/catalog?id=${encodeURIComponent(linkId)}`, { method: "DELETE" });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || "Não foi possível remover o vínculo.");
      setAgendaMessage("Vínculo removido.");
      await loadLinks();
      await load();
    } catch (e) {
      setAgendaMessage((e as Error).message);
    } finally {
      setAgendaBusy(false);
    }
  }, [loadLinks, load]);

  const updateSpecialty = useCallback(async (id: string, patch: { name?: string; active?: boolean }) => {
    setAgendaBusy(true);
    setAgendaMessage("");
    try {
      const res = await fetch("/api/clinic/catalog", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...patch }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || "Não foi possível atualizar a especialidade.");
      setAgendaMessage("Especialidade atualizada.");
      await load();
    } catch (e) {
      setAgendaMessage((e as Error).message);
    } finally {
      setAgendaBusy(false);
    }
  }, [load]);

  const loadAdminCatalog = useCallback(async () => {
    const fetchKind = async (kind: string) => {
      try {
        const res = await api<{ items: CatalogItem[] }>(`/api/clinic/catalog?kind=${kind}&all=1`);
        return res.items ?? [];
      } catch {
        return [];
      }
    };
    const [procedures, professionals, specialties] = await Promise.all([
      fetchKind("PROCEDURE"),
      fetchKind("PROFESSIONAL"),
      fetchKind("SPECIALTY"),
    ]);
    setAdminCatalog({ procedures, professionals, specialties });
  }, []);

  useEffect(() => { void loadAdminCatalog(); }, [loadAdminCatalog]);

  const patchCatalogItem = useCallback(async (body: Record<string, unknown>, okMsg: string) => {
    setAgendaBusy(true);
    setAgendaMessage("");
    try {
      const res = await fetch("/api/clinic/catalog", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || "Não foi possível atualizar o item.");
      setAgendaMessage(okMsg);
      setEditingItem(null);
      await Promise.all([loadAdminCatalog(), load()]);
    } catch (e) {
      setAgendaMessage((e as Error).message);
    } finally {
      setAgendaBusy(false);
    }
  }, [loadAdminCatalog, load]);

  const toggleCatalogActive = useCallback((item: CatalogItem) => {
    const next = item.active === false;
    void patchCatalogItem({ id: item.id, active: next }, next ? "Item ativado." : "Item desativado — a IA deixará de ofertá-lo.");
  }, [patchCatalogItem]);

  const startEditItem = useCallback((item: CatalogItem) => {
    setAgendaMessage("");
    setDetailsItemId(null);
    const attrs = item.attributes ?? {};
    const legacy = (attrs.modalidade as string) ?? "";
    setEditingItem({
      id: item.id,
      kind: item.kind,
      name: item.name,
      modality: legacy,
      // Médico: mostra a modalidade efetiva por contexto (chave
      // específica ?? legado) para o atendente ver o que vale hoje.
      modalityConsulta: (attrs.modalidade_consulta as string) ?? legacy,
      modalityExame: (attrs.modalidade_exame as string) ?? legacy,
      synonyms: Array.isArray(attrs.synonyms) ? (attrs.synonyms as string[]).join(", ") : "",
    });
  }, []);

  const saveItemEdit = useCallback(() => {
    if (!editingItem) return;
    const body: Record<string, unknown> = { id: editingItem.id };
    if (editingItem.kind === "PROFESSIONAL") {
      // Médico: modalidade por contexto — consulta e exame são
      // independentes (ex.: consulta particular + exame convênio).
      body.modalityConsulta = editingItem.modalityConsulta || null;
      body.modalityExame = editingItem.modalityExame || null;
    } else {
      body.modality = editingItem.modality || null;
      body.name = editingItem.name.trim();
      if (editingItem.kind === "PROCEDURE") {
        body.synonyms = editingItem.synonyms.split(",").map(s => s.trim()).filter(Boolean);
      }
    }
    void patchCatalogItem(body, "Item atualizado.");
  }, [editingItem, patchCatalogItem]);

  const deleteCatalogEntry = useCallback(async (item: CatalogItem) => {
    const origem = item.source === "XCLINIC" ? "sincronizado do XClinic" : item.source === "XCLINIC_DEMO" ? "DEMO (fixture)" : "cadastro WA_AKG";
    const suppressed = item.source !== "WA_AKG";
    const warn = suppressed
      ? `\n\nEste item é ${origem}. A exclusão será lógica: ele ficará inativo e o sincronismo não o recriará. O registro permanece no banco para preservar histórico.`
      : "";
    if (!window.confirm(`Excluir "${item.name}" (${origem})?${warn}`)) return;
    setAgendaBusy(true);
    setAgendaMessage("");
    try {
      const res = await fetch(`/api/clinic/catalog?item=${encodeURIComponent(item.id)}`, { method: "DELETE" });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || "Não foi possível excluir o item.");
      setAgendaMessage(result.suppressed ? "Item desativado e suprimido — o sincronismo não o recriará." : "Item excluído.");
      setEditingItem(null);
      await Promise.all([loadAdminCatalog(), load()]);
    } catch (e) {
      setAgendaMessage((e as Error).message);
    } finally {
      setAgendaBusy(false);
    }
  }, [loadAdminCatalog, load]);

  // Tabela admin de médicos: somente os que refletem a agenda real
  // (XCLINIC ativo). Itens inativos do sync e DEMO/WA_AKG ficam fora —
  // continuam existindo no banco, apenas não poluem a gestão.
  const adminAgendaProfessionals = useMemo(
    () => adminCatalog.professionals.filter(p => p.source === "XCLINIC" && p.active !== false),
    [adminCatalog.professionals],
  );

  const procedureNames = useMemo(
    () => new Map((data.catalog.procedures ?? []).map(p => [p.id, p.name])),
    [data.catalog.procedures],
  );

  const openClassEditor = useCallback((s: MirrorSlot) => {
    setClassMessage("");
    setClassEditing(s.id);
    setClassKind(s.classification?.classification ?? s.effective_kind ?? "CONSULTA");
    setClassProcedureId(s.classification?.procedure_id ?? s.effective_procedure_id ?? "");
    setClassDuration(s.classification?.duration_minutes != null ? String(s.classification.duration_minutes) : (s.effective_duration_minutes != null ? String(s.effective_duration_minutes) : ""));
    setClassNote(s.classification?.note ?? "");
    if (!slotHistory[s.id]) void toggleHistory(s.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleHistory = useCallback(async (slotId: string) => {
    setHistoryOpen(prev => (prev === slotId ? null : slotId));
    if (slotHistory[slotId]) return;
    try {
      const res = await api<{ events: ClassificationEvent[] }>(`/api/clinic/slots/history?slot_id=${encodeURIComponent(slotId)}`);
      setSlotHistory(prev => ({ ...prev, [slotId]: res.events ?? [] }));
    } catch {
      setSlotHistory(prev => ({ ...prev, [slotId]: [] }));
    }
  }, [slotHistory]);

  const saveClassification = useCallback(async (slot: MirrorSlot) => {
    setClassBusy(true);
    setClassMessage("");
    try {
      await fetch("/api/clinic/slots/classification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotId: slot.id,
          classification: classKind,
          procedureId: ["EXAME", "PROCEDIMENTO"].includes(classKind) ? (classProcedureId || null) : null,
          durationMinutes: classDuration ? Number(classDuration) : null,
          note: classNote.trim() || null,
        }),
      }).then(async res => {
        const result = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(result.error || "Não foi possível salvar.");
      });
      setClassMessage("Classificação salva — já vale para a IA e para a agenda.");
      setClassEditing(null);
      await Promise.all([load(), loadRules()]);
    } catch (e) {
      setClassMessage((e as Error).message);
    } finally {
      setClassBusy(false);
    }
  }, [classKind, classProcedureId, classDuration, classNote, load, loadRules]);

  const clearClassification = useCallback(async (slot: MirrorSlot) => {
    if (!window.confirm("Remover a classificação manual? O horário volta à classe original do sistema.")) return;
    setClassBusy(true);
    setClassMessage("");
    try {
      await fetch("/api/clinic/slots/classification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slotId: slot.id, clear: true }),
      }).then(async res => {
        const result = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(result.error || "Não foi possível remover.");
      });
      setClassEditing(null);
      await load();
    } catch (e) {
      setClassMessage((e as Error).message);
    } finally {
      setClassBusy(false);
    }
  }, [load]);

  const saveRule = useCallback(async () => {
    setAgendaBusy(true);
    setAgendaMessage("");
    try {
      const res = await fetch("/api/clinic/agenda/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingRuleId ?? undefined,
          professionalId: ruleForm.professionalId,
          weekday: Number(ruleForm.weekday),
          windowStart: ruleForm.windowStart,
          windowEnd: ruleForm.windowEnd,
          classification: ruleForm.classification,
          procedureId: ["EXAME", "PROCEDIMENTO"].includes(ruleForm.classification) ? (ruleForm.procedureId || null) : null,
          durationMinutes: ruleForm.durationMinutes ? Number(ruleForm.durationMinutes) : null,
          intervalMinutes: ruleForm.intervalMinutes ? Number(ruleForm.intervalMinutes) : null,
          validFrom: ruleForm.validFrom || null,
          validTo: ruleForm.validTo || null,
          note: ruleForm.note.trim() || null,
        }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || "Não foi possível salvar a programação.");
      setAgendaMessage(editingRuleId ? "Programação atualizada." : "Programação salva.");
      setEditingRuleId(null);
      setRuleForm(f => ({ ...f, windowStart: "", windowEnd: "", procedureId: "", durationMinutes: "", intervalMinutes: "", validFrom: "", validTo: "", note: "" }));
      await loadRules();
    } catch (e) {
      setAgendaMessage((e as Error).message);
    } finally {
      setAgendaBusy(false);
    }
  }, [ruleForm, editingRuleId, loadRules]);

  const editRule = useCallback((r: ScheduleRule) => {
    setEditingRuleId(r.id);
    setRuleForm({
      professionalId: r.professional_id,
      weekday: r.weekday,
      windowStart: r.window_start.slice(0, 5),
      windowEnd: r.window_end.slice(0, 5),
      classification: r.classification,
      procedureId: r.procedure_id ?? "",
      durationMinutes: r.duration_minutes != null ? String(r.duration_minutes) : "",
      intervalMinutes: r.interval_minutes != null ? String(r.interval_minutes) : "",
      validFrom: r.valid_from ?? "",
      validTo: r.valid_to ?? "",
      note: r.note ?? "",
    });
    setAgendaMessage("");
  }, []);

  const cancelRuleEdit = useCallback(() => {
    setEditingRuleId(null);
    setRuleForm(f => ({ ...f, professionalId: "", windowStart: "", windowEnd: "", procedureId: "", durationMinutes: "", intervalMinutes: "", validFrom: "", validTo: "", note: "" }));
    setAgendaMessage("");
  }, []);

  const deactivateRule = useCallback(async (id: string) => {
    if (!window.confirm("Desativar esta programação? Os horários já gerados não são removidos.")) return;
    await fetch(`/api/clinic/agenda/rules?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    await loadRules();
  }, [loadRules]);

  const materializeRange = useCallback(async () => {
    setAgendaBusy(true);
    setAgendaMessage("");
    try {
      const res = await fetch("/api/clinic/agenda/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "materialize_range", from: genFrom, to: genTo }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || "Falha ao gerar a agenda.");
      const skipped = (result.skippedRules ?? []).length;
      setAgendaMessage(`Agenda gerada de ${result.from} a ${result.to}: ${result.generated} horário(s) em ${result.days} dia(s)${skipped ? `, ${skipped} regra(s)/dia(s) ignorada(s)` : ""}.`);
      await load();
    } catch (e) {
      setAgendaMessage((e as Error).message);
    } finally {
      setAgendaBusy(false);
    }
  }, [genFrom, genTo, load]);

  const createCatalogItem = useCallback(async () => {
    setAgendaBusy(true);
    setAgendaMessage("");
    try {
      const res = await fetch("/api/clinic/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: catalogForm.kind,
          name: catalogForm.name.trim(),
          code: catalogForm.code.trim() || undefined,
          attributes: catalogForm.kind === "PROCEDURE"
            ? {
                ...(catalogForm.modalidade ? { modalidade: catalogForm.modalidade } : {}),
                ...(catalogForm.synonyms.trim() ? { synonyms: catalogForm.synonyms.split(",").map(s => s.trim()).filter(Boolean) } : {}),
              }
            : undefined,
        }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || "Não foi possível cadastrar.");
      setAgendaMessage(result.created ? "Item cadastrado." : "Item já existia — reutilizado.");
      setCatalogForm(f => ({ ...f, name: "", code: "", modalidade: "", synonyms: "" }));
      await Promise.all([loadAdminCatalog(), load()]);
    } catch (e) {
      setAgendaMessage((e as Error).message);
    } finally {
      setAgendaBusy(false);
    }
  }, [catalogForm, loadAdminCatalog, load]);

  const catalogModalityOf = useCallback((item: CatalogItem) => (item.attributes?.modalidade as string) ?? "", []);
  const modalityText = useCallback((m: string) => m === "CONVENIO" ? "Convênio" : m === "PARTICULAR" ? "Particular" : m === "AMBAS" ? "Ambas" : "—", []);
  const catalogModalityLabel = useCallback((item: CatalogItem) => {
    const m = catalogModalityOf(item);
    return m === "CONVENIO" ? "Convênio" : m === "PARTICULAR" ? "Particular" : m === "AMBAS" ? "Ambas" : "Não configurada";
  }, [catalogModalityOf]);
  // Médico: modalidade por contexto (consulta/exame) com fallback
  // para o campo legado `modalidade`.
  const professionalModalityLabel = useCallback((item: CatalogItem) => {
    const attrs = item.attributes ?? {};
    const legacy = (attrs.modalidade as string) ?? "";
    const consulta = (attrs.modalidade_consulta as string) ?? legacy;
    const exame = (attrs.modalidade_exame as string) ?? legacy;
    if (!consulta && !exame) return "Não configurada";
    return `Consulta: ${modalityText(consulta)} · Exame: ${modalityText(exame)}`;
  }, [modalityText]);
  const catalogSourceLabel = useCallback((item: CatalogItem) => {
    const s = item.source ?? "";
    if (s === "XCLINIC") return "XClinic";
    if (s === "XCLINIC_DEMO") return "DEMO";
    return "WA-AKG";
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    setDetailError("");
    setRequestDetail(null);
    try {
      setRequestDetail(await api<RequestDetail>(`/api/clinic/mirror/requests/${id}`));
    } catch (e) {
      setDetailError((e as Error).message);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const toggleRequest = useCallback((id: string) => {
    setActionMessage("");
    setActionNote("");
    setActionValue("RECEIVED");
    if (expandedRequest === id) {
      setExpandedRequest(null);
      setRequestDetail(null);
      return;
    }
    setExpandedRequest(id);
    void loadDetail(id);
  }, [expandedRequest, loadDetail]);

  // Cartão do kanban (aba Pendências) navega para a agenda com a ficha
  // da solicitação aberta — as ações de recepção ficam na tabela.
  const openKanbanRequest = useCallback((id: string) => {
    router.push(`/dashboard/clinic/mirror?request=${id}`);
  }, [router]);

  // Conversa aguardando recepção: troca a sessão WhatsApp ativa (cookie)
  // quando necessário e abre o chat direto no JID do paciente.
  const openWaiting = useCallback((item: { sessionId: string; jid: string }) => {
    if (activeSessionId !== item.sessionId) setActiveSessionId(item.sessionId);
    router.push(chatJidToPath(item.jid));
  }, [activeSessionId, setActiveSessionId, router]);

  // Atalho ?request=<id>: abre a ficha correspondente na tabela de
  // solicitações e remove o parâmetro da URL.
  useEffect(() => {
    if (view !== "agenda") return;
    const id = new URLSearchParams(window.location.search).get("request");
    if (!id) return;
    window.history.replaceState(null, "", window.location.pathname);
    setAgendaTab("requests");
    toggleRequest(id);
    // A seção só existe no DOM depois que a aba renderiza — rola com
    // um pequeno atraso para o scrollIntoView encontrar o elemento.
    const timer = setTimeout(() => requestsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const submitAction = useCallback(async () => {
    if (!expandedRequest) return;
    if (actionValue === "CANCELLED" && !window.confirm("Cancelar esta solicitação? A ação fica registrada no histórico. Solicitações já confirmadas não podem ser canceladas por aqui.")) return;
    setActionBusy(true);
    setActionMessage("");
    try {
      const response = await fetch(`/api/clinic/mirror/requests/${expandedRequest}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: actionValue, note: actionNote.trim() || undefined }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Não foi possível registrar a ação.");
      setActionMessage(actionValue === "CANCELLED" ? "Solicitação cancelada e registrada no histórico." : "Acompanhamento registrado no histórico.");
      setActionNote("");
      await Promise.all([loadDetail(expandedRequest), load()]);
    } catch (e) {
      setActionMessage((e as Error).message);
    } finally {
      setActionBusy(false);
    }
  }, [expandedRequest, actionValue, actionNote, loadDetail, load]);

  const nameOf = useCallback(
    (map: Map<string, string>, id: string | null | undefined) => (id ? map.get(id) ?? id.slice(0, 8) : "—"),
    [],
  );

  // Profissionais que refletem a agenda real: SOMENTE os sincronizados
  // do XClinic (source="XCLINIC", já filtrados a active=true pelo
  // catálogo). Itens DEMO/WA_AKG nunca aparecem nas listas de agenda —
  // a identidade oficial é MED:* proveniente do XClinic.
  const medProfessionals = useMemo(
    () => data.catalog.professionals.filter(p => p.source === "XCLINIC" && (p.source_id ?? "").startsWith("MED:")),
    [data.catalog.professionals],
  );
  const professionalNames = useMemo(
    () => new Map(data.catalog.professionals.map(p => [p.id, p.name])),
    [data.catalog.professionals],
  );
  const specialtyNames = useMemo(
    () => new Map(data.catalog.specialties.map(s => [s.id, s.name])),
    [data.catalog.specialties],
  );
  // Kanban da aba Pendências filtrado pela data-âncora (padrão: hoje,
  // o mesmo estado `date` da agenda). Solicitações sem horário
  // reservado não têm data — aparecem em qualquer filtro.
  const kanbanDayItems = useMemo(() => {
    const day = date;
    return (data.kanban ?? []).filter(it => {
      if (!it.slot_starts_at) return true;
      const d = new Date(Date.parse(it.slot_starts_at) - 3 * 3_600_000).toISOString().slice(0, 10);
      return d === day;
    });
  }, [data.kanban, date]);
  // Conversas aguardando atendimento humano entram como cartões na
  // coluna "Aguardando atendimento" — não têm data de agenda, então
  // aparecem em qualquer filtro de data (slot_starts_at = null).
  const kanbanItems = useMemo<KanbanItem[]>(() => {
    const conversations: KanbanItem[] = waiting.map(w => ({
      id: `wa:${w.sessionId}:${w.jid}`,
      stage: "WAITING_ATTENDANCE",
      status: "WAITING",
      patient_id: "",
      patient_name: w.notify || w.name || `+${w.phone}`,
      professional_id: null,
      specialty_id: null,
      slot_starts_at: null,
      service: w.lastMessage?.content || "Conversa no WhatsApp",
      modality: "PARTICULAR",
      consultation_type: null,
      conflict_note: null,
      created_at: w.lastMessage?.timestamp ?? new Date().toISOString(),
      campaign: null,
      conversation: { sessionId: w.sessionId, jid: w.jid },
    }));
    return [...kanbanDayItems, ...conversations];
  }, [kanbanDayItems, waiting]);
  const openKanbanItem = useCallback((item: KanbanItem) => {
    if (item.conversation) {
      openWaiting(item.conversation);
      return;
    }
    openKanbanRequest(item.id);
  }, [openWaiting, openKanbanRequest]);
  // Vínculos só podem apontar para profissionais reais do XClinic —
  // registros DEMO (XCLINIC_DEMO/WA_AKG) nunca aparecem no seletor.
  const realProfessionals = useMemo(
    () => data.catalog.professionals.filter(p => p.source === "XCLINIC" && p.active !== false),
    [data.catalog.professionals],
  );
  const realProfessionalIds = useMemo(
    () => new Set(realProfessionals.map(p => p.id)),
    [realProfessionals],
  );
  const linkRows = useMemo(
    () => profSpecLinks
      .filter(l => !l.professional_id || realProfessionalIds.has(l.professional_id))
      .map(l => ({
        ...l,
        professionalName: l.professional_id ? nameOf(professionalNames, l.professional_id) : "—",
        specialtyName: l.specialty_id ? nameOf(specialtyNames, l.specialty_id) : "—",
        isPadrao: (l.attributes?.padrao as string | undefined) === "S",
      })),
    [profSpecLinks, professionalNames, specialtyNames, nameOf, realProfessionalIds],
  );
  const patientNames = useMemo(
    () => new Map(data.patients.map(p => [p.id, p.full_name])),
    [data.patients],
  );

  // Regras exibidas: somente profissionais da agenda sincronizada
  // (XCLINIC ativos). Regras de profissionais DEMO/sem agenda ficam
  // fora da grade — continuam no banco, apenas não poluem a tela.
  const visibleRules = useMemo(
    () => rules
      .filter(r => realProfessionalIds.has(r.professional_id))
      .filter(r => !professionalId || r.professional_id === professionalId),
    [rules, professionalId, realProfessionalIds],
  );

  const visibleSlots = useMemo(() => data.agenda.slots.filter(s => {
    if (professionalId && s.professional_id !== professionalId) return false;
    if (specialtyId && (s.effective_specialty_id ?? s.specialty_id) !== specialtyId) return false;
    // Visão padrão = agenda ativa: cancelados/passados ficam fora para
    // não poluir o dia (restos de grades antigas do XClinic).
    if (!slotStatus && (s.status === "CANCELLED" || s.status === "PAST")) return false;
    if (slotStatus && s.status !== slotStatus) return false;
    if (slotSource && s.source !== slotSource) return false;
    return true;
  }), [data.agenda.slots, professionalId, specialtyId, slotStatus, slotSource]);

  // Selecionáveis: slots que ainda podem ser reclassificados.
  const selectableSlots = useMemo(
    () => visibleSlots.filter(s => !["PAST", "CANCELLED"].includes(s.status)),
    [visibleSlots],
  );
  const allSelectableChecked = selectableSlots.length > 0 && selectableSlots.every(s => selectedSlots.has(s.id));

  const toggleSlotSelection = useCallback((id: string) => {
    setSelectedSlots(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const toggleAllSelectable = useCallback(() => {
    setSelectedSlots(prev => {
      const next = new Set(prev);
      if (allSelectableChecked) selectableSlots.forEach(s => next.delete(s.id));
      else selectableSlots.forEach(s => next.add(s.id));
      return next;
    });
  }, [allSelectableChecked, selectableSlots]);

  // Alteração pontual em lote: grava override por slot — a programação
  // padrão (regras) continua valendo nos demais dias/horários.
  const applyBulkClassification = useCallback(async (clear = false) => {
    if (!selectedSlots.size) return;
    setBulkBusy(true);
    setBulkMessage("");
    try {
      const res = await fetch("/api/clinic/slots/classification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotIds: [...selectedSlots],
          clear,
          classification: clear ? undefined : bulkKind,
          procedureId: !clear && ["EXAME", "PROCEDIMENTO"].includes(bulkKind) ? (bulkProcedureId || null) : null,
          durationMinutes: !clear && bulkDuration ? Number(bulkDuration) : null,
          note: bulkNote.trim() || null,
        }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || "Não foi possível aplicar.");
      const failed = (result.failed ?? []).length;
      setBulkMessage(clear
        ? `Padrão restaurado em ${result.ok ?? 0} horário(s)${failed ? `, ${failed} falha(s)` : ""}.`
        : `Classificação aplicada em ${result.ok ?? 0} horário(s)${failed ? `, ${failed} falha(s)` : ""}.`);
      setSelectedSlots(new Set());
      await load();
    } catch (e) {
      setBulkMessage((e as Error).message);
    } finally {
      setBulkBusy(false);
    }
  }, [selectedSlots, bulkKind, bulkProcedureId, bulkDuration, bulkNote, load]);

  const dayAppointments = useMemo(() => {
    if (!date) return data.agenda.appointments;
    return data.agenda.appointments.filter(a => {
      const at = a.slot?.starts_at;
      return at ? new Date(at).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) === date : false;
    });
  }, [data.agenda.appointments, date]);

  const lastSync = useMemo(() => {
    const times = data.sync.map(s => s.last_success_at).filter((t): t is string => Boolean(t));
    return times.length ? times.sort().at(-1)! : null;
  }, [data.sync]);

  const syncExportFailed = useMemo(
    () => data.sync.some(s => s.entity === "export" && s.last_status === "FAILED"),
    [data.sync],
  );

  const selectClass = "h-10 rounded-md border bg-background px-3 text-sm";

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold"><CalendarClock /> {view === "settings" ? "Configurações de agendas" : view === "pendencias" ? "Pendências" : "Agenda da clínica"}</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Base operacional Supabase{lastSync ? ` · última sincronização ${formatDate(lastSync)}` : " · aguardando primeira sincronização"}
          </p>
        </div>
        <Button variant="outline" onClick={() => void load()} disabled={loading}>
          <RefreshCw className="mr-2 h-4 w-4" />Atualizar
        </Button>
      </header>

      {syncExportFailed && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          SQL Server indisponível — a agenda exibida é o último espelho sincronizado
          {lastSync ? ` em ${formatDate(lastSync)}` : ""}. Novas alterações na origem não estão sendo importadas.
        </div>
      )}

      <div className="rounded-xl border border-blue-300 bg-blue-50 p-4 text-sm text-blue-950">
        <strong>Agenda espelhada</strong>
        <p>
          Horários sincronizados do XClinic/SQL Server. Solicitações do WhatsApp nascem como{" "}
          <em>Pendentes</em> e nunca são confirmadas automaticamente — a confirmação oficial
          acontece na recepção. Quando o SQL Server estiver indisponível, esta agenda continua
          disponível e os horários permanecem sujeitos à confirmação.
        </p>
      </div>

      {error && <p role="alert" className="rounded-lg border border-red-400 p-3 text-red-600">{error}</p>}

      {view === "agenda" && (
        <div className="flex gap-1 overflow-x-auto border-b" role="tablist" aria-label="Seções da agenda">
          {([
            { id: "calendar", label: "Calendário da agenda", icon: CalendarDays },
            { id: "day", label: "Agenda do dia", icon: CalendarClock },
            { id: "requests", label: "Solicitações de agendamento", icon: Inbox },
          ] as const).map(t => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={agendaTab === t.id}
              onClick={() => setAgendaTab(t.id)}
              className={`flex items-center gap-2 whitespace-nowrap border-b-2 px-4 py-2 text-sm font-medium transition-colors ${agendaTab === t.id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
            >
              <t.icon className="h-4 w-4" />
              {t.label}
            </button>
          ))}
        </div>
      )}

      {view === "agenda" && (<>
      {agendaTab === "calendar" && (
      <AgendaCalendar
        view={calView}
        anchorDate={date}
        slots={(data.agenda.rangeSlots ?? data.agenda.slots) as unknown as CalSlot[]}
        monthDays={data.agenda.month ?? []}
        professionalNames={professionalNames}
        professionals={medProfessionals.map(p => ({ id: p.id, name: p.name }))}
        filters={{ specialtyId, slotStatus, slotSource }}
        onNavigate={(d) => { setCalView("day"); setDate(d); }}
        onViewChange={setCalView}
      />
      )}
      {agendaTab === "day" && (<>
      {data.kpis && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {([
            { label: "Agendamentos do dia", value: data.kpis.total, icon: CalendarDays, cls: "text-primary" },
            { label: "Confirmados", value: data.kpis.confirmed, icon: CheckCircle2, cls: "text-emerald-600" },
            { label: "Pendentes de confirmação", value: data.kpis.pending, icon: Clock, cls: "text-amber-600" },
            { label: "Cancelados", value: data.kpis.cancelled, icon: XCircle, cls: "text-red-600" },
            { label: "Pendências de revisão", value: data.kpis.review, icon: AlertTriangle, cls: "text-violet-600" },
          ]).map(k => (
            <div key={k.label} className="rounded-xl border bg-card p-4 flex items-center gap-3">
              <k.icon className={`h-6 w-6 shrink-0 ${k.cls}`} />
              <div>
                <p className="text-2xl font-semibold leading-none">{k.value}</p>
                <p className="text-xs text-muted-foreground mt-1">{k.label}</p>
              </div>
            </div>
          ))}
        </div>
      )}
      <section className="rounded-xl border bg-card p-5 space-y-4">
        <h2 className="text-lg font-semibold">Agenda do dia</h2>
        <div className="flex flex-wrap gap-3">
          <label className="text-sm flex flex-col">Data
            <AgendaDatePicker value={date} onChange={setDate} />
          </label>
          <label className="text-sm flex flex-col">Profissional
            <select className={`${selectClass} mt-1`} value={professionalId} onChange={e => setProfessionalId(e.target.value)}>
              <option value="">Todos</option>
              {medProfessionals.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="text-sm flex flex-col">Especialidade
            <select className={`${selectClass} mt-1`} value={specialtyId} onChange={e => setSpecialtyId(e.target.value)}>
              <option value="">Todas</option>
              {data.catalog.specialties.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label className="text-sm flex flex-col">Situação
            <select className={`${selectClass} mt-1`} value={slotStatus} onChange={e => setSlotStatus(e.target.value)}>
              <option value="">Ativos (sem cancelados/passados)</option>
              {Object.entries(slotStatusLabel).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <label className="text-sm flex flex-col">Origem
            <select className={`${selectClass} mt-1`} value={slotSource} onChange={e => setSlotSource(e.target.value)}>
              <option value="">Todas</option>
              <option value="XCLINIC">XClinic (real)</option>
              <option value="WA_AKG">Gerados WA-AKG</option>
              <option value="XCLINIC_DEMO">XClinic (demo)</option>
            </select>
          </label>
        </div>
        {selectedSlots.size > 0 && (
          <div className="flex flex-wrap items-end gap-3 rounded-lg border border-blue-300 bg-blue-50 p-3">
            <span className="text-sm font-medium self-center">{selectedSlots.size} horário(s) selecionado(s) — alteração pontual:</span>
            <label className="text-sm flex flex-col">Tipo
              <select className={`${selectClass} mt-1`} value={bulkKind} onChange={e => setBulkKind(e.target.value)}>
                {KIND_OPTIONS.map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            </label>
            {["EXAME", "PROCEDIMENTO"].includes(bulkKind) && (
              <label className="text-sm flex flex-col">Exame/Procedimento
                <select className={`${selectClass} mt-1`} value={bulkProcedureId} onChange={e => setBulkProcedureId(e.target.value)}>
                  <option value="">— Nenhum específico —</option>
                  {(data.catalog.procedures ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            )}
            <label className="text-sm flex flex-col">Duração (min)
              <Input type="number" min={1} value={bulkDuration} onChange={e => setBulkDuration(e.target.value)} className="mt-1 w-24" placeholder="padrão" />
            </label>
            <label className="text-sm flex flex-col flex-1 min-w-40">Observação
              <Input value={bulkNote} onChange={e => setBulkNote(e.target.value)} maxLength={500} placeholder="Opcional" className="mt-1" />
            </label>
            <Button size="sm" onClick={() => void applyBulkClassification(false)} disabled={bulkBusy}>
              {bulkBusy ? "Aplicando…" : "Aplicar"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => void applyBulkClassification(true)} disabled={bulkBusy}>
              Restaurar padrão
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelectedSlots(new Set())}>Limpar seleção</Button>
            {bulkMessage && <span className="text-sm self-center" role="status">{bulkMessage}</span>}
          </div>
        )}
        {loading ? (
          <p role="status">Consultando Supabase…</p>
        ) : visibleSlots.length === 0 ? (
          <p className="text-sm">Nenhum horário encontrado para os filtros. Se a agenda estiver vazia, a sincronização com o SQL Server ainda não rodou ou está indisponível.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-3 w-8">
                    <input type="checkbox" checked={allSelectableChecked} onChange={toggleAllSelectable} aria-label="Selecionar todos" />
                  </th>
                  <th className="p-3">Horário</th>
                  <th className="p-3">Profissional</th>
                  <th className="p-3">Especialidade</th>
                  <th className="p-3">Atendimento</th>
                  <th className="p-3">Classificação</th>
                  <th className="p-3">Paciente</th>
                  <th className="p-3">Situação</th>
                  <th className="p-3">Origem</th>
                </tr>
              </thead>
              <tbody>
                {visibleSlots.map(s => (
                  <Fragment key={s.id}>
                  <tr className="border-b">
                    <td className="p-3">
                      {["PAST", "CANCELLED"].includes(s.status) ? null : (
                        <input type="checkbox" checked={selectedSlots.has(s.id)} onChange={() => toggleSlotSelection(s.id)} aria-label={`Selecionar ${formatTime(s.starts_at)}`} />
                      )}
                    </td>
                    <td className="p-3 whitespace-nowrap">{formatTime(s.starts_at)}{s.ends_at ? `–${formatTime(s.ends_at)}` : ""}</td>
                    <td className="p-3">{nameOf(professionalNames, s.professional_id)}</td>
                    <td className="p-3">{(s.effective_specialty_id ?? s.specialty_id) ? nameOf(specialtyNames, s.effective_specialty_id ?? s.specialty_id) : "—"}</td>
                    <td className="p-3">{s.service ?? "—"}</td>
                    <td className="p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={s.effective_kind === "BLOQUEADO" ? "text-red-600 font-medium" : ""}>
                          {kindLabel(s.effective_kind)}
                        </span>
                        {s.effective_source === "override" && <span className="text-xs text-blue-700">(pontual)</span>}
                        {s.effective_source === "rule" && <span className="text-xs text-muted-foreground">(padrão)</span>}
                        {s.effective_source === "none" && <span className="text-xs text-muted-foreground">(sem classe)</span>}
                        {s.classification && s.effective_source !== "override" && <span className="text-xs text-muted-foreground">(manual)</span>}
                        {!(["PAST", "CANCELLED"].includes(s.status)) && (
                          <Button variant="ghost" size="sm" onClick={() => classEditing === s.id ? setClassEditing(null) : openClassEditor(s)}>
                            {classEditing === s.id ? "Fechar" : "Classificar"}
                          </Button>
                        )}
                      </div>
                    </td>
                    <td className="p-3">
                      {s.appointment?.patient?.full_name ?? "—"}
                      {(s.pending_request_details?.length ?? 0) > 0 && (
                        <div className="text-xs text-amber-700">
                          {s.pending_request_details!.slice(0, 2).map(d => (
                            <p key={d.id}>
                              {d.patient_name ?? "Paciente"} · protocolo {d.protocol}
                            </p>
                          ))}
                          {s.pending_request_details!.length > 2 && (
                            <p>+{s.pending_request_details!.length - 2} outra(s) solicitação(ões)</p>
                          )}
                        </div>
                      )}
                    </td>
                    <td className={`p-3 ${slotDisplay(s).tone}`}>
                      {slotDisplay(s).label}
                      {s.is_local_request && <span className="ml-2 text-xs text-amber-700">(solicitação local)</span>}
                    </td>
                    <td className="p-3">{sourceLabel[s.source] ?? s.source_slot_key}</td>
                  </tr>
                  {classEditing === s.id && (
                    <tr className="border-b bg-muted/40">
                      <td colSpan={9} className="p-4 space-y-3">
                        <div className="flex flex-wrap items-end gap-3">
                          <label className="text-sm flex flex-col">Classificação
                            <select className={`${selectClass} mt-1`} value={classKind} onChange={e => setClassKind(e.target.value)}>
                              {KIND_OPTIONS.map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
                            </select>
                          </label>
                          {["EXAME", "PROCEDIMENTO"].includes(classKind) && (
                            <label className="text-sm flex flex-col">Exame/Procedimento
                              <select className={`${selectClass} mt-1`} value={classProcedureId} onChange={e => setClassProcedureId(e.target.value)}>
                                <option value="">— Nenhum específico —</option>
                                {(data.catalog.procedures ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                              </select>
                            </label>
                          )}
                          <label className="text-sm flex flex-col">Duração (min)
                            <Input type="number" min={1} value={classDuration} onChange={e => setClassDuration(e.target.value)} className="mt-1 w-24" placeholder="padrão" />
                          </label>
                          <label className="text-sm flex flex-col flex-1 min-w-48">Observação
                            <Input value={classNote} onChange={e => setClassNote(e.target.value)} maxLength={500} placeholder="Opcional" className="mt-1" />
                          </label>
                          <Button size="sm" onClick={() => void saveClassification(s)} disabled={classBusy}>
                            {classBusy ? "Salvando…" : "Salvar"}
                          </Button>
                          {s.classification && (
                            <Button size="sm" variant="outline" onClick={() => void clearClassification(s)} disabled={classBusy}>
                              Restaurar padrão
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" onClick={() => void toggleHistory(s.id)}>
                            {historyOpen === s.id ? "Ocultar histórico" : "Histórico"}
                          </Button>
                        </div>
                        {classMessage && <p className="text-sm text-muted-foreground" role="status">{classMessage}</p>}
                        {historyOpen === s.id && (
                          <div>
                            <h4 className="text-sm font-semibold mb-1">Histórico de alterações</h4>
                            {(slotHistory[s.id] ?? []).length === 0 ? (
                              <p className="text-sm text-muted-foreground">Nenhuma alteração registrada.</p>
                            ) : (
                              <ul className="space-y-1 text-sm">
                                {(slotHistory[s.id] ?? []).map(e => {
                                  const p = e.payload as Record<string, unknown>;
                                  return (
                                    <li key={e.id} className="flex flex-wrap gap-x-2">
                                      <span className="whitespace-nowrap text-muted-foreground">{formatDate(e.created_at)}</span>
                                      <span>{e.result === "SLOT_CLASSIFICATION_CLEARED" ? "Classificação removida" : "Reclassificado"}</span>
                                      <span className="text-muted-foreground">
                                        {kindLabel(String(p.previousKind ?? ""))} → {kindLabel(String(p.newKind ?? ""))}
                                        {p.newProcedureId ? ` (${procedureNames.get(String(p.newProcedureId)) ?? "exame"})` : ""}
                                      </span>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-xl border bg-card p-5 space-y-4">
        <h2 className="text-lg font-semibold">Pacientes agendados no dia</h2>
        {loading ? (
          <p role="status">Consultando Supabase…</p>
        ) : dayAppointments.length === 0 ? (
          <p className="text-sm">Nenhum agendamento oficial confirmado para esta data.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-3">Horário</th>
                  <th className="p-3">Paciente</th>
                  <th className="p-3">Atendimento</th>
                  <th className="p-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {dayAppointments.map(a => (
                  <tr key={a.id} className="border-b">
                    <td className="p-3 whitespace-nowrap">{a.slot?.starts_at ? formatDate(a.slot.starts_at) : "—"}</td>
                    <td className="p-3 font-medium">{a.patient?.full_name ?? "—"}</td>
                    <td className="p-3">{a.slot?.service ?? "—"}</td>
                    <td className="p-3">{a.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      </>)}
      </>)}

      {view === "agenda" && agendaTab === "requests" && (<>
      <section ref={requestsSectionRef} className="rounded-xl border bg-card p-5 space-y-4 scroll-mt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-lg font-semibold"><CalendarClock /> Solicitações de agendamento</h2>
          <p className="text-sm text-muted-foreground">
            {data.requests.filter(r => ["PENDING", "PENDING_SYNC"].includes(r.status)).length} pendente(s) neste filtro
          </p>
        </div>
        <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void load(); }}>
          <Input
            aria-label="Buscar solicitação por paciente ou protocolo"
            placeholder="Nome, telefone, documento ou protocolo"
            value={requestQuery}
            onChange={e => setRequestQuery(e.target.value)}
            maxLength={120}
            className="max-w-xs"
          />
          <select className={selectClass} value={requestProfessionalId} onChange={e => setRequestProfessionalId(e.target.value)} aria-label="Filtrar por profissional">
            <option value="">Todos os profissionais</option>
            {data.catalog.professionals.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select className={selectClass} value={requestSpecialtyId} onChange={e => setRequestSpecialtyId(e.target.value)} aria-label="Filtrar por especialidade">
            <option value="">Todas as especialidades</option>
            {data.catalog.specialties.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <label className="text-sm flex items-center gap-1">Data do horário
            <Input type="date" value={requestDate} onChange={e => setRequestDate(e.target.value)} className="h-10" aria-label="Data do horário solicitado" />
          </label>
          <select className={selectClass} value={status} onChange={e => setStatus(e.target.value)} aria-label="Filtrar solicitações por status">
            <option value="">Todas as situações</option>
            {Object.entries(requestStatusLabel).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <select className={selectClass} value={requestConfirmation} onChange={e => setRequestConfirmation(e.target.value)} aria-label="Filtrar por confirmação do paciente">
            <option value="">Confirmação: todas</option>
            <option value="CONFIRMED">Confirmou presença</option>
            <option value="CANNOT_ATTEND">Não poderá comparecer</option>
            <option value="NO_REPLY">Enviada sem resposta</option>
            <option value="NONE">Sem lembrete enviado</option>
          </select>
          <Button type="submit" disabled={loading}><Search className="mr-2 h-4 w-4" />Buscar</Button>
          {(requestQuery || requestProfessionalId || requestSpecialtyId || requestDate || status || requestConfirmation) && (
            <Button type="button" variant="ghost" onClick={() => { setRequestQuery(""); setRequestProfessionalId(""); setRequestSpecialtyId(""); setRequestDate(""); setStatus(""); setRequestConfirmation(""); }}>
              Limpar
            </Button>
          )}
        </form>
        {loading ? (
          <p role="status">Consultando Supabase…</p>
        ) : data.requests.length === 0 ? (
          <p className="text-sm">Nenhuma solicitação encontrada para os filtros.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-3">Paciente</th>
                  <th className="p-3">Especialidade</th>
                  <th className="p-3">Profissional</th>
                  <th className="p-3">Data/Hora</th>
                  <th className="p-3">Modalidade</th>
                  <th className="p-3">Tipo</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Confirmação</th>
                  <th className="p-3">Origem</th>
                  <th className="p-3">Criada em</th>
                  <th className="p-3">Detalhes</th>
                </tr>
              </thead>
              <tbody>
                {data.requests.map(r => (
                  <Fragment key={r.id}>
                    <tr className="border-b">
                      <td className="p-3 font-medium">
                        {patientNames.get(r.patient_id) ?? r.patient?.full_name ?? r.patient_id.slice(0, 8)}
                        {r.conflict_note && <p className="text-xs text-amber-700">Conflito: {r.conflict_note}</p>}
                        {(r.pending_on_slot ?? 0) > 1 && (
                          <p className="text-xs text-amber-700">{r.pending_on_slot} solicitações pendentes neste horário</p>
                        )}
                      </td>
                      <td className="p-3">{r.specialty_id ? nameOf(specialtyNames, r.specialty_id) : "—"}</td>
                      <td className="p-3">{r.professional_id ? nameOf(professionalNames, r.professional_id) : "—"}</td>
                      <td className="p-3 whitespace-nowrap">{r.slot_starts_at ? formatDate(r.slot_starts_at) : "—"}</td>
                      <td className="p-3">{modalityLabel(r)}</td>
                      <td className="p-3">{consultationTypeLabel(r.consultation_type)}</td>
                      <td className="p-3">{requestStatusLabel[r.status] ?? r.status}</td>
                      <td className="p-3">{(() => {
                        const c = r.campaign;
                        if (!c) return <span className="text-muted-foreground">—</span>;
                        if (c.response === "CONFIRMED") return <span className="text-emerald-700 font-medium">Confirmado</span>;
                        if (c.response === "CANNOT_ATTEND") return <span className="text-red-700 font-medium">Não comparecerá</span>;
                        return <span className="text-amber-700">Aguardando resposta</span>;
                      })()}</td>
                      <td className="p-3">{sourceLabel[r.source] ?? r.source}</td>
                      <td className="p-3 whitespace-nowrap">{formatDate(r.created_at)}</td>
                      <td className="p-3">
                        <Button variant="ghost" size="sm" onClick={() => toggleRequest(r.id)}>
                          {expandedRequest === r.id ? "Fechar" : "Ficha"}
                        </Button>
                      </td>
                    </tr>
                    {expandedRequest === r.id && (
                      <tr className="border-b bg-muted/40">
                        <td colSpan={11} className="p-4 space-y-4">
                          {detailLoading && <p role="status" className="text-sm">Carregando ficha do paciente…</p>}
                          {detailError && <p role="alert" className="text-sm text-red-600">{detailError}</p>}
                          {requestDetail && (() => {
                            const d = requestDetail.request;
                            const p = requestDetail.patient;
                            const pendings: string[] = [];
                            if (!p?.phone) pendings.push("Telefone não informado");
                            if (!p?.document) pendings.push("CPF não informado");
                            if (!p?.birth_date) pendings.push("Data de nascimento não informada");
                            if (p?.identification_state === "UNVERIFIED") pendings.push("Identificação ainda não verificada");
                            return (
                              <>
                                <dl className="grid grid-cols-2 gap-x-8 gap-y-2 text-sm md:grid-cols-4">
                                  <div><dt className="text-muted-foreground">Nome completo</dt><dd className="font-medium">{p?.full_name ?? r.patient?.full_name ?? "—"}</dd></div>
                                  <div><dt className="text-muted-foreground">Telefone</dt><dd>{p?.phone ?? r.patient?.phone ?? "—"}</dd></div>
                                  <div><dt className="text-muted-foreground">CPF</dt><dd>{p?.document ?? r.patient?.document ?? <span className="text-amber-700">pendente</span>}</dd></div>
                                  <div><dt className="text-muted-foreground">Nascimento</dt><dd>{p?.birth_date || r.patient?.birth_date ? formatDate(p?.birth_date ?? r.patient?.birth_date ?? null) : <span className="text-amber-700">pendente</span>}</dd></div>
                                  <div><dt className="text-muted-foreground">Identificação</dt><dd>{identificationLabel[p?.identification_state ?? r.patient?.identification_state ?? ""] ?? p?.identification_state ?? "—"}</dd></div>
                                  <div><dt className="text-muted-foreground">Origem do paciente</dt><dd>{p ? `${sourceLabel[p.source] ?? p.source}${p.source_patient_id ? ` · ${p.source_patient_id}` : ""}` : "—"}</dd></div>
                                  <div><dt className="text-muted-foreground">Origem da solicitação</dt><dd>{sourceLabel[d.source] ?? d.source}</dd></div>
                                  <div><dt className="text-muted-foreground">Protocolo</dt><dd className="font-mono text-xs">{d.id.slice(0, 8).toUpperCase()}</dd></div>
                                  <div><dt className="text-muted-foreground">Especialidade</dt><dd>{d.specialty_id ? nameOf(specialtyNames, d.specialty_id) : "—"}</dd></div>
                                  <div><dt className="text-muted-foreground">Profissional</dt><dd>{d.professional_id ? nameOf(professionalNames, d.professional_id) : "—"}</dd></div>
                                  <div><dt className="text-muted-foreground">Modalidade</dt><dd>{modalityLabel(d)}</dd></div>
                                  <div><dt className="text-muted-foreground">Plano</dt><dd>{d.modality === "CONVENIO" ? (d.convenio_name ?? <span className="text-amber-700">não informado</span>) : "—"}</dd></div>
                                  <div><dt className="text-muted-foreground">Tipo</dt><dd>{consultationTypeLabel(d.consultation_type)}</dd></div>
                                  <div><dt className="text-muted-foreground">Data/Hora solicitado</dt><dd>{d.slot_starts_at ? `${formatDate(d.slot_starts_at)}${d.slot_ends_at ? `–${formatTime(d.slot_ends_at)}` : ""}` : "—"}</dd></div>
                                  <div><dt className="text-muted-foreground">Atendimento</dt><dd>{d.slot_service ?? "—"}{d.slot_status ? ` (${slotStatusLabel[d.slot_status] ?? d.slot_status})` : ""}</dd></div>
                                  <div><dt className="text-muted-foreground">Status</dt><dd>{requestStatusLabel[d.status] ?? d.status}</dd></div>
                                  <div><dt className="text-muted-foreground">Solicitado em</dt><dd>{formatDate(d.created_at)}</dd></div>
                                </dl>
                                {pendings.length > 0 && (
                                  <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                                    <strong>Dados pendentes para localizar ou cadastrar no XClinic:</strong>
                                    <ul className="list-disc pl-5 mt-1">{pendings.map(x => <li key={x}>{x}</li>)}</ul>
                                    <p className="mt-1 text-xs">O telefone do WhatsApp não comprova identidade. A confirmação oficial acontece na recepção do XClinic.</p>
                                  </div>
                                )}
                                {(d.conflict_note || (r.pending_on_slot ?? 0) > 1) && (
                                  <p className="text-sm text-amber-700">
                                    Possível concorrência neste horário{(r.pending_on_slot ?? 0) > 1 ? ` (${r.pending_on_slot} solicitações pendentes)` : ""}{d.conflict_note ? ` — ${d.conflict_note}` : ""}. Verifique as demais solicitações pendentes antes de confirmar.
                                  </p>
                                )}
                                <div>
                                  <h3 className="text-sm font-semibold mb-2">Histórico</h3>
                                  {requestDetail.events.length === 0 ? (
                                    <p className="text-sm text-muted-foreground">Nenhum evento registrado.</p>
                                  ) : (
                                    <ul className="space-y-1 text-sm">
                                      {requestDetail.events.map(e => (
                                        <li key={e.id} className="flex flex-wrap gap-x-2">
                                          <span className="whitespace-nowrap text-muted-foreground">{formatDate(e.created_at)}</span>
                                          <span className={e.kind === "reception" ? "font-medium" : ""}>{e.label}</span>
                                          {typeof e.payload?.note === "string" && e.payload.note ? <span className="text-muted-foreground">— {e.payload.note}</span> : null}
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                </div>
                                {!["CONFIRMED", "CANCELLED", "REJECTED"].includes(d.status) && (
                                  <div className="flex flex-wrap items-end gap-2 border-t pt-3">
                                    <label className="text-sm flex flex-col">Registrar acompanhamento
                                      <select className={`${selectClass} mt-1`} value={actionValue} onChange={e => setActionValue(e.target.value)}>
                                        {RECEPTION_ACTIONS.map(a => (
                                          <option key={a.value} value={a.value} disabled={a.value === "CANCELLED" && !["PENDING", "PENDING_SYNC"].includes(d.status)}>
                                            {a.label}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                    <label className="text-sm flex flex-col flex-1 min-w-48">Observação
                                      <Input value={actionNote} onChange={e => setActionNote(e.target.value)} maxLength={500} placeholder="Opcional" className="mt-1" />
                                    </label>
                                    <Button size="sm" onClick={() => void submitAction()} disabled={actionBusy}>
                                      {actionBusy ? "Registrando…" : "Registrar"}
                                    </Button>
                                    {actionMessage && <p className="w-full text-sm text-muted-foreground" role="status">{actionMessage}</p>}
                                  </div>
                                )}
                              </>
                            );
                          })()}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      </>)}

      {view === "pendencias" && (<>
      <section className="rounded-xl border bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Pendências — acompanhamento da recepção</h2>
            <p className="text-sm text-muted-foreground">
              Solicitações com horário em <strong className="capitalize">{new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" }).format(new Date(`${date}T12:00:00-03:00`))}</strong>. Solicitações sem horário reservado aparecem em qualquer data. Clique em um cartão para abrir a ficha na agenda.
            </p>
          </div>
          <label className="text-sm flex flex-col">Data
            <AgendaDatePicker value={date} onChange={setDate} />
          </label>
        </div>
      </section>
      <section className="rounded-xl border bg-card p-5 space-y-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2"><MessageCircle className="h-5 w-5" /> Conversas aguardando recepção</h2>
          <p className="text-sm text-muted-foreground">
            Pacientes que pediram atendimento humano no WhatsApp e seguem na fila da recepção. Clique para abrir a conversa.
          </p>
        </div>
        {waiting.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhuma conversa aguardando atendimento.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {waiting.map(item => {
              const displayName = item.notify || item.name || `+${item.phone}`;
              const initials = displayName.replace(/^\+/, "").split(/\s+/).map(w => w[0]).join("").slice(0, 2).toUpperCase();
              return (
                <li key={`${item.sessionId}:${item.jid}`}>
                  <button
                    type="button"
                    onClick={() => openWaiting(item)}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/60 transition-colors"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                      {initials || "?"}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate font-medium">{displayName}</span>
                        {waiting.length > 1 || item.sessionName ? (
                          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{item.sessionName}</span>
                        ) : null}
                      </span>
                      <span className="block truncate text-sm text-muted-foreground">
                        {item.lastMessage?.content || "—"}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {waitingTimeLabel(item.lastMessage?.timestamp)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <AgendaKanban
        items={kanbanItems}
        professionalNames={professionalNames}
        specialtyNames={specialtyNames}
        onOpen={openKanbanItem}
      />
      </>)}

      {view === "settings" && (<>
      <div className="space-y-4">
        <h2 className="text-lg font-semibold">Cadastros e configurações</h2>

      <section className="rounded-xl border bg-card p-5 space-y-4">
        <h2 className="text-lg font-semibold">Vínculo médico × especialidade</h2>
        <p className="text-sm text-muted-foreground">
          Vincula médicos reais do XClinic (sincronizados) a especialidades do catálogo. Apenas um vínculo por médico pode ser marcado como padrão. Vínculos DEMO não são alterados aqui.
        </p>
        <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); void saveLink(); }}>
          <label className="text-sm flex flex-col flex-1 min-w-48">Médico (XClinic)
            <select className={`${selectClass} mt-1`} value={linkForm.professionalId} onChange={e => setLinkForm(f => ({ ...f, professionalId: e.target.value }))} required>
              <option value="">Selecione…</option>
              {realProfessionals.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="text-sm flex flex-col flex-1 min-w-48">Especialidade
            <select className={`${selectClass} mt-1`} value={linkForm.specialtyId} onChange={e => setLinkForm(f => ({ ...f, specialtyId: e.target.value }))} required>
              <option value="">Selecione…</option>
              {(data.catalog.specialties ?? []).filter(s => s.active !== false).map(s => (
                <option key={s.id} value={s.id}>{s.name}{(s.source ?? "") === "XCLINIC_DEMO" ? " (DEMO)" : ""}</option>
              ))}
            </select>
          </label>
          <label className="text-sm flex items-center gap-2 pb-2">
            <input type="checkbox" checked={linkForm.padrao} onChange={e => setLinkForm(f => ({ ...f, padrao: e.target.checked }))} />
            Especialidade padrão
          </label>
          <Button type="submit" size="sm" disabled={agendaBusy || !linkForm.professionalId || !linkForm.specialtyId}>Gravar vínculo</Button>
        </form>

        {linkRows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-2">Médico</th>
                  <th className="p-2">Especialidade</th>
                  <th className="p-2">Padrão</th>
                  <th className="p-2 text-right">Ações</th>
                </tr>
              </thead>
              <tbody>
                {linkRows.map(l => (
                  <tr key={l.id} className="border-b">
                    <td className="p-2">{l.professionalName}</td>
                    <td className="p-2">{l.specialtyName}</td>
                    <td className="p-2">{l.isPadrao ? <span className="rounded-md border px-2 py-0.5 text-xs">Padrão</span> : "—"}</td>
                    <td className="p-2 text-right whitespace-nowrap">
                      {!l.isPadrao && l.professional_id && l.specialty_id && (
                        <Button
                          type="button" size="sm" variant="outline" className="mr-1"
                          disabled={agendaBusy}
                          onClick={() => void saveLinkAsDefault(l.professional_id!, l.specialty_id!)}
                        >
                          Tornar padrão
                        </Button>
                      )}
                      <Button type="button" size="sm" variant="outline" disabled={agendaBusy} onClick={() => void removeLink(l.id)}>
                        Remover
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-xl border bg-card p-5 space-y-4">
        <h2 className="text-lg font-semibold">Cadastrar exame/procedimento ou especialidade</h2>
        <p className="text-sm text-muted-foreground">
          Médicos não são cadastrados aqui — a identidade oficial vem do cadastro de médicos do XClinic (sincronização). Itens criados aqui são da agenda WA_AKG e não alteram dados do XClinic nem do espelho.
        </p>
        <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); void createCatalogItem(); }}>
          <label className="text-sm flex flex-col">Tipo
            <select className={`${selectClass} mt-1`} value={catalogForm.kind} onChange={e => setCatalogForm(f => ({ ...f, kind: e.target.value }))}>
              <option value="PROCEDURE">Exame/Procedimento</option>
              <option value="SPECIALTY">Especialidade</option>
            </select>
          </label>
          <label className="text-sm flex flex-col flex-1 min-w-48">Nome
            <Input value={catalogForm.name} onChange={e => setCatalogForm(f => ({ ...f, name: e.target.value }))} maxLength={120} required placeholder="Ex.: Dr. Acácio" className="mt-1" />
          </label>
          <label className="text-sm flex flex-col">Código (opcional)
            <Input value={catalogForm.code} onChange={e => setCatalogForm(f => ({ ...f, code: e.target.value }))} maxLength={40} className="mt-1 w-32" />
          </label>
          {catalogForm.kind === "PROCEDURE" && (
            <>
              <label className="text-sm flex flex-col">Modalidade
                <select className={`${selectClass} mt-1`} value={catalogForm.modalidade} onChange={e => setCatalogForm(f => ({ ...f, modalidade: e.target.value }))}>
                  <option value="">Não configurada</option>
                  <option value="CONVENIO">Convênio</option>
                  <option value="PARTICULAR">Particular</option>
                  <option value="AMBAS">Ambas</option>
                </select>
              </label>
              <label className="text-sm flex flex-col flex-1 min-w-48">Sinônimos (separados por vírgula)
                <Input value={catalogForm.synonyms} onChange={e => setCatalogForm(f => ({ ...f, synonyms: e.target.value }))} maxLength={300} className="mt-1" placeholder="Ex.: colonoscopia, endoscopia alta" />
              </label>
            </>
          )}
          <Button type="submit" size="sm" disabled={agendaBusy || !catalogForm.name.trim()}>Cadastrar</Button>
        </form>

        {editingItem && (
          <div id="catalog-edit-panel" className="rounded-lg border bg-muted/40 p-3 space-y-2">
            <p className="text-sm font-medium">
              Editando {editingItem.kind === "PROCEDURE" ? "exame/procedimento" : editingItem.kind === "PROFESSIONAL" ? "médico" : "especialidade"}
            </p>
            <div className="flex flex-wrap items-end gap-2">
              {editingItem.kind !== "PROFESSIONAL" && (
                <label className="text-sm flex flex-col flex-1 min-w-48">Nome
                  <Input value={editingItem.name} onChange={e => setEditingItem(v => v && { ...v, name: e.target.value })} maxLength={120} className="mt-1" />
                </label>
              )}
              {editingItem.kind === "PROFESSIONAL" ? (
                <>
                  <label className="text-sm flex flex-col">Modalidade em consultas
                    <select className={`${selectClass} mt-1`} value={editingItem.modalityConsulta} onChange={e => setEditingItem(v => v && { ...v, modalityConsulta: e.target.value })}>
                      <option value="">Não configurada</option>
                      <option value="CONVENIO">Convênio</option>
                      <option value="PARTICULAR">Particular</option>
                      <option value="AMBAS">Ambas</option>
                    </select>
                  </label>
                  <label className="text-sm flex flex-col">Modalidade em exames
                    <select className={`${selectClass} mt-1`} value={editingItem.modalityExame} onChange={e => setEditingItem(v => v && { ...v, modalityExame: e.target.value })}>
                      <option value="">Não configurada</option>
                      <option value="CONVENIO">Convênio</option>
                      <option value="PARTICULAR">Particular</option>
                      <option value="AMBAS">Ambas</option>
                    </select>
                  </label>
                </>
              ) : editingItem.kind !== "SPECIALTY" && (
                <label className="text-sm flex flex-col">Modalidade
                  <select className={`${selectClass} mt-1`} value={editingItem.modality} onChange={e => setEditingItem(v => v && { ...v, modality: e.target.value })}>
                    <option value="">Não configurada</option>
                    <option value="CONVENIO">Convênio</option>
                    <option value="PARTICULAR">Particular</option>
                    <option value="AMBAS">Ambas</option>
                  </select>
                </label>
              )}
              {editingItem.kind === "PROCEDURE" && (
                <label className="text-sm flex flex-col flex-1 min-w-48">Sinônimos (separados por vírgula)
                  <Input value={editingItem.synonyms} onChange={e => setEditingItem(v => v && { ...v, synonyms: e.target.value })} maxLength={300} className="mt-1" />
                </label>
              )}
              <Button type="button" size="sm" disabled={agendaBusy || (editingItem.kind !== "PROFESSIONAL" && !editingItem.name.trim())} onClick={saveItemEdit}>Salvar</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setEditingItem(null)}>Cancelar</Button>
            </div>
            <p className="text-xs text-muted-foreground">Modalidade não configurada faz a IA encaminhar o atendimento à recepção.</p>
          </div>
        )}

        <div className="space-y-2">
          <h3 className="text-sm font-medium">Exames e procedimentos</h3>
          {adminCatalog.procedures.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum procedimento cadastrado.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="p-2">Nome</th>
                    <th className="p-2">Identificador</th>
                    <th className="p-2">Origem</th>
                    <th className="p-2">Modalidade</th>
                    <th className="p-2">Situação</th>
                    <th className="p-2 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {adminCatalog.procedures.map(p => (
                    <Fragment key={p.id}>
                      <tr className="border-b">
                        <td className="p-2">{p.name}</td>
                        <td className="p-2 text-xs text-muted-foreground">{p.source_id}</td>
                        <td className="p-2">
                          <span className={`inline-flex rounded-md border px-2 py-0.5 text-xs ${(p.source ?? "") !== "WA_AKG" ? "text-muted-foreground" : ""}`}>
                            {catalogSourceLabel(p)}
                          </span>
                        </td>
                        <td className="p-2">{catalogModalityLabel(p)}</td>
                        <td className="p-2">{p.active === false ? "Inativo" : "Ativo"}</td>
                        <td className="p-2 text-right whitespace-nowrap">
                          <Button type="button" size="sm" variant="outline" className="mr-1" onClick={() => setDetailsItemId(detailsItemId === p.id ? null : p.id)}>Detalhes</Button>
                          <Button type="button" size="sm" variant="outline" className="mr-1" disabled={agendaBusy} onClick={() => startEditItem(p)}>Editar</Button>
                          <Button type="button" size="sm" variant="outline" className="mr-1" disabled={agendaBusy} onClick={() => toggleCatalogActive(p)}>{p.active === false ? "Ativar" : "Desativar"}</Button>
                          <Button type="button" size="sm" variant="outline" disabled={agendaBusy} onClick={() => void deleteCatalogEntry(p)}>Excluir</Button>
                        </td>
                      </tr>
                      {detailsItemId === p.id && (
                        <tr className="border-b bg-muted/30">
                          <td className="p-2" colSpan={6}>
                            <pre className="text-xs whitespace-pre-wrap">{JSON.stringify(p.attributes ?? {}, null, 2)}</pre>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="space-y-2">
          <h3 className="text-sm font-medium">Médicos</h3>
          <p className="text-xs text-muted-foreground">
            Somente profissionais com agenda no XClinic (sincronização). Itens DEMO/WA_AKG e médicos sem agenda não aparecem aqui.
          </p>
          {adminAgendaProfessionals.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum médico com agenda no catálogo.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="p-2">Nome</th>
                    <th className="p-2">Identificador</th>
                    <th className="p-2">Origem</th>
                    <th className="p-2">Modalidade</th>
                    <th className="p-2">Situação</th>
                    <th className="p-2 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {adminAgendaProfessionals.map(p => (
                    <Fragment key={p.id}>
                      <tr className="border-b">
                        <td className="p-2">{p.name}</td>
                        <td className="p-2 text-xs text-muted-foreground">{p.source_id}</td>
                        <td className="p-2">
                          <span className={`inline-flex rounded-md border px-2 py-0.5 text-xs ${(p.source ?? "") !== "WA_AKG" ? "text-muted-foreground" : ""}`}>
                            {catalogSourceLabel(p)}
                          </span>
                        </td>
                        <td className="p-2">{professionalModalityLabel(p)}</td>
                        <td className="p-2">{p.active === false ? "Inativo" : "Ativo"}</td>
                        <td className="p-2 text-right whitespace-nowrap">
                          <Button type="button" size="sm" variant="outline" className="mr-1" onClick={() => setDetailsItemId(detailsItemId === p.id ? null : p.id)}>Detalhes</Button>
                          <Button type="button" size="sm" variant="outline" className="mr-1" disabled={agendaBusy} onClick={() => startEditItem(p)}>Editar</Button>
                          <Button type="button" size="sm" variant="outline" className="mr-1" disabled={agendaBusy} onClick={() => toggleCatalogActive(p)}>{p.active === false ? "Ativar" : "Desativar"}</Button>
                          <Button type="button" size="sm" variant="outline" disabled={agendaBusy} onClick={() => void deleteCatalogEntry(p)}>Excluir</Button>
                        </td>
                      </tr>
                      {detailsItemId === p.id && (
                        <tr className="border-b bg-muted/30">
                          <td className="p-2" colSpan={6}>
                            <pre className="text-xs whitespace-pre-wrap">{JSON.stringify(p.attributes ?? {}, null, 2)}</pre>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="space-y-2">
          <h3 className="text-sm font-medium">Especialidades cadastradas</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-2">Nome</th>
                  <th className="p-2">Origem</th>
                  <th className="p-2">Situação</th>
                  <th className="p-2 text-right">Ações</th>
                </tr>
              </thead>
              <tbody>
                {(adminCatalog.specialties.length ? adminCatalog.specialties : data.catalog.specialties).map(s => {
                  const demo = (s.source ?? "") === "XCLINIC_DEMO";
                  const inactive = s.active === false;
                  return (
                    <tr key={s.id} className="border-b">
                      <td className="p-2">{s.name}</td>
                      <td className="p-2">
                        <span className={`inline-flex rounded-md border px-2 py-0.5 text-xs ${demo ? "text-muted-foreground" : ""}`}>
                          {demo ? "XCLINIC_DEMO" : "WA_AKG"}
                        </span>
                      </td>
                      <td className="p-2">{inactive ? "Inativa" : "Ativa"}</td>
                      <td className="p-2 text-right whitespace-nowrap">
                        <Button
                          type="button" size="sm" variant="outline" className="mr-1"
                          disabled={agendaBusy}
                          onClick={() => {
                            const next = window.prompt("Novo nome da especialidade:", s.name);
                            if (next && next.trim() && next.trim() !== s.name) void updateSpecialty(s.id, { name: next.trim() });
                          }}
                        >
                          Renomear
                        </Button>
                        <Button
                          type="button" size="sm" variant="outline" className="mr-1"
                          disabled={agendaBusy}
                          onClick={() => void updateSpecialty(s.id, { active: inactive })}
                        >
                          {inactive ? "Ativar" : "Desativar"}
                        </Button>
                        <Button
                          type="button" size="sm" variant="outline"
                          disabled={agendaBusy}
                          onClick={() => void deleteCatalogEntry(s)}
                        >
                          Excluir
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="rounded-xl border bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Programação semanal e agenda gerada</h2>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm flex flex-col">De
              <Input type="date" value={genFrom} onChange={e => setGenFrom(e.target.value)} className="mt-1" />
            </label>
            <label className="text-sm flex flex-col">Até
              <Input type="date" value={genTo} onChange={e => setGenTo(e.target.value)} className="mt-1" />
            </label>
            <label className="text-sm flex flex-col">Profissional
              <select className={`${selectClass} mt-1`} value={professionalId} onChange={e => setProfessionalId(e.target.value)}>
                <option value="">Todos</option>
                {medProfessionals.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <Button size="sm" variant="outline" onClick={() => void materializeRange()} disabled={agendaBusy || !genFrom || !genTo || genFrom > genTo}>
              Gerar horários no período
            </Button>
          </div>
        </div>
        <p className="text-sm text-muted-foreground">
          Regras semanais por profissional — cada dia do período é avaliado pelo dia da semana, então selecionar o intervalo cobre todos os dias de atendimento. A geração só ocorre quando <strong>duração e intervalo reais</strong> estiverem informados — sem eles, nenhum horário é ofertado. Ajustes pontuais por data são feitos na tabela &quot;Agenda do dia&quot;. Período máximo: 92 dias.
        </p>
        {agendaMessage && <p className="text-sm" role="status">{agendaMessage}</p>}
        <form className="flex flex-wrap items-end gap-2 border-t pt-3" onSubmit={e => { e.preventDefault(); void saveRule(); }}>
          <label className="text-sm flex flex-col">Profissional
            <select className={`${selectClass} mt-1`} value={ruleForm.professionalId} onChange={e => setRuleForm(f => ({ ...f, professionalId: e.target.value }))} required>
              <option value="">Selecione</option>
              {medProfessionals.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="text-sm flex flex-col">Dia
            <select className={`${selectClass} mt-1`} value={ruleForm.weekday} onChange={e => setRuleForm(f => ({ ...f, weekday: Number(e.target.value) }))}>
              {WEEKDAY_LABELS.map((w, i) => <option key={w} value={i}>{w}</option>)}
            </select>
          </label>
          <label className="text-sm flex flex-col">Início
            <Input type="time" value={ruleForm.windowStart} onChange={e => setRuleForm(f => ({ ...f, windowStart: e.target.value }))} className="mt-1" required />
          </label>
          <label className="text-sm flex flex-col">Fim
            <Input type="time" value={ruleForm.windowEnd} onChange={e => setRuleForm(f => ({ ...f, windowEnd: e.target.value }))} className="mt-1" required />
          </label>
          <label className="text-sm flex flex-col">Tipo
            <select className={`${selectClass} mt-1`} value={ruleForm.classification} onChange={e => setRuleForm(f => ({ ...f, classification: e.target.value }))}>
              {KIND_OPTIONS.filter(k => k.value !== "BLOQUEADO").map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
            </select>
          </label>
          {["EXAME", "PROCEDIMENTO"].includes(ruleForm.classification) && (
            <label className="text-sm flex flex-col">Exame/Procedimento
              <select className={`${selectClass} mt-1`} value={ruleForm.procedureId} onChange={e => setRuleForm(f => ({ ...f, procedureId: e.target.value }))}>
                <option value="">— Selecione —</option>
                {(data.catalog.procedures ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          <label className="text-sm flex flex-col">Duração (min)
            <Input type="number" min={1} value={ruleForm.durationMinutes} onChange={e => setRuleForm(f => ({ ...f, durationMinutes: e.target.value }))} className="mt-1 w-24" placeholder="?" />
          </label>
          <label className="text-sm flex flex-col">Intervalo (min)
            <Input type="number" min={0} value={ruleForm.intervalMinutes} onChange={e => setRuleForm(f => ({ ...f, intervalMinutes: e.target.value }))} className="mt-1 w-24" placeholder="0" />
          </label>
          <label className="text-sm flex flex-col">Válida de
            <Input type="date" value={ruleForm.validFrom} onChange={e => setRuleForm(f => ({ ...f, validFrom: e.target.value }))} className="mt-1" />
          </label>
          <label className="text-sm flex flex-col">até
            <Input type="date" value={ruleForm.validTo} onChange={e => setRuleForm(f => ({ ...f, validTo: e.target.value }))} className="mt-1" />
          </label>
          <label className="text-sm flex flex-col flex-1 min-w-40">Observação
            <Input value={ruleForm.note} onChange={e => setRuleForm(f => ({ ...f, note: e.target.value }))} maxLength={200} className="mt-1" />
          </label>
          <Button type="submit" size="sm" disabled={agendaBusy || !ruleForm.professionalId || !ruleForm.windowStart || !ruleForm.windowEnd}>
            {editingRuleId ? "Salvar alterações" : "Adicionar regra"}
          </Button>
          {editingRuleId && <Button type="button" size="sm" variant="outline" onClick={cancelRuleEdit}>Cancelar edição</Button>}
        </form>
        {rulesLoading ? (
          <p role="status" className="text-sm">Carregando programação…</p>
        ) : visibleRules.length === 0 ? (
          <p className="text-sm text-muted-foreground">{professionalId ? "Nenhuma regra para o profissional selecionado." : "Nenhuma regra de programação para os profissionais da agenda."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-3">Profissional</th>
                  <th className="p-3">Dia</th>
                  <th className="p-3">Janela</th>
                  <th className="p-3">Tipo</th>
                  <th className="p-3">Exame/Proc.</th>
                  <th className="p-3">Duração</th>
                  <th className="p-3">Intervalo</th>
                  <th className="p-3">Validade</th>
                  <th className="p-3">Status</th>
                  <th className="p-3"></th>
                </tr>
              </thead>
              <tbody>
                {visibleRules.map(r => (
                  <tr key={r.id} className="border-b">
                    <td className="p-3">{nameOf(professionalNames, r.professional_id)}</td>
                    <td className="p-3">{WEEKDAY_LABELS[r.weekday] ?? r.weekday}</td>
                    <td className="p-3 whitespace-nowrap">{r.window_start.slice(0, 5)}–{r.window_end.slice(0, 5)}</td>
                    <td className="p-3">{kindLabel(r.classification)}</td>
                    <td className="p-3">{r.procedure_id ? procedureNames.get(r.procedure_id) ?? "—" : "—"}</td>
                    <td className="p-3">{r.duration_minutes != null ? `${r.duration_minutes} min` : <span className="text-amber-700">não definida</span>}</td>
                    <td className="p-3">{r.interval_minutes ?? 0} min</td>
                    <td className="p-3 text-xs">
                      {r.valid_from || r.valid_to
                        ? `${r.valid_from ?? "…"} → ${r.valid_to ?? "…"}`
                        : <span className="text-muted-foreground">contínua</span>}
                    </td>
                    <td className="p-3">{r.active ? "Ativa" : "Inativa"}</td>
                    <td className="p-3 whitespace-nowrap">
                      {r.active && <Button variant="ghost" size="sm" onClick={() => editRule(r)}>Editar</Button>}
                      {r.active && <Button variant="ghost" size="sm" onClick={() => void deactivateRule(r.id)}>Desativar</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

      </section>
      </div>
      {data.sync.length > 0 && (
        <section className="rounded-xl border bg-card p-5 space-y-3">
          <h2 className="text-lg font-semibold">Estado da sincronização</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-3">Fonte</th>
                  <th className="p-3">Entidade</th>
                  <th className="p-3">Último sucesso</th>
                  <th className="p-3">Último status</th>
                  <th className="p-3">Registros</th>
                </tr>
              </thead>
              <tbody>
                {data.sync.map(s => (
                  <tr key={`${s.source}-${s.entity}`} className="border-b">
                    <td className="p-3">{s.source}</td>
                    <td className="p-3">{s.entity}</td>
                    <td className="p-3 whitespace-nowrap">{formatDate(s.last_success_at)}</td>
                    <td className="p-3">{s.last_status ?? "—"}</td>
                    <td className="p-3">{s.records_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      </>)}
    </div>
  );
}
