import type { ConversationFlowState } from "./menu-router";
import { pendingRequestText } from "./message-templates";
import { analyzePatientMessage, extractTemporal } from "./intent-engine";

// ============================================================
// consultation-flow.ts — fluxo "Consultas" persistido no Supabase.
// Modalidade → tipo → especialidade → profissional → horário →
// identificação do paciente → confirmação → solicitação PENDING.
// Independe do SQL Server: usa apenas o espelho operacional.
// ============================================================

export interface ConsultationContext {
  ownerId: string;
  conversationId: string;
  requestId: string;
  sessionId?: string;
  phone?: string;
}

export interface PatientCandidate {
  id: string;
  fullName: string;
  document: string | null;
  birthDate?: string | null;
  source: string;
}

export interface OfferedSlot {
  id: string;
  startsAt: string;
  professionalName: string | null;
  professionalId?: string | null;
}

export interface SpecialtyOption {
  id: string;
  name: string;
}

export interface ProfessionalOption {
  id: string;
  name: string;
  /** Modalidade configurada pela recepção (attributes.modalidade). null/ausente = não configurado → handoff. */
  modality?: "CONVENIO" | "PARTICULAR" | "AMBAS" | null;
}

export interface ConsultationAgendaDeps {
  listSpecialties(): Promise<SpecialtyOption[]>;
  listProfessionals(specialtyId: string): Promise<ProfessionalOption[]>;
  listSlots(input: {
    specialtyId: string;
    professionalId?: string | null;
    limit?: number;
  }): Promise<OfferedSlot[]>;
  findPatientsByPhone(phoneDigits: string): Promise<PatientCandidate[]>;
  // Pacientes com o documento informado (qualquer fonte) — usado para
  // vincular direto ao cadastro oficial quando o CPF já existe.
  findPatientsByDocument?(document: string): Promise<PatientCandidate[]>;
  // Completa o documento de um paciente WA_AKG já existente (enriquecimento
  // in-place — upsert criaria duplicata pois a identidade inclui o doc).
  updatePatientDocument?(patientId: string, document: string): Promise<void>;
  upsertPatient(input: {
    fullName: string;
    phone?: string;
    document?: string;
    birthDate?: string;
  }): Promise<{ id: string }>;
  requestAppointment(input: {
    patientId: string;
    slotId: string;
    modality: "CONVENIO" | "PARTICULAR";
    consultationType?: "PRIMEIRA" | "RETORNO";
    specialtyId?: string;
    professionalId?: string;
    idempotencyKey?: string;
    attendanceContext?: Record<string, unknown>;
  }): Promise<{ id: string; status: string; idempotent: boolean; conflict?: boolean }>;
  recordResult(input: {
    sessionId: string;
    conversationId: string;
    requestId: string;
    patientId?: string;
    menuOption?: string;
    modality?: string;
    consultationType?: string;
    specialtyId?: string;
    professionalId?: string;
    requestedSlotId?: string;
    result?: string;
    idempotencyKey?: string;
    payload?: Record<string, unknown>;
  }): Promise<unknown>;
  // Convênios aceitos (catálogo CONVENIO sincronizado do XClinic). Quando
  // presente e não vazio, o nome do plano informado é validado contra a
  // lista — plano fora da lista recebe resposta de "não atendido" em vez
  // de seguir no agendamento.
  listConvenios?(): Promise<Array<{ id: string; name: string }>>;
}

const UNAVAILABLE =
  "Não consegui consultar a agenda agora. Por favor, tente novamente em instantes ou solicite atendimento humano.";

// Opções de horário têm validade curta: um estado de fluxo retomado após
// o TTL reconsulta a agenda autorizada em vez de reapresentar horários
// que podem ter sido ocupados desde a última oferta.
export const SLOT_OPTIONS_TTL_MS = 10 * 60 * 1000;

const norm = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

const CPF_RE = /\d{3}\.?\d{3}\.?\d{3}-?\d{2}|\b\d{11}\b/;
const BIRTH_RE = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/;

export function extractCpf(message: string): { cpf?: string; rest: string } {
  const m = message.match(CPF_RE);
  if (!m) return { rest: message.trim() };
  return { cpf: m[0].replace(/\D/g, ""), rest: message.replace(m[0], "").replace(/\bcpf\b/ig, " ").trim() };
}

// Dígitos verificadores do CPF — rejeita sequências inválidas antes de gravar.
export function isValidCpf(cpf: string): boolean {
  const d = cpf.replace(/\D/g, "");
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const digit = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += +d[i] * (len + 1 - i);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return digit(9) === +d[9] && digit(10) === +d[10];
}

// Data de nascimento real (dd/mm/aaaa), não futura e em faixa plausível.
function extractBirthDate(message: string): { birthDate?: string; rest: string } {
  const m = message.match(BIRTH_RE);
  if (!m) return { rest: message.trim() };
  const [, dd, mm, yyyy] = m;
  const iso = `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
  const d = new Date(`${iso}T12:00:00Z`);
  const valid =
    !Number.isNaN(d.getTime()) &&
    +yyyy >= 1900 && +yyyy <= new Date().getFullYear() &&
    d.getTime() <= Date.now();
  return { birthDate: valid ? iso : undefined, rest: message.replace(m[0], " ").trim() };
}

function fmtSlot(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Belem",
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")} ${get("hour")}:${get("minute")}`;
}

// Nome digitado só casa com o cadastro quando cobre o nome do candidato por
// inteiro (ou é integralmente coberto por ele, com >=2 tokens). Sobrenome
// isolado ("Silva") NUNCA autoriza vínculo — telefone compartilhado não
// identifica paciente e nome parcial não prova identidade.
function nameMatches(candidateName: string, message: string): boolean {
  const a = norm(candidateName);
  const b = norm(message);
  if (!a || !b) return false;
  const aToks = a.split(/\s+/).filter(Boolean);
  const bToks = b.split(/\s+/).filter(Boolean);
  // Contenção por sequência de tokens inteiros — "banana paula" não contém
  // "ana paula", e sobrenome isolado nunca basta para identificar alguém.
  const seq = (hay: string[], needle: string[]) =>
    needle.length > 0 && hay.some((_, i) => needle.every((t, j) => hay[i + j] === t));
  if (seq(aToks, bToks) || seq(bToks, aToks)) return true;
  const candTokens = [...new Set(aToks.filter(t => t.length >= 3))];
  const msgTokens = [...new Set(b.split(/\s+/).filter(t => t.length >= 3))];
  if (!candTokens.length || !msgTokens.length) return false;
  const msgSet = new Set(msgTokens);
  const candSet = new Set(candTokens);
  const candCovered = candTokens.filter(t => msgSet.has(t)).length;
  const msgCovered = msgTokens.filter(t => candSet.has(t)).length;
  // Todas as partes do cadastro presentes na mensagem, ou o nome digitado
  // inteiro contido no cadastro (ex.: "Maria Silva" → "Maria Silva Souza").
  return candCovered === candTokens.length
    || (msgCovered === msgTokens.length && msgTokens.length >= 2 && candCovered >= 2);
}

// Pedido de troca de profissional/horário — nunca deve ser lido como
// confirmação nem disparar novo registro.
function isChangeRequest(n: string): boolean {
  return (
    n.includes("mudar") || n.includes("trocar") || n.includes("outro horario") ||
    n.includes("outro horário") || n.includes("prefiro outro") || n.includes("quero outro") ||
    n.includes("outro dia") || n.includes("outro profissional") || n.includes("outro medico") ||
    n.includes("outro médico") || n.includes("reagendar") || n.includes("desmarcar")
  );
}

