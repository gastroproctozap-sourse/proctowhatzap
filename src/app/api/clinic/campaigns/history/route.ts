import { NextRequest, NextResponse } from "next/server";
import { campaignActor, isResponse } from "../_auth";
import { defaultCampaignDeps } from "@/lib/clinic/campaign-deps";
import {
  CAMPAIGN_KINDS,
  normalizeCampaignConfig,
  type CampaignKind,
  type CampaignRow,
} from "@/lib/clinic/campaign-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/clinic/campaigns/history?kind=CONSULTA|EXAMES — histórico de
// execuções, envios e respostas da campanha (eventos + destinatários).
export async function GET(request: NextRequest) {
  const access = await campaignActor();
  if (isResponse(access)) return access;
  const deps = defaultCampaignDeps();
  if (!deps) return NextResponse.json({ error: "Supabase indisponível." }, { status: 503 });

  const kind = request.nextUrl.searchParams.get("kind") as CampaignKind | null;
  if (!kind || !CAMPAIGN_KINDS.includes(kind)) {
    return NextResponse.json({ error: "kind deve ser CONSULTA ou EXAMES." }, { status: 400 });
  }

  const rows = await deps.listCampaigns().catch(() => [] as CampaignRow[]);
  const campaign = rows.find(r => r.kind === kind) ?? null;
  if (!campaign) return NextResponse.json({ campaign: null, recipients: [], events: [] });

  const [recipients, events] = await Promise.all([
    deps.listRecipients(campaign.id, undefined).catch(() => []),
    deps.listEvents(campaign.id, 200).catch(() => []),
  ]);

  return NextResponse.json({
    campaign: {
      id: campaign.id,
      kind: campaign.kind,
      name: campaign.name,
      mode: campaign.mode,
      enabled: campaign.enabled,
      config: normalizeCampaignConfig(campaign.config),
    },
    recipients: recipients.map(r => ({
      id: r.id,
      patientName: r.patient_name,
      jid: r.jid,
      appointmentKey: r.appointment_key,
      scheduledFor: r.scheduled_for,
      serviceLabel: r.service_label,
      professionalName: r.professional_name,
      messageText: r.message_text,
      status: r.status,
      response: r.response,
      attempts: r.attempts,
      sentAt: r.sent_at,
      respondedAt: r.responded_at,
      lastError: r.last_error,
      createdAt: r.created_at,
    })),
    events,
  });
}
