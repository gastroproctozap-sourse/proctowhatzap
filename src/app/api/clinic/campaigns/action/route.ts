import { NextRequest, NextResponse } from "next/server";
import { campaignActor, isResponse } from "../_auth";
import { defaultCampaignDeps } from "@/lib/clinic/campaign-deps";
import {
  CAMPAIGN_KINDS,
  collectCampaignRecipients,
  collectEligible,
  dispatchCampaign,
  renderCampaignMessage,
  renderCustomCampaignMessage,
  resendCampaignRecipient,
  type CampaignKind,
  type CampaignRow,
} from "@/lib/clinic/campaign-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function campaignByKind(deps: NonNullable<ReturnType<typeof defaultCampaignDeps>>, kind: CampaignKind) {
  const rows = await deps.listCampaigns().catch(() => [] as CampaignRow[]);
  return rows.find(r => r.kind === kind) ?? null;
}

// POST /api/clinic/campaigns/action — ações administrativas:
//   eligible : lista pacientes elegíveis (seleção manual / prévia)
//   preview  : gera a mensagem de um agendamento específico
//   queue    : enfileira destinatários selecionados (modo manual)
//   send     : dispara envios devidos agora (confirmação administrativa)
//   collect  : coleta elegíveis no modo automático sem enviar
export async function POST(request: NextRequest) {
  const access = await campaignActor();
  if (isResponse(access)) return access;
  const deps = defaultCampaignDeps();
  if (!deps) return NextResponse.json({ error: "Supabase indisponível." }, { status: 503 });

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }
  const kind = body.kind as CampaignKind;
  if (!CAMPAIGN_KINDS.includes(kind)) {
    return NextResponse.json({ error: "kind deve ser CONSULTA ou EXAMES." }, { status: 400 });
  }
  const action = String(body.action ?? "");
  const now = new Date();

  if (action === "eligible") {
    const items = await collectEligible(deps, kind, now).catch(e => {
      throw e;
    });
    return NextResponse.json({
      kind,
      items: items
        .filter(i => i.jid && i.patientId && !i.campaignOptOut)
        .map(i => ({
          appointmentKey: i.appointmentKey,
          patientName: i.patientName,
          phoneDigits: i.phoneDigits,
          scheduledFor: i.startsAt,
          serviceLabel: i.serviceLabel,
          professionalId: i.professionalId,
          professionalName: i.professionalName,
          source: i.source,
        })),
    });
  }

  if (action === "preview") {
    const key = String(body.appointmentKey ?? "");
    const items = await collectEligible(deps, kind, now);
    const item = items.find(i => i.appointmentKey === key);
    if (!item) return NextResponse.json({ error: "Agendamento não elegível ou não encontrado." }, { status: 404 });
    const custom = typeof body.customMessage === "string" ? body.customMessage.trim() : "";
    const message = custom
      ? renderCustomCampaignMessage(custom, item)
      : await renderCampaignMessage(deps, {
          kind: item.kind,
          appointmentKind: kind,
          patientName: item.patientName,
          serviceLabel: item.serviceLabel,
          professionalName: item.professionalName,
          startsAt: item.startsAt,
        });
    return NextResponse.json({ message });
  }

  const campaign = await campaignByKind(deps, kind);
  if (!campaign) {
    return NextResponse.json({ error: "Campanha ainda não configurada. Salve as configurações primeiro." }, { status: 404 });
  }

  if (action === "queue") {
    // Seleção manual: admin escolhe agendamentos; regras de elegibilidade,
    // opt-out e dedupe continuam valendo dentro de collectCampaignRecipients.
    const keys = Array.isArray(body.appointmentKeys)
      ? body.appointmentKeys.filter((k): k is string => typeof k === "string")
      : undefined;
    const customMessage = typeof body.customMessage === "string" && body.customMessage.trim()
      ? body.customMessage.trim()
      : undefined;
    const result = await collectCampaignRecipients(deps, campaign, {
      appointmentKeys: keys,
      initialStatus: "QUEUED",
      immediate: true,
      customMessage,
    });
    await deps.recordEvent({
      campaignId: campaign.id,
      event: "CAMPAIGN_MANUAL_QUEUE",
      payload: { kind, keys: keys?.length ?? "all", customMessage: !!customMessage, ...result, actorId: access.user.id },
    }).catch(() => {});
    return NextResponse.json(result);
  }

  if (action === "collect") {
    const result = await collectCampaignRecipients(deps, campaign);
    return NextResponse.json(result);
  }

  if (action === "resend") {
    const recipientId = String(body.recipientId ?? "");
    if (!recipientId) return NextResponse.json({ error: "recipientId é obrigatório." }, { status: 400 });
    const result = await resendCampaignRecipient(deps, campaign, recipientId);
    if (!result.ok) return NextResponse.json({ error: result.error ?? "Falha ao reenfileirar." }, { status: 404 });
    await deps.recordEvent({
      campaignId: campaign.id,
      event: "CAMPAIGN_MANUAL_RESEND",
      payload: { kind, recipientId, actorId: access.user.id },
    }).catch(() => {});
    return NextResponse.json(result);
  }

  if (action === "send") {
    if (!campaign.enabled) {
      return NextResponse.json({ error: "Campanha desativada. Ative antes de disparar." }, { status: 409 });
    }
    const recipientIds = Array.isArray(body.recipientIds)
      ? body.recipientIds.filter((k): k is string => typeof k === "string")
      : undefined;
    const result = await dispatchCampaign(deps, campaign, {
      ignoreWindow: true, // confirmação administrativa explícita
      recipientIds,
    });
    await deps.recordEvent({
      campaignId: campaign.id,
      event: "CAMPAIGN_MANUAL_SEND",
      payload: { kind, recipientIds: recipientIds?.length ?? "all", ...result, actorId: access.user.id },
    }).catch(() => {});
    return NextResponse.json(result);
  }

  return NextResponse.json({ error: `Ação desconhecida: ${action}` }, { status: 400 });
}