function isYes(message: string): boolean {
  const n = norm(message);
  if (isChangeRequest(n)) return false;
  return n === "1" || n === "sim" || n.startsWith("sim ") || n === "isso" || n === "confirmo" || n === "correto" || n === "sou eu" || n === "e" || n.startsWith("sou eu")
    || ["pode", "pode ser", "pode marcar", "pode confirmar", "pode sim", "marcar", "confirmar", "ok", "certo", "fechado", "bora", "quero", "isso mesmo", "exato", "uhum", "aham", "blz", "beleza", "ta bom", "quero sim", "sim pode", "quero confirmar"].includes(n)
    || n.startsWith("pode ") || n.startsWith("quero esse") || n.startsWith("quero este") || n.startsWith("quero confirmar") || n.startsWith("pode marcar") || n.startsWith("pode confirmar");
}

function isNo(message: string): boolean {
  const n = norm(message);
  return n === "2" || n === "nao" || n.startsWith("nao ") || n.startsWith("nao,") || n.includes("outra pessoa") || n === "cancelar" || n === "errado"
    || n === "desisto" || n === "deixa" || n === "desmarcar" || n === "nao quero" || n.startsWith("nao quero");
}

const SPECIALTY_HELP = /^(ajuda|nao sei|não sei|qualquer|tanto faz)/;

// ============================================================
// Linguagem natural — pistas extraídas da mensagem do paciente.
// Nunca inventam dados: só preenchem campos do fluxo quando a
// mensagem contém a informação de forma inequívoca.
// ============================================================

type FlowData = ConversationFlowState["data"];
type SlotPreference = NonNullable<FlowData["slotPreference"]>;

const SPECIALTY_ALIASES: Array<[RegExp, string]> = [
  [/procto|coloprocto|proctologia/, "proctologia"],
  [/gastro/, "gastroenterologia"],
  [/cirurg/, "cirurgia"],
  [/onco|obesidade|bariatr/, "oncologia"],
];

function seedConsultationData(data: FlowData, message: string): void {
  const n = norm(message);
  if (!n) return;

  // Modalidade — só preenche se ainda não respondida; resposta explícita
  // atual sempre tem prioridade nos passos.
  if (!data.modality) {
    if (/particular|privado/.test(n)) data.modality = "particular";
    else if (/convenio|plano de saude|plano saúde|unimed|bradesco|amil|sulamerica|hapvida|prevent senior|porto saude/.test(n)) {
      data.modality = "convenio";
      const plan = n.match(/unimed|bradesco|amil|sulamerica|hapvida|prevent senior|porto saude/);
      if (plan && !data.convenioName) data.convenioName = plan[0].replace(/\b\w/g, c => c.toUpperCase());
    }
  }

  // Tipo de consulta
  if (!data.consultationType) {
    if (/(primeira consulta|primeira vez|nunca (fui|consultei|passei)|paciente novo|sou novo|sou nova|primeira vez que)/.test(n)) {
      data.consultationType = "primeira";
    } else if (/(retorno|reconsulta|ja fui atendid|já fui atendid|sou paciente|ja me consultei|já me consultei|ja consultei|já consultei|acompanhamento|retornando)/.test(n)) {
      data.consultationType = "retorno";
    }
  }

  // Especialidade — guarda a pista; a escolha final sempre valida contra
  // o catálogo real do Supabase em offerSpecialties/step 3. A menção mais
  // recente vence (ex.: dica guardada de outra conversa não bloqueia).
  if (!data.specialtyId) {
    for (const [re, label] of SPECIALTY_ALIASES) {
      if (re.test(n)) { data.specialtyQuery = label; break; }
    }
  }

  // Profissional — "qualquer médico" ou nome citado ("dr. Silva")
  if (!data.professionalName) {
    if (/qualquer (medico|médico|profissional|doutor)|tanto faz|sem preferencia|primeiro horario disponivel|primeiro horário disponível/.test(n)) {
      data.professionalAny = true;
    } else {
      const dr = n.match(/(?:dr|dra|doutor|doutora)\.?\s+([a-z]+)/);
      if (dr) {
        data.professionalQuery = dr[1];
        data.professionalAny = false;
      }
    }
  }

  // Preferência de agenda — dia da semana, data relativa/absoluta, período,
  // "mais cedo", "próxima semana", "depois das 14h". Extração unificada em
  // intent-engine (fuso America/Belem); o mais recente prevalece.
  const pref: SlotPreference = { ...(data.slotPreference ?? {}) };
  const temporal = extractTemporal(message);
  if (temporal.date) pref.date = temporal.date;
  if (temporal.weekday !== undefined) pref.weekday = temporal.weekday;
  if (temporal.period) pref.period = temporal.period;
  if (temporal.minHour !== undefined) pref.minHour = temporal.minHour;
  if (temporal.earliest) pref.earliest = true;
  if (temporal.nextWeek) pref.nextWeek = true;
  if (Object.keys(pref).length) data.slotPreference = pref;

  if (isChangeRequest(n)) data.changeRequested = true;

  // Paciente referido ("quero agendar para minha mãe") — a identidade
  // coletada é a de quem vai à consulta, não necessariamente a do WhatsApp.
  const referred = analyzePatientMessage(message).referredPatient;
  if (referred) data.referredPatient = referred;
}

// Dicas contextuais extraídas de qualquer mensagem (pergunta lateral,
// assunto paralelo). Nunca incluem modalidade/tipo — são compromissos que
// só valem quando ditos no fluxo de agendamento.
export function extractConsultationHints(message: string): Partial<FlowData> {
  const data: FlowData = {};
  seedConsultationData(data, message);
  const hints: Partial<FlowData> = {};
  if (data.slotPreference && Object.keys(data.slotPreference).length) hints.slotPreference = data.slotPreference;
  if (data.specialtyQuery) hints.specialtyQuery = data.specialtyQuery;
  if (data.professionalQuery) hints.professionalQuery = data.professionalQuery;
  if (data.professionalAny) hints.professionalAny = true;
  if (data.referredPatient) hints.referredPatient = data.referredPatient;
  return hints;
}

// Casa uma pista textual com uma opção real do catálogo (especialidade
// ou profissional). Nunca retorna opção inexistente.
function matchCatalogOption<T extends { id: string; name: string }>(options: T[], query: string | undefined): T | undefined {
  if (!query) return undefined;
  const q = norm(query);
  if (!q) return undefined;
  const exact = options.filter(o => {
    const on = norm(o.name);
    return on === q || on.includes(q) || q.includes(on);
  });
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    // Desempate: opção cujo nome tem mais tokens cobrindo a pista
    exact.sort((a, b) => norm(b.name).split(/[^a-z0-9]+/).filter(t => q.includes(t)).length
      - norm(a.name).split(/[^a-z0-9]+/).filter(t => q.includes(t)).length);
    return exact[0];
  }
  // Token a token (ex.: "silva" → "Dr. Silva")
  const tokens = q.split(/[^a-z0-9]+/).filter(t => t.length >= 4);
  const partial = options.filter(o => {
    const on = norm(o.name);
    return tokens.some(t => on.includes(t));
  });
  return partial.length === 1 ? partial[0] : undefined;
}

function slotParts(iso: string): { y: number; m: number; d: number; weekday: number; hour: number } | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Belem",
    year: "numeric", month: "2-digit", day: "2-digit",
    weekday: "short", hour: "2-digit", hour12: false,
  }).formatToParts(date);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? "";
  const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    y: +get("year"), m: +get("month"), d: +get("day"),
    weekday: wdMap[get("weekday")] ?? -1,
    hour: +get("hour") % 24,
  };
}

