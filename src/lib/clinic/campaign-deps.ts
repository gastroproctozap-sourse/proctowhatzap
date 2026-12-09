import { store, storeConfigured, scope, clinicId } from "../supabase/store";
import { retrieveKnowledge } from "../knowledge/rag";
import { listScheduleRules, listClassifications, type ScheduleRule } from "./slot-agenda";
import { listCatalog } from "./agenda-store";
import type {
  CampaignDeps,
  CampaignRow,
  CampaignRecipientRow,
  RecipientStatus,
} from "./campaign-service";

// ============================================================
// campaign-deps.ts — implementação real das deps do
// campaign-service sobre o Supabase operacional + WhatsApp.
// ============================================================

const cid = () => clinicId();

async function sendWhatsApp(input: { sessionId: string; jid: string; text: string; idempotencyKey: string; fingerprint: string }) {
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

let catalogNamesCache: { at: number; map: Map<string, string> } | null = null;
async function catalogName(id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  if (!catalogNamesCache || Date.now() - catalogNamesCache.at > 5 * 60_000) {
    const items = await listCatalog().catch(() => []);
    catalogNamesCache = { at: Date.now(), map: new Map(items.map(i => [i.id, i.name])) };
  }
  return catalogNamesCache.map.get(id) ?? null;
}

export function defaultCampaignDeps(): CampaignDeps | null {
  if (!storeConfigured()) return null;
  return {
    async listCampaigns() {
      return store<CampaignRow[]>(
        `clinic_campaigns?${scope({ clinic_id: `eq.${cid()}`, select: "*", order: "kind.asc" })}`,
        { method: "GET" },
      ).catch(() => [] as CampaignRow[]);
    },
    async upsertCampaign(row) {
      const existing = await store<CampaignRow[]>(
        `clinic_campaigns?${scope({ clinic_id: `eq.${cid()}`, kind: `eq.${row.kind}`, select: "id" })}&limit=1`,
        { method: "GET" },
      ).catch(() => [] as CampaignRow[]);
      const body = {
        clinic_id: cid(),
        kind: row.kind,
        name: row.name,
        mode: row.mode,
        enabled: row.enabled,
        session_id: row.sessionId ?? null,
        config: row.config,
        created_by: row.actorId ?? null,
        updated_at: new Date().toISOString(),
      };
      if (existing[0]?.id) {
        const updated = await store<CampaignRow[]>(
          `clinic_campaigns?${scope({ id: `eq.${existing[0].id}`, select: "*" })}`,
          { method: "PATCH", body: JSON.stringify(body) },
        );
        return updated[0];
      }
      const created = await store<CampaignRow[]>(
        "clinic_campaigns",
        { method: "POST", body: JSON.stringify(body) },
      );
      return created[0];
    },
    async listConfirmedAppointments() {
      return store<Array<Record<string, unknown>>>(
        `clinic_appointments?${scope({
          status: "eq.CONFIRMED",
          select: "id,source_appointment_key,patient_id,slot_id,patient:clinic_patients(id,full_name,phone,phone_digits,document,campaign_opt_out),slot:clinic_slots(id,starts_at,ends_at,service,status,source,professional_id,specialty_id)",
          order: "created_at.desc",
          limit: "500",
        })}`,
        { method: "GET" },
      ).catch(() => []);
    },
    async listConfirmedRequests() {
      return store<Array<Record<string, unknown>>>(
        `clinic_appointment_requests?${scope({
          status: "eq.CONFIRMED",
          select: "id,patient_id,slot_id,attendance_context,patient:clinic_patients(id,full_name,phone,phone_digits,document,campaign_opt_out),slot:clinic_slots(id,starts_at,ends_at,service,status,source,professional_id,specialty_id)",
          order: "created_at.desc",
          limit: "500",
        })}`,
        { method: "GET" },
      ).catch(() => []);
    },
    listScheduleRules: () => listScheduleRules({ activeOnly: true }).catch(() => [] as ScheduleRule[]),
    listClassifications: (ids: string[]) => listClassifications(ids).catch(() => new Map()),
    catalogName,
    async listRecipients(campaignId: string, statuses?: RecipientStatus[]) {
      const filters = [
        scope({
          campaign_id: `eq.${campaignId}`,
          select: "*",
          order: "created_at.desc",
          limit: "1000",
        }),
      ];
      if (statuses?.length) filters.push(`status=in.(${statuses.join(",")})`);
      return store<CampaignRecipientRow[]>(`clinic_campaign_recipients?${filters.join("&")}`, { method: "GET" }).catch(() => []);
    },
    async upsertRecipients(rows) {
      // Insert em lote; conflitos de idempotency_key são ignorados
      // (Prefer: resolution=ignore-duplicates).
      return store("clinic_campaign_recipients", {
        method: "POST",
        headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
        body: JSON.stringify(rows),
      });
    },
    async updateRecipient(id: string, patch: Record<string, unknown>) {
      return store(`clinic_campaign_recipients?${scope({ id: `eq.${id}` })}`, {
        method: "PATCH",
        body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
      });
    },
    async recordEvent(input) {
      return store("clinic_campaign_events", {
        method: "POST",
        body: JSON.stringify({
          clinic_id: cid(),
          campaign_id: input.campaignId ?? null,
          recipient_id: input.recipientId ?? null,
          event: input.event,
          payload: input.payload ?? {},
        }),
      });
    },
    async listEvents(campaignId: string, limit = 100) {
      return store<Array<Record<string, unknown>>>(
        `clinic_campaign_events?${scope({
          campaign_id: `eq.${campaignId}`,
          select: "id,event,payload,created_at,campaign_id,recipient_id",
          order: "created_at.desc",
          limit: String(limit),
        })}`,
        { method: "GET" },
      ).catch(() => []);
    },
    async setPatientOptOut(patientId: string, optOut: boolean) {
      return store(`clinic_patients?${scope({ id: `eq.${patientId}` })}`, {
        method: "PATCH",
        body: JSON.stringify({
          campaign_opt_out: optOut,
          campaign_opt_out_at: optOut ? new Date().toISOString() : null,
        }),
      });
    },
    async findPatientByJid(jid: string) {
      const digits = jid.replace(/@.*/, "").replace(/\D/g, "");
      if (!digits) return null;
      const rows = await store<Array<{ id: string; campaign_opt_out?: boolean }>>(
        `clinic_patients?${scope({ phone_digits: `eq.${digits}`, select: "id,campaign_opt_out", limit: "1" })}`,
        { method: "GET" },
      ).catch(() => []);
      return rows[0] ?? null;
    },
    async latestAnsweredRecipient(jid: string) {
      const since = new Date(Date.now() - 7 * 24 * 3600_000).toISOString();
      const rows = await store<CampaignRecipientRow[]>(
        `clinic_campaign_recipients?${[
          scope({
            jid: `eq.${jid}`,
            status: "eq.SENT",
            select: "*",
            order: "sent_at.desc",
            limit: "1",
          }),
          `sent_at=gte.${since}`,
          "response=is.null",
        ].join("&")}`,
        { method: "GET" },
      ).catch(() => []);
      return rows[0] ?? null;
    },
    async slotStart(slotId) {
      if (!slotId) return null;
      const rows = await store<Array<{ starts_at: string | null }>>(
        `clinic_slots?${scope({ id: `eq.${slotId}`, select: "starts_at", limit: "1" })}`,
        { method: "GET" },
      ).catch(() => []);
      return rows[0]?.starts_at ?? null;
    },
    now: () => new Date(),
    sendWhatsApp,
    retrieveKnowledge,
  };
}
