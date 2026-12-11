import { store, storeConfigured, scope } from "../supabase/store";
import * as agenda from "./agenda-store";
import { logger } from "../logger";
import { confirmedAppointmentText } from "./message-templates";
import { examPrepExcerpt } from "./exam-prep";
import { retrieveKnowledge, type KnowledgeSource } from "../knowledge/rag";
import { nationalPhoneDigits, whatsappJidFromDigits } from "./phone";

// ============================================================
// confirmation-service.ts — conciliação agendamento oficial ↔
// solicitação WA_AKG + notificação WhatsApp idempotente.
//
// Regras:
//  - Somente agendamentos oficiais CONFIRMED geram confirmação.
//  - Match exige identidade de paciente (documento ou telefone
//    normalizado) E mesmo slot do espelho. Horário divergente ou
//    candidatos ambíguos → revisão da recepção, nunca envio.
//  - Uma única mensagem por par (agendamento, solicitação);
//    idempotência via clinic_attendance_results (append-only).
//  - Resultado de envio incerto NUNCA é reenviado automaticamente.
//  - Flag CLINIC_WA_AUTO_CONFIRM=true habilita o pipeline; sem ela
//    nenhuma confirmação automática é criada nem enviada.
// ============================================================

export function clinicAutoConfirmEnabled(): boolean {
  return process.env.CLINIC_WA_AUTO_CONFIRM === "true";
}

const digits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "") || null;

// Vínculo explícito e auditável: a recepção pode gravar na origem oficial
// o documento sintético "WA-AKG-<PROTOCOLO>" (8 primeiros chars do id da
// solicitação). É um identificador deliberado, não coincidência de
// nome/telefone/horário — e só existe porque alguém o escreveu na fonte.
const WA_PROTOCOL_DOC = /^WA-AKG-([0-9A-F]{8})$/i;