// Filtra slots reais do espelho pela preferência declarada. Retorna []
// quando nada combina — o chamador decide o fallback.
function filterSlotsByPreference(slots: OfferedSlot[], pref: SlotPreference): OfferedSlot[] {
  let out = slots;
  // Data absoluta resolvida ("amanhã", "25/11", "hoje") — fuso da clínica.
  if (pref.date) {
    out = out.filter(s => {
      const p = slotParts(s.startsAt);
      return p ? isoLocal(p) === pref.date : false;
    });
  }
  if (pref.minHour !== undefined) {
    out = out.filter(s => {
      const h = slotParts(s.startsAt)?.hour;
      return h !== undefined && h >= pref.minHour!;
    });
  }
  if (pref.weekday !== undefined) {
    out = out.filter(s => slotParts(s.startsAt)?.weekday === pref.weekday);
  }
  if (pref.period) {
    out = out.filter(s => {
      const h = slotParts(s.startsAt)?.hour;
      if (h === undefined) return false;
      if (pref.period === "manha") return h < 12;
      if (pref.period === "tarde") return h >= 12 && h < 18;
      return h >= 18;
    });
  }
  if (pref.nextWeek) {
    // Segunda a domingo da próxima semana (fuso America/Belem)
    const now = new Date();
    const today = slotParts(now.toISOString());
    if (today) {
      const dow = today.weekday; // 0=dom
      const daysToMonday = ((8 - dow) % 7) || 7;
      const monday = new Date(Date.UTC(today.y, today.m - 1, today.d + daysToMonday));
      const nextMonday = new Date(monday.getTime() + 7 * 86400000);
      out = out.filter(s => {
        const p = slotParts(s.startsAt);
        if (!p) return false;
        const t = Date.UTC(p.y, p.m - 1, p.d);
        return t >= nextMonday.getTime() && t < nextMonday.getTime() + 7 * 86400000;
      });
    }
  }
  return out;
}