function requestProtocol(requestId: string): string {
  return requestId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

// ---------- Tipos ----------

export type ApptPatient = {
  id: string;
  full_name: string;
  phone: string | null;
  phone_digits?: string | null;
  document: string | null;
  source_patient_id?: string | null;
};

export type ApptSlot = {
  id: string;
  starts_at: string;
  professional_id: string | null;
  specialty_id: string | null;
  status: string;
};

export type OfficialAppointment = {
  id: string;
  source: string;
  source_appointment_key: string;
  slot_id: string | null;
  patient_id: string | null;
  status: string;
  /** observação do horário importada do XClinic (attributes.xclinic_obs) */
  slotObs?: string | null;
  slot?: ApptSlot | null;
  patient?: ApptPatient | null;
};

export type RequestPatient = {
  id: string;
  full_name: string;
  phone?: string | null;
  phone_digits?: string | null;
  document: string | null;
  identification_state?: string;
};

export type PendingRequest = {
  id: string;
  patient_id: string;
  slot_id: string | null;
  status: string;
  specialty_id: string | null;
  professional_id: string | null;
  modality?: string | null;
  consultation_type?: string | null;
  attendance_context?: Record<string, unknown> | null;
  patient?: RequestPatient | null;
  slot?: ApptSlot | null;
};

export type ConfirmationEventRow = {
  id: string;
  request_id: string;
  result: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
  created_at: string;
};

export type MatchResult =
  | { kind: "AUTO"; request: PendingRequest; matchedBy: "protocol" | "document" | "phone" }
  | { kind: "DIVERGENT"; request: PendingRequest; matchedBy: "protocol" | "document" | "phone" }
  | { kind: "AMBIGUOUS"; candidates: PendingRequest[] }
  | { kind: "NONE" };

// ---------- Match puro (testável) ----------

function patientMatch(appt: OfficialAppointment, req: PendingRequest): "protocol" | "document" | "phone" | null {
  const ap = appt.patient;
  const rp = req.patient;
  if (!ap || !rp) return null;
  // Protocolo na observação do horário (XClinic): vínculo explícito
  // slot ↔ solicitação — o mais forte dos identificadores. Se a obs
  // referencia OUTRO protocolo, este agendamento não é desta
  // solicitação — documento/telefone não devem confirmar por engano.
  const obsProto = appt.slotObs ? /WA-AKG-([0-9A-F]{8})/i.exec(appt.slotObs)?.[1] : null;
  if (obsProto) {
    return obsProto.toUpperCase() === requestProtocol(req.id) ? "protocol" : null;
  }
  const apDocRaw = (ap.document ?? "").trim().toUpperCase();
  const proto = WA_PROTOCOL_DOC.exec(apDocRaw)?.[1];
  if (proto) {
    // Documento sintético de vínculo: não é documento civil — não entra
    // na comparação por dígitos. Somente o protocolo decide.
    return requestProtocol(req.id) === proto.toUpperCase() ? "protocol" : null;
  }
  const apDoc = digits(ap.document);
  const rpDoc = digits(rp.document);
  if (apDoc && rpDoc && apDoc === rpDoc) return "document";
  const apPhone = nationalPhoneDigits(ap.phone_digits ?? ap.phone);
  const rpPhone = nationalPhoneDigits(rp.phone_digits);
  if (apPhone && rpPhone && apPhone === rpPhone) return "phone";
  return null;
}

// Classifica um agendamento oficial contra as solicitações pendentes.
// Somente slot_id idêntico gera AUTO; paciente igual em horário
// diferente é divergência (revisão); >1 candidato é ambíguo.
export function matchConfirmation(
  appt: OfficialAppointment,
  requests: PendingRequest[],
): MatchResult {
  if (appt.status !== "CONFIRMED" || !appt.slot || !appt.patient) return { kind: "NONE" };

  const patientHits = requests
    .map(r => ({ r, by: patientMatch(appt, r) }))
    .filter((x): x is { r: PendingRequest; by: "protocol" | "document" | "phone" } => x.by !== null);
  if (!patientHits.length) return { kind: "NONE" };

  // Protocolo e documento são identificadores fortes; telefone pode ser
  // compartilhado. Quando há hit forte, os hits por telefone são ignorados.
  const strongHits = patientHits.filter(h => h.by === "document" || h.by === "protocol");
  const effective = strongHits.length ? strongHits : patientHits;

  // Match exclusivamente por telefone atingindo pacientes WA_AKG
  // distintos no mesmo número → não há titular confiável: ambíguo.
  if (!strongHits.length) {
    const distinctPatients = new Set(effective.map(h => h.r.patient_id));
    if (distinctPatients.size > 1) {
      return { kind: "AMBIGUOUS", candidates: effective.map(h => h.r) };
    }
  }

  const exact = effective.filter(h => h.r.slot_id != null && h.r.slot_id === appt.slot_id);
  if (exact.length === 1) {
    return { kind: "AUTO", request: exact[0].r, matchedBy: exact[0].by };
  }
  if (exact.length > 1) {
    return { kind: "AMBIGUOUS", candidates: exact.map(h => h.r) };
  }
  // Paciente corresponde mas o horário oficial difere do solicitado.
  const divergent = effective.filter(h => h.r.slot_id != null);
  if (divergent.length === 1) {
    return { kind: "DIVERGENT", request: divergent[0].r, matchedBy: divergent[0].by };
  }
  if (divergent.length > 1) {
    return { kind: "AMBIGUOUS", candidates: divergent.map(h => h.r) };
  }
  return { kind: "NONE" };
}

// ---------- Deps injetáveis ----------

export type ConfirmationDeps = {
  listConfirmedAppointments(): Promise<OfficialAppointment[]>;
  listPendingRequests(): Promise<PendingRequest[]>;
  listCatalogNames(): Promise<Map<string, string>>;
  confirmRequest(requestId: string, patch: { appointmentKey: string; appointmentId: string; officialStartsAt: string; matchedBy: string; confirmedAt: string }): Promise<boolean>;
  recordEvent(input: {
    requestId: string;
    result: string;
    idempotencyKey: string;
    payload: Record<string, unknown>;
  }): Promise<unknown>;
  listConfirmationEvents(): Promise<ConfirmationEventRow[]>;
  findSessionForRequest(requestId: string): Promise<string | null>;
  sendWhatsApp(input: { sessionId: string; jid: string; text: string; idempotencyKey: string; fingerprint: string }): Promise<{ duplicate: boolean }>;
  retrieveKnowledge?: (question: string) => Promise<KnowledgeSource[]>;
  now(): string;
};

const MAX_SEND_ATTEMPTS = 8;
const confKey = (apptKey: string, requestId: string) => `wa-conf:${apptKey}:${requestId}`;

function confirmationText(input: {
  patientName: string;
  specialtyName: string;
  professionalName: string;
  officialStartsAt: string;
  protocol: string;
  exam?: boolean;
  examName?: string | null;
  modality?: string | null;
  consultationType?: string | null;
  convenioName?: string | null;
  prepText?: string | null;
}): string {
  return confirmedAppointmentText({
    patientName: input.patientName,
    kind: input.exam === true ? "exame" : "consulta",
    serviceLabel: input.exam === true ? (input.examName ?? "exame") : input.specialtyName,
    professionalName: input.professionalName,
    startsAt: input.officialStartsAt,
    modality: input.modality ?? "PARTICULAR",
    convenioName: input.convenioName,
    attendanceType: input.consultationType === "RETORNO" ? "Retorno" : input.consultationType === "PRIMEIRA" ? "Primeira consulta" : null,
    protocol: input.protocol,
    prepText: input.prepText,
  });
}

// ---------- Pipeline ----------

// Reconcilia agendamentos oficiais CONFIRMED com solicitações pendentes.
// Idempotente: eventos e transições usam chaves determinísticas.
export async function reconcileOfficialConfirmations(
  deps: ConfirmationDeps,
  source?: string,
): Promise<{ confirmed: number; queued: number; review: number }> {
  const out = { confirmed: 0, queued: 0, review: 0 };
  const [appointments, requests, names] = await Promise.all([
    deps.listConfirmedAppointments(),
    deps.listPendingRequests(),
    deps.listCatalogNames(),
  ]);
  const pending = requests.filter(r => ["PENDING", "PENDING_SYNC"].includes(r.status));

  for (const appt of appointments) {
    if (source && appt.source !== source) continue;
    const match = matchConfirmation(appt, pending);
    const apptKey = appt.source_appointment_key;

    if (match.kind === "NONE") continue;

    if (match.kind === "AMBIGUOUS") {
      await deps.recordEvent({
        requestId: match.candidates[0]?.id ?? "none",
        result: "CONFIRMATION_NEEDS_REVIEW",
        idempotencyKey: `${confKey(apptKey, "review")}`,
        payload: {
          reason: "ambiguous_match",
          appointmentKey: apptKey,
          candidateRequestIds: match.candidates.map(c => c.id),
          officialStartsAt: appt.slot?.starts_at ?? null,
        },
      }).catch(() => {});
      out.review++;
      continue;
    }

    const req = match.request;
    const evidence = {
      appointmentKey: apptKey,
      appointmentId: appt.id,
      requestId: req.id,
      matchedBy: match.matchedBy,
      officialStartsAt: appt.slot?.starts_at ?? null,
      requestedSlotId: req.slot_id,
      sameSlot: req.slot_id === appt.slot_id,
    };

    if (match.kind === "DIVERGENT") {
      await deps.recordEvent({
        requestId: req.id,
        result: "CONFIRMATION_NEEDS_REVIEW",
        idempotencyKey: `${confKey(apptKey, req.id)}:review`,
        payload: { reason: "slot_divergence", ...evidence },
      }).catch(() => {});
      out.review++;
      continue;
    }

    // Telefone compartilhado não identifica um paciente: match apenas por
    // telefone só confirma automaticamente quando a identidade foi
    // efetivamente verificada — patientVerification "confirmado" no fluxo
    // ou paciente já CONFIRMED/MANUAL na base. UNVERIFIED e CANDIDATE
    // (dados apenas informados, nunca conferidos) vão para revisão humana.
    const phoneAutoAllowed =
      match.matchedBy !== "phone" ||
      (req.attendance_context as { patientVerification?: string } | null | undefined)?.patientVerification === "confirmado" ||
      ["CONFIRMED", "MANUAL"].includes(req.patient?.identification_state ?? "");
    if (!phoneAutoAllowed) {
      await deps.recordEvent({
        requestId: req.id,
        result: "CONFIRMATION_NEEDS_REVIEW",
        idempotencyKey: `${confKey(apptKey, req.id)}:review`,
        payload: { reason: "unverified_identity", ...evidence },
      }).catch(() => {});
      out.review++;
      continue;
    }

    // AUTO: confirma a solicitação com referência ao agendamento oficial.
    const confirmed = await deps.confirmRequest(req.id, {
      appointmentKey: apptKey,
      appointmentId: appt.id,
      officialStartsAt: appt.slot?.starts_at ?? "",
      matchedBy: match.matchedBy,
      confirmedAt: deps.now(),
    }).catch(() => false);

    await deps.recordEvent({
      requestId: req.id,
      result: "APPOINTMENT_CONFIRMED",
      idempotencyKey: `${confKey(apptKey, req.id)}:match`,
      payload: evidence,
    }).catch(() => {});

    if (confirmed) out.confirmed++;

    // Enfileira a notificação (idempotente — evento único por par).
    const sessionId = await deps.findSessionForRequest(req.id).catch(() => null);
    const jid = whatsappJidFromDigits(req.patient?.phone_digits ?? req.patient?.phone);
    const exam = (req.attendance_context as { exam?: boolean } | null | undefined)?.exam === true;
    const examName = (req.attendance_context as { examName?: string | null } | null | undefined)?.examName ?? null;
    // Preparo do exame vem da base de conhecimento (verbatim). Congelado
    // no payload do evento — o texto enviado nunca muda entre retries,
    // mantendo o fingerprint de idempotência estável.
    const prepText = exam
      ? await examPrepExcerpt(deps.retrieveKnowledge, examName).catch(() => null)
      : null;
    await deps.recordEvent({
      requestId: req.id,
      result: "CONFIRMATION_QUEUED",
      idempotencyKey: `${confKey(apptKey, req.id)}:queue`,
      payload: {
        ...evidence, sessionId, jid,
        patientName: req.patient?.full_name ?? null,
        specialtyName: req.specialty_id ? names.get(req.specialty_id) ?? null : null,
        professionalName: req.professional_id ? names.get(req.professional_id) ?? null : null,
        exam,
        examName,
        modality: req.modality ?? null,
        consultationType: req.consultation_type ?? null,
        convenioName: (req.attendance_context as { convenioName?: string | null } | null | undefined)?.convenioName ?? null,
        prepText,
      },
    }).catch(() => {});
    out.queued++;
  }
  return out;
}

// Processa a fila de confirmações pendentes. Roda mesmo com SQL Server
// indisponível — depende apenas de Supabase + WhatsApp.
export async function processConfirmationQueue(deps: ConfirmationDeps): Promise<{ sent: number; failed: number; pending: number }> {
  const out = { sent: 0, failed: 0, pending: 0 };
  if (!clinicAutoConfirmEnabled()) return out;

  const events = await deps.listConfirmationEvents();
  // Agrupa por par (appointmentKey, requestId) e determina o estado atual.
  const pairs = new Map<string, { apptKey: string; requestId: string; queued: ConfirmationEventRow | null; sends: ConfirmationEventRow[] }>();
  for (const e of events) {
    // appointmentKey pode conter ':' (ex.: "AREQ:123") — requestId é UUID
    // ou "review"; parse pelo sufixo estável à direita.
    const m = /^wa-conf:(.+):([0-9a-fA-F-]{36}|review)(?::(.*))?$/.exec(e.idempotency_key);
    if (!m) continue;
    const [, apptKey, requestId] = m;
    if (requestId === "review") continue;
    const pairKey = `${apptKey}:${requestId}`;
    const p = pairs.get(pairKey) ?? { apptKey, requestId, queued: null, sends: [] };
    if (e.result === "CONFIRMATION_QUEUED") p.queued = e;
    else if (["CONFIRMATION_SENT", "CONFIRMATION_SEND_FAILED", "CONFIRMATION_SEND_UNKNOWN"].includes(e.result)) p.sends.push(e);
    pairs.set(pairKey, p);
  }

  for (const p of pairs.values()) {
    if (!p.queued) continue;
    p.sends.sort((a, b) => a.created_at.localeCompare(b.created_at));
    const last = p.sends[p.sends.length - 1];
    if (last?.result === "CONFIRMATION_SENT") continue;
    if (last?.result === "CONFIRMATION_SEND_UNKNOWN") { out.pending++; continue; } // nunca reenviar resultado incerto
    if (p.sends.length >= MAX_SEND_ATTEMPTS) { out.pending++; continue; }

    const attempt = p.sends.length + 1;
    const key = `${confKey(p.apptKey, p.requestId)}`;
    const payload = (p.queued.payload ?? {}) as Record<string, unknown>;
    const sessionId = payload.sessionId as string | undefined;
    const jid = payload.jid as string | undefined;
    const text = confirmationText({
      patientName: (payload.patientName as string) ?? "paciente",
      specialtyName: (payload.specialtyName as string) ?? "consulta",
      professionalName: (payload.professionalName as string) ?? "profissional",
      officialStartsAt: (payload.officialStartsAt as string) ?? "",
      protocol: p.requestId.slice(0, 8).toUpperCase(),
      exam: payload.exam === true,
      examName: (payload.examName as string | null) ?? null,
      modality: (payload.modality as string | null) ?? null,
      consultationType: (payload.consultationType as string | null) ?? null,
      convenioName: (payload.convenioName as string | null) ?? null,
      prepText: (payload.prepText as string | null) ?? null,
    });

    if (!sessionId || !jid) {
      await deps.recordEvent({
        requestId: p.requestId,
        result: "CONFIRMATION_SEND_FAILED",
        idempotencyKey: `${key}:send:${attempt}`,
        payload: { attempt, error: "missing_session_or_jid", stage: "preflight" },
      }).catch(() => {});
      out.failed++;
      continue;
    }

    try {
      const fp = `${p.apptKey}|${p.requestId}|${sessionId}|${jid}|${text}`;
      await deps.sendWhatsApp({
        sessionId,
        jid,
        text,
        idempotencyKey: `${key}:send:${attempt}`,
        fingerprint: fp,
      });
      await deps.recordEvent({
        requestId: p.requestId,
        result: "CONFIRMATION_SENT",
        idempotencyKey: `${key}:send:${attempt}:sent`,
        payload: { attempt, stage: "sent" },
      }).catch(() => {});
      out.sent++;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // Sessão WhatsApp ausente neste app (ex.: pedido pertence a outra
      // instância): transitório — não registra evento nem consome tentativa.
      if (msg === "whatsapp_session_unavailable") { out.pending++; continue; }
      const uncertain = /UNKNOWN|uncertain/i.test(msg);
      await deps.recordEvent({
        requestId: p.requestId,
        result: uncertain ? "CONFIRMATION_SEND_UNKNOWN" : "CONFIRMATION_SEND_FAILED",
        idempotencyKey: `${key}:send:${attempt}:${uncertain ? "unknown" : "failed"}`,
        payload: { attempt, error: msg, stage: uncertain ? "unknown" : "failed" },
      }).catch(() => {});
      if (uncertain) out.pending++; else out.failed++;
    }
  }
  return out;
}

// ---------- Implementação padrão (Supabase + WhatsApp reais) ----------

async function defaultSendWhatsApp(input: { sessionId: string; jid: string; text: string; idempotencyKey: string; fingerprint: string }) {
  const { waManager } = await import("../../modules/whatsapp/manager");
  const { sendManuallyOnce } = await import("../../modules/whatsapp/ai/manual-send");
  const { createResponseJournal } = await import("../../modules/whatsapp/ai/journal");
  const instance = waManager.getInstance(input.sessionId);
  const sock = instance?.socket;
  if (!sock) throw new Error("whatsapp_session_unavailable");
  return sendManuallyOnce({
    sessionId: input.sessionId,
    jid: input.jid,
    idempotencyKey: input.idempotencyKey,
    fingerprint: input.fingerprint,
    journal: createResponseJournal(),
    markChatHuman: false,
    send: () => sock.sendMessage(input.jid, { text: input.text }),
  });
}

export function defaultConfirmationDeps(): ConfirmationDeps | null {
  if (!storeConfigured()) return null;
  return {
    async listConfirmedAppointments() {
      const rows = await store<OfficialAppointment[]>(
        `clinic_appointments?${scope({
          status: "eq.CONFIRMED",
          select: "*,slot:clinic_slots(id,starts_at,professional_id,specialty_id,status),patient:clinic_patients(id,full_name,phone,phone_digits,document,source_patient_id)",
          order: "created_at.desc",
          limit: "500",
        })}`,
        { method: "GET" },
      );
      // Observação do horário (attributes.xclinic_obs) — coluna opcional;
      // sem a migration o mapa volta null e o match segue sem ela.
      const slotIds = [...new Set(rows.map(r => r.slot_id).filter((x): x is string => !!x))];
      const attrs = await agenda.listSlotAttributes(slotIds).catch(() => null);
      if (attrs) {
        for (const r of rows) {
          const obs = r.slot_id ? attrs.get(r.slot_id)?.xclinic_obs : null;
          r.slotObs = typeof obs === "string" && obs.trim() ? obs.trim() : null;
        }
      }
      return rows;
    },
    async listPendingRequests() {
      return store<PendingRequest[]>(
        `clinic_appointment_requests?${scope({
          status: "in.(PENDING,PENDING_SYNC)",
          select: "*,patient:clinic_patients(id,full_name,phone,phone_digits,document,identification_state),slot:clinic_slots(id,starts_at,professional_id,specialty_id,status)",
          order: "created_at.desc",
          limit: "500",
        })}`,
        { method: "GET" },
      );
    },
    async listCatalogNames() {
      const items = await agenda.listCatalog();
      return new Map(items.map(i => [i.id, i.name]));
    },
    async confirmRequest(requestId, patch) {
      const rows = await store<Array<{ id: string; attendance_context: Record<string, unknown> | null }>>(
        `clinic_appointment_requests?${scope({ id: `eq.${requestId}`, select: "id,attendance_context" })}&limit=1`,
        { method: "GET" },
      );
      const current = rows[0];
      if (!current) return false;
      const ctx = { ...(current.attendance_context ?? {}), waConfirmation: patch };
      const updated = await store<Array<{ id: string }>>(
        `clinic_appointment_requests?${scope({ id: `eq.${requestId}`, status: "in.(PENDING,PENDING_SYNC)", select: "id" })}`,
        { method: "PATCH", body: JSON.stringify({ status: "CONFIRMED", attendance_context: ctx }) },
      );
      return (updated?.length ?? 0) > 0;
    },
    recordEvent(input) {
      return agenda.recordAttendanceResult({
        sessionId: "clinic-sync",
        conversationId: `wa-confirm:${input.idempotencyKey}`,
        requestId: input.requestId,
        result: input.result,
        idempotencyKey: input.idempotencyKey,
        payload: input.payload,
      });
    },
    async listConfirmationEvents() {
      return store<ConfirmationEventRow[]>(
        `clinic_attendance_results?${scope({
          idempotency_key: "like.wa-conf:*",
          select: "id,request_id,result,idempotency_key,payload,created_at",
          order: "created_at.asc",
          limit: "2000",
        })}`,
        { method: "GET" },
      );
    },
    async findSessionForRequest(requestId) {
      const rows = await store<Array<{ session_id: string }>>(
        `clinic_attendance_results?${scope({
          result: "eq.REQUEST_REGISTERED",
          "payload->>requestId": `eq.${requestId}`,
          select: "session_id",
          limit: "1",
        })}`,
        { method: "GET" },
      ).catch(() => [] as Array<{ session_id: string }>);
      return rows[0]?.session_id ?? null;
    },
    sendWhatsApp: defaultSendWhatsApp,
    retrieveKnowledge: storeConfigured() ? retrieveKnowledge : undefined,
    now: () => new Date().toISOString(),
  };
}

// Ponto de entrada chamado pelo sync-service ao final de cada ciclo.
// Nunca lança exceção — falhas aqui não podem derrubar a sincronização.
export async function runConfirmationPipeline(source?: string): Promise<void> {
  if (!clinicAutoConfirmEnabled()) return;
  const deps = defaultConfirmationDeps();
  if (!deps) return;
  try {
    const rec = await reconcileOfficialConfirmations(deps, source);
    const queue = await processConfirmationQueue(deps);
    if (rec.confirmed || rec.review || queue.sent || queue.failed) {
      logger.info("ClinicConfirm", "pipeline executado", { ...rec, ...queue });
    }
  } catch (e) {
    logger.warn("ClinicConfirm", "pipeline falhou", { error: e instanceof Error ? e.message : String(e) });
  }
}

// Processa apenas a fila (envios pendentes) — usado também quando a
// sincronização falha ou está suspensa: a fila depende só de Supabase
// e WhatsApp, nunca do SQL Server.
export async function runPendingConfirmationQueue(): Promise<void> {
  if (!clinicAutoConfirmEnabled()) return;
  const deps = defaultConfirmationDeps();
  if (!deps) return;
  try {
    await processConfirmationQueue(deps);
  } catch (e) {
    logger.warn("ClinicConfirm", "fila de confirmação falhou", { error: e instanceof Error ? e.message : String(e) });
  }
}