function isoLocal(p: { y: number; m: number; d: number }): string {
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

const WEEKDAY_NAMES = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
const DATE_FMT = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Belem", day: "2-digit", month: "2-digit" });

function prefNoteText(pref: SlotPreference | undefined): string {
  if (!pref) return "";
  const parts: string[] = [];
  if (pref.date) {
    const d = new Date(`${pref.date}T12:00:00-03:00`);
    parts.push(Number.isNaN(d.getTime()) ? pref.date : `dia ${DATE_FMT.format(d)}`);
  }
  if (pref.weekday !== undefined) parts.push(WEEKDAY_NAMES[pref.weekday]);
  if (pref.period) parts.push({ manha: "período da manhã", tarde: "período da tarde", noite: "período da noite" }[pref.period]);
  if (pref.minHour !== undefined) parts.push(`a partir das ${pref.minHour}h`);
  if (pref.nextWeek) parts.push("próxima semana");
  if (pref.earliest) parts.push("o quanto antes");
  return parts.length ? `Preferência informada: ${parts.join(", ")}.` : "";
}

// ============================================================

export async function handleConsultationMessage(
  state: ConversationFlowState,
  message: string,
  ctx?: ConsultationContext,
  deps?: ConsultationAgendaDeps | null,
): Promise<{ response: string; newState: ConversationFlowState; humanHandoff?: boolean }> {
  const data = { ...state.data };
  const step = state.step || 1;
  const normalized = norm(message);
  seedConsultationData(data, message);

  // Vínculo paciente↔telefone: o estado do fluxo persiste no journal por até
  // 24h. Se o telefone da conversa mudou (outro aparelho/pessoa no mesmo
  // fluxo), o patient_id anterior NÃO pode ser reutilizado — identidade é
  // por telefone + pessoa, nunca por telefone sozinho.
  const currentPhoneDigits = (ctx?.phone ?? "").replace(/\D/g, "");
  if (data.patientId && data.patientPhone && currentPhoneDigits && data.patientPhone !== currentPhoneDigits) {
    delete data.patientId;
    delete data.patientName;
    delete data.patientPhone;
    delete data.patientVerification;
    delete data.patientStage;
    delete data.patientCandidates;
    delete data.verifyCandidateId;
    delete data.cpfCandidateId;
    // Dados civis coletados também pertencem à identidade anterior.
    delete data.fullName;
    delete data.cpf;
    delete data.birthDate;
  }
  // Todo vínculo grava o telefone que o originou e a verificação obtida.
  // Sem CPF/nascimento conferidos, o vínculo é apenas "pendente" — nunca
  // "confirmado" — e a solicitação exige revisão antes de qualquer
  // confirmação automática.
  const bindPatient = (id: string, name: string, verification?: "confirmado" | "pulado" | "pendente") => {
    data.patientId = id;
    data.patientName = name;
    data.patientPhone = currentPhoneDigits || data.patientPhone;
    data.patientVerification = verification ?? data.patientVerification ?? "pendente";
  };

  const finish = (response: string, newState: Partial<ConversationFlowState> = {}, humanHandoff?: boolean) => ({
    response,
    newState: { ...state, data, ...newState } as ConversationFlowState,
    ...(humanHandoff ? { humanHandoff: true as const } : {}),
  });

  // ---------- Regra de modalidade do médico (consultas) ----------
  // A modalidade configurada no cadastro do médico é a regra de
  // aceitação: CONVENIO só atende convênio, PARTICULAR só particular,
  // AMBAS aceita os dois. Ausente ou incompatível → handoff humano;
  // nunca se presume aceitação.
  const wantedModality = (): "CONVENIO" | "PARTICULAR" | null =>
    data.modality === "convenio" ? "CONVENIO" : data.modality === "particular" ? "PARTICULAR" : null;
  const modalityAccepted = (config: string | null | undefined, wanted: "CONVENIO" | "PARTICULAR") =>
    !!config && (config === "AMBAS" || config === wanted);
  const modalityOptions = () => (data.professionalOptions as ProfessionalOption[] | undefined) ?? [];
  const modalityById = () => new Map(modalityOptions().map(o => [o.id, o.modality ?? null]));

  const modalityHandoff = (label: string) => finish(
    `Para ${label}, não consegui confirmar o atendimento ${wantedModality() === "CONVENIO" ? "por convênio" : "particular"} — a configuração de modalidades precisa ser verificada pela recepção. Vou te encaminhar para um atendente.`,
    { activeFlow: null },
    true,
  );

  // Profissional específico sem modalidade compatível → handoff.
  // "Qualquer horário" (sem professionalId) filtra os slots abaixo.
  const specificProfessionalBlocked = (): boolean => {
    const wanted = wantedModality();
    if (!wanted || !data.professionalId) return false;
    const m = modalityById().get(data.professionalId) ?? null;
    return !modalityAccepted(m, wanted);
  };

  // Slots ofertáveis pela modalidade escolhida: com profissional
  // específico, o gate acima já barrou; sem profissional ("qualquer"),
  // só entram horários de médicos configurados e compatíveis.
  const filterSlotsByModality = (slots: OfferedSlot[]): OfferedSlot[] => {
    const wanted = wantedModality();
    if (!wanted || data.professionalId) return slots;
    const byId = modalityById();
    return slots.filter(s => !!s.professionalId && modalityAccepted(byId.get(s.professionalId) ?? null, wanted));
  };

  const needDeps = () => {
    if (deps) return true;
    return false;
  };

  // ---------- Avanço automático por dicas já conhecidas ----------
  // Cada etapa, ao concluir, tenta responder as próximas com o que já foi
  // informado — o paciente nunca repete dados já fornecidos.

  const offerSpecialties = async () => {
    if (!needDeps()) return finish(UNAVAILABLE, { step: 2 });
    try {
      const specialties = await deps!.listSpecialties();
      if (specialties.length === 0) {
        return finish("No momento não há especialidades com horários disponíveis na agenda. Por favor, solicite atendimento humano para verificar com a recepção.", { activeFlow: null });
      }
      data.specialtyOptions = specialties;
      if (data.specialtyQuery && !data.specialtyId) {
        const m = matchCatalogOption(specialties, data.specialtyQuery);
        if (m) {
          data.specialtyId = m.id;
          data.specialty = m.name;
          return offerProfessionals();
        }
      }
      let menu = "Com qual especialidade da Proctogastro deseja agendar?\n\n";
      specialties.forEach((s, i) => { menu += `${i + 1}️⃣ ${s.name}\n`; });
      menu += `${specialties.length + 1}️⃣ Não sei informar / Quero ajuda`;
      return finish(menu, { step: 3, lastQuestion: "specialty" });
    } catch {
      return finish(UNAVAILABLE, { step: 2 });
    }
  };

  const offerProfessionals = async () => {
    if (!needDeps() || !data.specialtyId) return finish(UNAVAILABLE, { step: 3 });
    try {
      const professionals = await deps!.listProfessionals(data.specialtyId);
      if (professionals.length === 0) {
        return finish(`No momento não há profissionais com horários disponíveis para ${data.specialty}. Por favor, solicite atendimento humano para verificar com a recepção.`, { activeFlow: null });
      }
      data.professionalOptions = professionals;
      if (!data.professionalName) {
        if (data.professionalAny) {
          data.professionalId = undefined;
          data.professionalName = "Primeiro horário disponível";
        } else if (data.professionalQuery) {
          const m = matchCatalogOption(professionals, data.professionalQuery);
          if (m) {
            data.professionalId = m.id;
            data.professionalName = m.name;
          }
        }
      }
      if (data.professionalName) return offerSlots();
      let menu = `Profissionais disponíveis para ${data.specialty}:\n\n`;
      professionals.forEach((p, i) => { menu += `${i + 1}️⃣ ${p.name}\n`; });
      menu += "Digite o número, o nome do profissional, ou \"qualquer\" para o primeiro horário disponível.";
      return finish(menu, { step: 4, lastQuestion: "professional" });
    } catch {
      return finish(UNAVAILABLE, { step: 3 });
    }
  };

  const offerSlots = async () => {
    if (!needDeps() || !data.specialtyId) return finish(UNAVAILABLE, { step: 4 });
    if (specificProfessionalBlocked()) {
      return modalityHandoff(data.professionalName ?? "esse profissional");
    }
    try {
      const raw = await deps!.listSlots({ specialtyId: data.specialtyId, professionalId: data.professionalId ?? null, limit: 60 });
      const slots = filterSlotsByModality(raw);
      if (slots.length === 0) {
        if (raw.length && !data.professionalId) {
          return modalityHandoff("os profissionais disponíveis");
        }
        return finish(`Não encontrei horários futuros disponíveis para ${data.specialty} com ${data.professionalName}. Por favor, solicite atendimento humano para verificar outras opções com a recepção.`, { activeFlow: null });
      }
      const pref = data.slotPreference;
      const pool = pref ? filterSlotsByPreference(slots, pref) : slots;
      const usable = pool.length ? pool : slots;
      data.slotOptions = slots;
      data.slotOptionsAt = Date.now();
      data.slotView = usable.slice(0, 12).map(s => s.id);
      // "Primeiro horário" só auto-avança quando a preferência filtrada
      // retorna resultado — nunca escolhe slot fora do pedido do paciente.
      if (pref?.earliest && pool.length) {
        return proceedToPatient(pool[0]);
      }
      let menu = `Horários disponíveis — ${data.specialty} — ${data.professionalName}:\n\n`;
      usable.slice(0, 12).forEach((s, i) => {
        menu += `${i + 1}️⃣ ${fmtSlot(s.startsAt)}${s.professionalName ? ` — ${s.professionalName}` : ""}\n`;
      });
      const note = prefNoteText(pref);
      if (note) menu += `\n${note}\n`;
      menu += "\nResponda com o número do horário, ou informe uma data (ex.: 20/11) para ver outro dia.";
      return finish(menu, { step: 5, lastQuestion: "slot_selection" });
    } catch {
      return finish(UNAVAILABLE, { step: 4 });
    }
  };

  const proceedToPatient = async (slot: OfferedSlot) => {
    // Revalida o horário contra a agenda atual antes de avançar: slot
    // removido/ocupado ou fora da modalidade configurada não gera
    // solicitação — a lista é renovada e o paciente escolhe de novo.
    // A consulta usa os mesmos filtros da oferta (especialidade +
    // profissional + modalidade), então um horário de outra
    // especialidade nunca é confirmado por engano.
    if (needDeps() && data.specialtyId) {
      try {
        const freshRaw = await deps!.listSlots({
          specialtyId: data.specialtyId,
          professionalId: data.professionalId ?? null,
          limit: 60,
        });
        // O filtro de modalidade só se aplica quando as opções de
        // profissional estão no estado — sem elas não há como
        // reclassificar, e o slot já passou pelo gate na oferta.
        const fresh = data.professionalOptions?.length ? filterSlotsByModality(freshRaw) : freshRaw;
        if (!fresh.some(s => s.id === slot.id)) {
          return backToSlotSelection("O horário escolhido não está mais disponível. Estes são os horários atuais:");
        }
      } catch {
        // Falha na revalidação não bloqueia: a solicitação segue
        // PENDING e a recepção confirma a vaga.
      }
    }
    data.slotId = slot.id;
    data.slotLabel = `${fmtSlot(slot.startsAt)}${slot.professionalName ? ` — ${slot.professionalName}` : ""}`;
    data.slotStartsAt = slot.startsAt;
    // Paciente já identificado nesta conversa → confirmação direta, sem
    // pedir nome/documento novamente.
    if (data.patientId) {
      return finish(await confirmationPrompt(data), { step: 7, lastQuestion: "request_confirm" });
    }
    delete data.patientStage;
    delete data.patientCandidates;
    // Atendimento para terceiro ("para minha mãe"): o cadastro buscado pelo
    // telefone pode ser de qualquer pessoa da família — a pergunta de
    // confirmação e a coleta de nome miram quem vai à consulta.
    const thirdParty = data.referredPatient === "third_party";
    const nameAsk = thirdParty ? "o nome completo de quem vai à consulta" : "o seu nome completo";
    const phoneDigits = (ctx?.phone ?? "").replace(/\D/g, "");
    if (phoneDigits && deps) {
      try {
        const candidates = await deps.findPatientsByPhone(phoneDigits);
        data.patientCandidates = candidates;
        if (candidates.length === 1) {
          data.patientStage = "confirm";
          const confirmQ = thirdParty
            ? `Encontrei um cadastro no nome de *${candidates[0].fullName}*. É a pessoa que vai à consulta?\n\n1️⃣ Sim\n2️⃣ Não é essa pessoa`
            : `Encontrei um cadastro no nome de *${candidates[0].fullName}*. É você?\n\n1️⃣ Sim\n2️⃣ Não, sou outra pessoa`;
          return finish(confirmQ, { step: 6, lastQuestion: "patient_confirm" });
        }
        if (candidates.length > 1) {
          data.patientStage = "choose";
          return finish(`Encontrei mais de um cadastro com este telefone. Qual é ${nameAsk}?`, { step: 6, lastQuestion: "patient_name" });
        }
      } catch {
        // falha na busca não bloqueia: segue para cadastro
      }
    }
    data.patientStage = "name";
    return finish(`Para continuar, preciso de ${nameAsk}.`, { step: 6, lastQuestion: "patient_name" });
  };

  const backToSlotSelection = async (note?: string) => {
    delete data.slotId;
    delete data.slotLabel;
    delete data.slotStartsAt;
    delete data.slotOptions;
    delete data.slotView;
    delete data.changeRequested;
    if (!needDeps() || !data.specialtyId) return finish(UNAVAILABLE, { step: 5 });
    if (specificProfessionalBlocked()) {
      return modalityHandoff(data.professionalName ?? "esse profissional");
    }
    try {
      const raw = await deps!.listSlots({ specialtyId: data.specialtyId, professionalId: data.professionalId ?? null, limit: 60 });
      const slots = filterSlotsByModality(raw);
      if (slots.length === 0) {
        if (raw.length && !data.professionalId) {
          return modalityHandoff("os profissionais disponíveis");
        }
        return finish(`Não encontrei outros horários futuros disponíveis para ${data.specialty} com ${data.professionalName}. Por favor, solicite atendimento humano para verificar outras opções com a recepção.`, { activeFlow: null });
      }
      // Preferência declarada na mensagem de troca ("quero mudar para as dez",
      // "prefiro de manhã") filtra a nova lista — nunca escolhe fora do pedido.
      const pref = data.slotPreference;
      const usable = pref ? filterSlotsByPreference(slots, pref) : slots;
      const view = usable.length ? usable : slots;
      data.slotOptions = slots;
      data.slotOptionsAt = Date.now();
      data.slotView = view.slice(0, 12).map(s => s.id);
      let menu = note ? `${note}\n\n` : "";
      menu += `Horários disponíveis — ${data.specialty} — ${data.professionalName}:\n\n`;
      view.slice(0, 12).forEach((s, i) => {
        menu += `${i + 1}️⃣ ${fmtSlot(s.startsAt)}${s.professionalName ? ` — ${s.professionalName}` : ""}\n`;
      });
      const prefNote = prefNoteText(pref);
      if (prefNote) menu += `\n${prefNote}\n`;
      menu += "\nResponda com o número do horário, ou informe uma data (ex.: 20/11) para ver outro dia.";
      return finish(menu, { step: 5, lastQuestion: "slot_selection" });
    } catch {
      return finish(UNAVAILABLE, { step: 5 });
    }
  };

  const advanceAfterModality = async () => {
    if (data.modality === "convenio" && !data.convenioName) {
      data.awaitingPlanName = true;
      return finish("Qual o nome do seu plano de saúde? (ex.: Unimed, Bradesco Saúde)", { step: 1, lastQuestion: "convenio_plan" });
    }
    data.awaitingPlanName = false;
    if (data.consultationType) return offerSpecialties();
    return finish("Qual o motivo da consulta?\n\n1️⃣ Primeira Consulta\n2️⃣ Retorno (Obs.: O prazo de retorno é confirmado pela recepção)", { step: 2, lastQuestion: "consultation_type" });
  };

  // ---------- Passo 2.1 — Modalidade (+ plano quando convênio) ----------
  if (step === 1) {
    if (data.awaitingPlanName) {
      if (/^(1|2|primeira|retorno|convênio|convenio|particular)/.test(normalized) || normalized.length < 2) {
        return finish("Por favor, informe o nome do seu plano de saúde (ex.: Unimed, Bradesco Saúde).", { step: 1, lastQuestion: "convenio_plan" });
      }
      // Valida o plano contra o catálogo de convênios sincronizado. Sem
      // catálogo disponível, aceita o texto livre (comportamento anterior).
      const convenios = deps?.listConvenios ? await deps.listConvenios().catch(() => []) : [];
      if (convenios.length) {
        const planNorm = norm(message);
        const base = (name: string) => norm(name).replace(/\bdemo\b/g, "").replace(/\s+/g, " ").trim();
        const displayName = (name: string) => name.replace(/\s+DEMO\s*$/i, "").trim() || name;
        const match = convenios.find(c => {
          const b = base(c.name);
          return !!b && (planNorm.includes(b) || b.includes(planNorm));
        });
        if (!match) {
          const accepted = convenios.map(c => displayName(c.name)).join(", ");
          return finish(`Não encontrei o plano "${message.trim()}" entre os convênios atendidos pela clínica. Os planos aceitos são: ${accepted}. Se o seu plano não estiver na lista, a recepção confirma — pode digitar o nome correto ou 0 para falar com a recepção.`, { step: 1, lastQuestion: "convenio_plan" });
        }
        data.convenioName = displayName(match.name);
      } else {
        data.convenioName = message.trim();
      }
      data.awaitingPlanName = false;
      return advanceAfterModality();
    }
    if (normalized === "1" || normalized.includes("convenio") || normalized.includes("plano")) {
      data.modality = "convenio";
    } else if (normalized === "2" || normalized.includes("particular")) {
      data.modality = "particular";
    } else if (data.modality !== "convenio" && data.modality !== "particular") {
      // Nem número nem palavra-chave: modalidade pode ter vindo só de pista
      // (ex.: nome do plano). Sem pista, repete a pergunta.
      return finish("Por favor, selecione uma opção:\n\n1️⃣ Convênio (Plano de Saúde)\n2️⃣ Particular", { step: 1 });
    }
    return advanceAfterModality();
  }

  // ---------- Passo 2.2 — Tipo de consulta → carrega especialidades do Supabase ----------
  if (step === 2) {
    if (!data.consultationType) {
      if (normalized === "1" || /(primeira|1ª|inicial|nova consulta|primeira vez|nunca|paciente novo|sou novo|sou nova)/.test(normalized)) {
        data.consultationType = "primeira";
      } else if (normalized === "2" || /(retorno|reconsulta|ja fui|já fui|sou paciente|me consultei|ja me consultei|ja consultei|já consultei|acompanhamento|retornando)/.test(normalized)) {
        data.consultationType = "retorno";
      } else {
        return finish("Por favor, selecione uma opção:\n\n1️⃣ Primeira Consulta\n2️⃣ Retorno", { step: 2 });
      }
    }
    return offerSpecialties();
  }

  // ---------- Passo 2.3 — Especialidade ----------
  if (step === 3) {
    const options = (data.specialtyOptions as SpecialtyOption[] | undefined) ?? [];
    // Especialidade já resolvida por pista → avança sem repetir a pergunta
    if (data.specialtyId) return offerProfessionals();
    let picked: SpecialtyOption | undefined;

    if (data.awaitingSpecHelp) {
      // IA textual: tenta casar a descrição com uma especialidade real do catálogo
      const scored = options
        .map(s => {
          const tokens = norm(s.name).split(/[^a-z0-9]+/).filter(t => t.length >= 5);
          const hits = tokens.filter(t => normalized.includes(t)).length;
          return { s, hits };
        })
        .filter(x => x.hits > 0)
        .sort((a, b) => b.hits - a.hits);
      if (scored.length === 1 || (scored.length > 1 && scored[0].hits > scored[1].hits)) {
        picked = scored[0].s;
      } else {
        return finish("Não identifiquei a especialidade pela sua descrição. Por favor, escolha uma das opções da lista ou digite 0 para falar com a recepção.\n\n" + options.map((s, i) => `${i + 1}️⃣ ${s.name}`).join("\n"), { step: 3, lastQuestion: "specialty" });
      }
    } else {
      const num = parseInt(normalized, 10);
      if (!Number.isNaN(num) && num >= 1 && num <= options.length) {
        picked = options[num - 1];
      } else if (num === options.length + 1 || SPECIALTY_HELP.test(normalized)) {
        data.needsHelpWithSpecialty = true;
        data.awaitingSpecHelp = true;
        return finish("Sem problema. Descreva em uma frase o que você deseja consultar (ex.: \"dor de barriga\", \"verificar intestino\") e eu indico a especialidade mais adequada. Não substituo avaliação médica — a recepção confirma tudo.", { step: 3, lastQuestion: "specialty_help" });
      } else {
        const byName = options.find(s => normalized.includes(norm(s.name)) || norm(s.name).includes(normalized));
        // Resposta explícita por nome tem prioridade sobre a pista guardada.
        picked = byName ?? (data.specialtyQuery ? matchCatalogOption(options, data.specialtyQuery) : undefined);
      }
      if (!picked) {
        return finish("Por favor, selecione uma das especialidades:\n\n" + options.map((s, i) => `${i + 1}️⃣ ${s.name}`).join("\n") + `\n${options.length + 1}️⃣ Não sei informar / Quero ajuda`, { step: 3 });
      }
    }

    data.awaitingSpecHelp = false;
    data.specialtyId = picked.id;
    data.specialty = picked.name;
    return offerProfessionals();
  }

  // ---------- Passo 2.4 — Profissional ----------
  if (step === 4) {
    const options = (data.professionalOptions as ProfessionalOption[] | undefined) ?? [];
    if (data.professionalName) return offerSlots();
    let pickedId: string | null = null;
    let pickedName = "";

    const num = parseInt(normalized, 10);
    if (!Number.isNaN(num) && num >= 1 && num <= options.length) {
      pickedId = options[num - 1].id;
      pickedName = options[num - 1].name;
    } else {
      // "qualquer" explícito na mensagem atual tem prioridade sobre pistas.
      const anyNow = normalized === "qualquer" || normalized === "tanto faz" || normalized === "primeiro" || normalized === "ajuda";
      if (anyNow) {
        pickedId = null;
        pickedName = "Primeiro horário disponível";
      } else {
        // Nome explícito na mensagem atual tem prioridade sobre a pista guardada.
        const byName = options.find(p => normalized.includes(norm(p.name)) || norm(p.name).includes(normalized));
        if (byName) {
          pickedId = byName.id;
          pickedName = byName.name;
        } else if (data.professionalQuery) {
          const m = matchCatalogOption(options, data.professionalQuery);
          if (m) {
            pickedId = m.id;
            pickedName = m.name;
          }
        } else if (data.professionalAny) {
          pickedId = null;
          pickedName = "Primeiro horário disponível";
        }
      }
      if (pickedId === null && !pickedName) {
        return finish("Por favor, escolha um profissional pelo número ou nome, ou digite \"qualquer\":\n\n" + options.map((p, i) => `${i + 1}️⃣ ${p.name}`).join("\n"), { step: 4 });
      }
    }

    data.professionalId = pickedId ?? undefined;
    data.professionalName = pickedName;
    return offerSlots();
  }

  // ---------- Passo 2.5 — Data/horário ----------
  if (step === 5) {
    // Opções expiradas nunca são reapresentadas como atuais: estado
    // retomado após o TTL reconsulta a agenda (mesmos filtros de
    // especialidade, profissional e modalidade da oferta original).
    if (!data.slotId && (!data.slotOptionsAt || Date.now() - data.slotOptionsAt > SLOT_OPTIONS_TTL_MS)) {
      return offerSlots();
    }
    const all = (data.slotOptions as OfferedSlot[] | undefined) ?? [];
    const viewIds = (data.slotView as string[] | undefined) ?? [];
    const view = viewIds.map(id => all.find(s => s.id === id)).filter((s): s is OfferedSlot => !!s);

    // Pedido de troca de horário ("quero mudar", "prefiro outro") → seleção
    // renovada; paciente já identificado é preservado.
    if (isChangeRequest(normalized)) {
      return backToSlotSelection("Entendi! Estes são os horários atuais:");
    }

    // Horário já escolhido por pista ("primeiro horário", "mais cedo")
    if (data.slotId) {
      const slot = all.find(s => s.id === data.slotId);
      if (slot) return proceedToPatient(slot);
    }

    const num = parseInt(normalized, 10);
    const isNumericPick = !Number.isNaN(num) && num >= 1 && num <= view.length;

    const dateMatch = normalized.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
    if (dateMatch) {
      const [, dd, mm, yy] = dateMatch;
      const year = yy ? (yy.length === 2 ? `20${yy}` : yy) : new Date().getFullYear().toString();
      const filtered = all.filter(s => {
        const d = new Date(s.startsAt);
        const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Belem", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
        return parts === `${year}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
      });
      if (filtered.length === 0) {
        return finish(`Não há horários disponíveis em ${dd.padStart(2, "0")}/${mm.padStart(2, "0")}. Informe outra data ou um número da lista anterior.`, { step: 5 });
      }
      data.slotView = filtered.slice(0, 15).map(s => s.id);
      let menu = `Horários em ${dd.padStart(2, "0")}/${mm.padStart(2, "0")}:\n\n`;
      filtered.slice(0, 15).forEach((s, i) => {
        menu += `${i + 1}️⃣ ${fmtSlot(s.startsAt)}${s.professionalName ? ` — ${s.professionalName}` : ""}\n`;
      });
      return finish(menu + "\nResponda com o número do horário.", { step: 5, lastQuestion: "slot_selection" });
    }

    // Preferência de agenda em linguagem natural ("segunda de manhã",
    // "mais cedo", "próxima semana"). Respostas numéricas/data têm prioridade.
    if (!isNumericPick && data.slotPreference && Object.keys(data.slotPreference).length) {
      const filtered = filterSlotsByPreference(all, data.slotPreference);
      if (filtered.length) {
        if (data.slotPreference.earliest) {
          return proceedToPatient(filtered[0]);
        }
        data.slotView = filtered.slice(0, 15).map(s => s.id);
        let menu = "Horários conforme sua preferência:\n\n";
        filtered.slice(0, 15).forEach((s, i) => {
          menu += `${i + 1}️⃣ ${fmtSlot(s.startsAt)}${s.professionalName ? ` — ${s.professionalName}` : ""}\n`;
        });
        menu += `\n${prefNoteText(data.slotPreference)}\nResponda com o número do horário, ou informe uma data (ex.: 20/11) para ver outro dia.`;
        return finish(menu, { step: 5, lastQuestion: "slot_selection" });
      }
    }

    if (isNumericPick) {
      return proceedToPatient(view[num - 1]);
    }

    return finish("Por favor, responda com o número do horário da lista, ou informe uma data no formato dd/mm.\n\n" + view.map((s, i) => `${i + 1}️⃣ ${fmtSlot(s.startsAt)}${s.professionalName ? ` — ${s.professionalName}` : ""}`).join("\n"), { step: 5 });
  }

  // ---------- Passo 2.6 — Identificação do paciente ----------
  if (step === 6) {
    // Paciente já identificado nesta conversa (retomada/contexto) → não
    // pedir dados novamente; segue direto para a confirmação do pedido.
    if (data.patientId) {
      return finish(await confirmationPrompt(data), { step: 7, lastQuestion: "request_confirm" });
    }
    const candidates = (data.patientCandidates as PatientCandidate[] | undefined) ?? [];
    const stage = data.patientStage ?? "name";
    // Nome + telefone não bastam para identificação segura: quando o cadastro
    // encontrado tem CPF ou nascimento registrados, exigimos um deles para
    // confirmar que é a mesma pessoa. "pular" segue com registro pendente de
    // validação pela recepção.
    const needsVerify = (c?: PatientCandidate) => !!(c && (c.document || c.birthDate));
    // Candidato sem documento/nascimento no cadastro: nome+telefone não
    // bastam — o CPF é exigido para decidir o vínculo (match oficial por
    // documento ou enriquecimento do cadastro WA_AKG).
    const askCpf = (c: PatientCandidate) => {
      data.cpfCandidateId = c.id;
      data.patientStage = "cpf";
      data.fullName = c.fullName;
      return finish(
        `Para concluir o cadastro de *${c.fullName}*, informe o CPF.`,
        { step: 6, lastQuestion: "patient_cpf" },
      );
    };
    const goVerify = (c: PatientCandidate) => {
      data.verifyCandidateId = c.id;
      data.patientStage = "verify";
      return finish(
        `Para confirmar que o atendimento é para *${c.fullName}*, informe o CPF ou a data de nascimento (dd/mm/aaaa) do cadastro.\n\n` +
        `Se preferir não informar, responda "pular" — a recepção valida depois.`,
        { step: 6, lastQuestion: "patient_verify" },
      );
    };

    if (stage === "confirm") {
      const candidate = candidates[0];
      if (isYes(message)) {
        if (needsVerify(candidate)) return goVerify(candidate);
        return askCpf(candidate);
      }
      if (isNo(message)) {
        data.patientStage = "name";
        const thirdParty = data.referredPatient === "third_party";
        return finish(thirdParty ? "Sem problema. Qual é o nome completo de quem vai à consulta?" : "Sem problema. Qual é o seu nome completo?", { step: 6, lastQuestion: "patient_name" });
      }
      return finish(
        data.referredPatient === "third_party"
          ? `Só para confirmar: o cadastro encontrado está no nome de *${candidate.fullName}*. É a pessoa que vai à consulta?\n\n1️⃣ Sim\n2️⃣ Não é essa pessoa`
          : `Só para confirmar: o cadastro encontrado está no nome de *${candidate.fullName}*. É você?\n\n1️⃣ Sim\n2️⃣ Não`,
        { step: 6 },
      );
    }

    if (stage === "choose") {
      const matched = candidates.find(c => nameMatches(c.fullName, message));
      if (matched) {
        if (needsVerify(matched)) return goVerify(matched);
        return askCpf(matched);
      }
      // sem correspondência → trata a mensagem como nome de paciente novo
    }

    // stage 'verify': confere CPF ou nascimento com o cadastro encontrado.
    if (stage === "verify") {
      const candidate = (data.patientCandidates ?? []).find((c: PatientCandidate) => c.id === data.verifyCandidateId)
        ?? (data.patientCandidates ?? [])[0];
      if (!candidate) {
        data.patientStage = "name";
        return finish("Para continuar, preciso do seu nome completo.", { step: 6, lastQuestion: "patient_name" });
      }
      if (/^(pular|prefiro nao|nao quero|nao tenho|depois|agora nao|nao informado)/.test(normalized)) {
        // "Pular" NÃO autoriza vincular o atendimento a um cadastro que pode
        // ser de outra pessoa: sem CPF/nascimento conferidos não há como
        // provar identidade. Seguimos para cadastro com o nome declarado —
        // a deduplicação por telefone+nome decide se é a mesma pessoa.
        data.patientStage = "name";
        delete data.verifyCandidateId;
        return finish(
          `Entendido. Para não vincular o atendimento ao cadastro errado, me informe o nome completo de quem vai à consulta.`,
          { step: 6, lastQuestion: "patient_name" },
        );
      }
      const { cpf: cpfV } = extractCpf(message);
      const { birthDate: birthV } = extractBirthDate(message);
      const docMatch = !!(cpfV && candidate.document && cpfV === candidate.document.replace(/\D/g, ""));
      const birthMatch = !!(birthV && candidate.birthDate && birthV === candidate.birthDate);
      if (docMatch || birthMatch) {
        bindPatient(candidate.id, candidate.fullName, "confirmado");
        return finish(await confirmationPrompt(data), { step: 7, lastQuestion: "request_confirm" });
      }
      if (cpfV || birthV) {
        // Dado informado não confere: provavelmente outra pessoa no mesmo
        // telefone — volta à coleta de nome para cadastro próprio.
        data.patientStage = "name";
        return finish(
          `Esses dados não conferem com o cadastro de *${candidate.fullName}*. ` +
          (data.referredPatient === "third_party"
            ? `Se o atendimento for para outra pessoa, me informe o nome completo de quem vai à consulta.`
            : `Se o atendimento for para outra pessoa, me informe o nome completo.`),
          { step: 6, lastQuestion: "patient_name" },
        );
      }
      return finish(
        "Não consegui validar. Informe o CPF ou a data de nascimento do cadastro (dd/mm/aaaa), ou responda \"pular\".",
        { step: 6, lastQuestion: "patient_verify" },
      );
    }

    // stage 'cpf': candidato confirmado sem documento no cadastro — o
    // CPF informado é obrigatório e decide o vínculo: match global por
    // documento prefere a identidade oficial; sem match, enriquece o
    // cadastro WA_AKG do candidato (in-place, sem duplicar).
    if (stage === "cpf") {
      const candidate = (data.patientCandidates ?? []).find((c: PatientCandidate) => c.id === data.cpfCandidateId)
        ?? (data.patientCandidates ?? [])[0];
      if (!candidate) {
        data.patientStage = "name";
        delete data.cpfCandidateId;
        return finish("Para continuar, preciso do seu nome completo.", { step: 6, lastQuestion: "patient_name" });
      }
      const { cpf: cpfIn } = extractCpf(message);
      if (!cpfIn || !isValidCpf(cpfIn)) {
        return finish("Esse CPF não parece válido — confira os números e informe novamente.", { step: 6, lastQuestion: "patient_cpf" });
      }
      data.cpf = cpfIn;
      // Match por documento em qualquer fonte — oficial XCLINIC primeiro.
      if (deps?.findPatientsByDocument) {
        const byDoc = await deps.findPatientsByDocument(cpfIn).catch(() => [] as PatientCandidate[]);
        const official = byDoc.find(p => p.id !== candidate.id);
        if (official) {
          bindPatient(official.id, official.fullName, "confirmado");
          return finish(await confirmationPrompt(data), { step: 7, lastQuestion: "request_confirm" });
        }
      }
      // Sem identidade oficial: enriquece o cadastro WA_AKG do candidato
      // com o CPF (permite match por documento na conciliação futura).
      // Registros XCLINIC não são alterados — documento oficial só vem
      // da recepção.
      if (candidate.source === "WA_AKG" && deps?.updatePatientDocument) {
        await deps.updatePatientDocument(candidate.id, cpfIn).catch(() => {});
      }
      bindPatient(candidate.id, candidate.fullName, "pendente");
      return finish(await confirmationPrompt(data), { step: 7, lastQuestion: "request_confirm" });
    }

    // Cadastro do paciente novo: nome completo + CPF + data de nascimento.
    // Dados já informados nunca são pedidos de novo; paciente existente
    // (etapas confirm/choose) pula esta coleta por já estar registrado.
    const registerPatient = async () => {
      if (!needDeps()) return finish(UNAVAILABLE, { step: 6 });
      try {
        const phoneDigits = (ctx?.phone ?? "").replace(/\D/g, "") || undefined;
        const created = await deps!.upsertPatient({
          fullName: data.fullName!,
          phone: phoneDigits,
          document: data.cpf || undefined,
          birthDate: data.birthDate,
        });
        bindPatient(created.id, data.fullName!);
        return finish(await confirmationPrompt(data), { step: 7, lastQuestion: "request_confirm" });
      } catch {
        return finish("Não consegui registrar seu cadastro agora. Por favor, tente novamente ou solicite atendimento humano.", { step: 6, lastQuestion: "patient_documents" });
      }
    };

    // stage 'documents': CPF e/ou nascimento ainda pendentes.
    if (stage === "documents") {
      if (/^(pular|prefiro nao|nao quero|nao tenho|sem (cpf|documento)|depois|agora nao|nao informado|nao se aplica)/.test(normalized)) {
        return registerPatient();
      }
      const { cpf: cpf2, rest: rest2 } = extractCpf(message);
      const { birthDate: birth2, rest: rest3 } = extractBirthDate(rest2);
      if (cpf2) {
        if (!isValidCpf(cpf2)) {
          return finish("Esse CPF não parece válido — confira os números e informe novamente (ou responda \"pular\" para seguir sem ele).", { step: 6, lastQuestion: "patient_documents" });
        }
        data.cpf = cpf2;
      }
      if (birth2) data.birthDate = birth2;
      else if (BIRTH_RE.test(rest3)) {
        return finish("Essa data de nascimento não é válida. Use o formato dd/mm/aaaa (ou responda \"pular\").", { step: 6, lastQuestion: "patient_documents" });
      }
      if (data.cpf && data.birthDate) return registerPatient();
      const missing = [!data.cpf && "CPF", !data.birthDate && "data de nascimento"].filter(Boolean).join(" e ");
      return finish(`Ainda preciso do ${missing} para concluir seu cadastro.`, { step: 6, lastQuestion: "patient_documents" });
    }

    // stage 'name' (ou 'choose' sem match): cadastrar novo paciente WA_AKG
    const { cpf, rest } = extractCpf(message);
    const { birthDate, rest: restNoBirth } = extractBirthDate(rest);
    const cpfOk = cpf && isValidCpf(cpf) ? cpf : undefined;
    const fullName = restNoBirth.replace(/\s+/g, " ").trim();
    const thirdParty = data.referredPatient === "third_party";
    const tokens = fullName.split(/\s+/).filter(t => /[\p{L}]/u.test(t));
    if (tokens.length < 2) {
      return finish(thirdParty ? "Por favor, informe o nome completo de quem vai à consulta (nome e sobrenome)." : "Por favor, informe seu nome completo (nome e sobrenome).", { step: 6, lastQuestion: "patient_name" });
    }
    data.fullName = fullName;
    if (cpfOk) data.cpf = cpfOk;
    if (birthDate) data.birthDate = birthDate;
    if (data.cpf && data.birthDate) return registerPatient();
    data.patientStage = "documents";
    return finish(
      "Para concluir seu cadastro, informe seu CPF e data de nascimento (dd/mm/aaaa).\n\n" +
      "Se preferir não informar agora, responda \"pular\" — a recepção complementa depois.",
      { step: 6, lastQuestion: "patient_documents" },
    );
  }

  // ---------- Passo 2.7/2.8 — Confirmação e registro da solicitação ----------
  if (step === 7) {
    if (isNo(message) || normalized === "corrigir" || normalized === "alterar") {
      return finish("Solicitação cancelada. Se quiser recomeçar, digite \"2\" no menu principal. Obrigado!", { activeFlow: null });
    }
    // Pedido de troca antes de confirmar → volta à seleção sem perder
    // paciente/profissional já informados.
    if (isChangeRequest(normalized)) {
      if (/profissional|medico|médico|doutor/.test(normalized)) {
        delete data.professionalId;
        delete data.professionalName;
        delete data.slotId;
        delete data.slotLabel;
        delete data.slotStartsAt;
        delete data.slotOptions;
        delete data.slotView;
        return offerProfessionals();
      }
      return backToSlotSelection("Entendi! Estes são os horários atuais:");
    }
    if (!isYes(message)) {
      return finish(await confirmationPrompt(data), { step: 7 });
    }
    if (!needDeps() || !ctx || !data.patientId || !data.slotId || !data.specialtyId) {
      return finish("Não consegui concluir o registro da solicitação. Por favor, solicite atendimento humano para verificar.", { step: 7 });
    }

    const modality = data.modality === "convenio" ? "CONVENIO" : "PARTICULAR";
    const consultationType =
      ["retorno", "return"].includes(data.consultationType as string) ? "RETORNO" : "PRIMEIRA";
    const idemKey = `wa-req:${ctx.conversationId}:${data.patientId}:${data.slotId}`;

    // Revalida a vaga no Supabase antes de registrar
    try {
      const fresh = await deps!.listSlots({ specialtyId: data.specialtyId, professionalId: data.professionalId ?? null, limit: 60 });
      if (!fresh.some(s => s.id === data.slotId)) {
        data.slotOptions = fresh;
        data.slotView = fresh.slice(0, 12).map(s => s.id);
        let menu = "Esse horário acabou de ficar indisponível. Estes são os horários atuais:\n\n";
        fresh.slice(0, 12).forEach((s, i) => {
          menu += `${i + 1}️⃣ ${fmtSlot(s.startsAt)}${s.professionalName ? ` — ${s.professionalName}` : ""}\n`;
        });
        return finish(menu + "\nResponda com o número do horário.", { step: 5, lastQuestion: "slot_selection" });
      }
    } catch {
      return finish(UNAVAILABLE, { step: 7 });
    }

    let request: { id: string; status: string; idempotent: boolean; conflict?: boolean };
    try {
      request = await deps!.requestAppointment({
        patientId: data.patientId,
        slotId: data.slotId,
        modality,
        consultationType,
        specialtyId: data.specialtyId,
        professionalId: data.professionalId ?? undefined,
        idempotencyKey: idemKey,
        attendanceContext: {
          source: "whatsapp-menu",
          flow: "consultations",
          convenioName: data.convenioName ?? null,
          patientName: data.patientName ?? null,
          patientVerification: data.patientVerification ?? null,
          patientPhone: data.patientPhone ?? null,
          referredPatient: data.referredPatient ?? null,
        },
      });
    } catch {
      return finish("Não consegui registrar sua solicitação agora. Por favor, tente novamente ou solicite atendimento humano.", { step: 7 });
    }

    // Auditoria do atendimento — falha aqui não invalida a solicitação já persistida
    try {
      await deps!.recordResult({
        sessionId: ctx.sessionId ?? ctx.ownerId,
        conversationId: ctx.conversationId,
        requestId: ctx.requestId,
        patientId: data.patientId,
        menuOption: "consultations",
        modality,
        consultationType,
        specialtyId: data.specialtyId,
        professionalId: data.professionalId ?? undefined,
        requestedSlotId: data.slotId,
        result: "REQUEST_REGISTERED",
        idempotencyKey: `wa-res:${ctx.conversationId}:${data.slotId}`,
        payload: { requestId: request.id, requestStatus: request.status, conflict: !!request.conflict },
      });
    } catch (e) {
      console.warn("[ConsultationFlow] recordAttendanceResult falhou:", e);
    }

    const protocol = request.id.slice(0, 8).toUpperCase();
    const response = pendingRequestText({
      patientName: data.patientName ?? "paciente",
      kind: "consulta",
      serviceLabel: data.specialty ?? "consulta",
      professionalName: data.professionalName ?? null,
      startsAt: data.slotStartsAt ?? "",
      modality,
      convenioName: data.convenioName ?? null,
      attendanceType: consultationType === "PRIMEIRA" ? "Primeira consulta" : "Retorno",
      protocol,
      conflict: !!request.conflict,
    });

    return finish(response, { activeFlow: null, step: undefined, lastQuestion: undefined });
  }

  return finish("Não entendi. Por favor, responda com o número da opção solicitada.", { step });
}

async function confirmationPrompt(data: ConversationFlowState["data"]): Promise<string> {
  const modality = data.modality === "convenio"
    ? `Convênio${data.convenioName ? ` (${data.convenioName})` : ""}`
    : "Particular";
  return (
    `Confirme sua solicitação de consulta:\n\n` +
    `Paciente: ${data.patientName ?? "não identificado"}\n` +
    `Especialidade: ${data.specialty}\n` +
    `Profissional: ${data.professionalName}\n` +
    `Data e horário: ${data.slotLabel}\n` +
    `Modalidade: ${modality}\n` +
    `Tipo: ${["retorno", "return"].includes(data.consultationType as string) ? "Retorno" : "Primeira consulta"}\n\n` +
    `1️⃣ Confirmar solicitação\n2️⃣ Cancelar`
  );
}
