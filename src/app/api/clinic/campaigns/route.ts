import { NextRequest, NextResponse } from "next/server";
import { campaignActor, isResponse } from "./_auth";
import { defaultCampaignDeps } from "@/lib/clinic/campaign-deps";
import {
  CAMPAIGN_KINDS,
  CAMPAIGN_NAMES,
  collectEligible,
  normalizeCampaignConfig,
  type CampaignConfig,
  type CampaignKind,
  type CampaignMode,
  type CampaignRow,
  type RecipientStatus,
} from "@/lib/clinic/campaign-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/clinic/campaigns — campanhas configuradas + métricas.
// Campanhas ainda não persistidas retornam defaults (inativas).
export async function GET() {
  const access = await campaignActor();
  if (isResponse(access)) return access;
  const deps = defaultCampaignDeps();
  if (!deps) return NextResponse.json({ error: "Supabase indisponível." }, { status: 503 });

  const rows = await deps.listCampaigns().catch(() => [] as CampaignRow[]);
  const byKind = new Map(rows.map(r => [r.kind, r]));
  const now = new Date();

  const campaigns = await Promise.all(CAMPAIGN_KINDS.map(async kind => {
    const row = byKind.get(kind);
    const recipients = row ? await deps.listRecipients(row.id).catch(() => []) : [];
    const count = (s: RecipientStatus) => recipients.filter(r => r.status === s).length;
    // Elegíveis agora (sem enfileirar) — consulta agregada de agenda.
    let eligible = 0;
    try {
      eligible = (await collectEligible(deps, kind, now)).filter(i => i.jid && !i.campaignOptOut).length;
    } catch { /* métricas parciais não bloqueiam a tela */ }
    return {
      id: row?.id ?? null,
      kind,
      name: row?.name ?? CAMPAIGN_NAMES[kind],
      mode: row?.mode ?? "MANUAL",
      enabled: row?.enabled ?? false,
      sessionId: row?.session_id ?? null,
      config: normalizeCampaignConfig(row?.config ?? {}),
      metrics: {
        eligible,
        pending: count("PENDING") + count("QUEUED"),
        sent: count("SENT") + count("RESPONDED"),
        failed: count("FAILED"),
        skipped: count("SKIPPED"),
        responded: recipients.filter(r => r.response === "CONFIRMED").length,
        cannotAttend: recipients.filter(r => r.response === "CANNOT_ATTEND").length,
      },
      updatedAt: row?.updated_at ?? null,
    };
  }));

  return NextResponse.json({ campaigns });
}

// PUT /api/clinic/campaigns — cria/atualiza configuração de uma campanha.
// Body: { kind, mode?, enabled?, sessionId?, config? }
export async function PUT(request: NextRequest) {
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

  const existing = (await deps.listCampaigns().catch(() => [] as CampaignRow[])).find(r => r.kind === kind);
  const mode: CampaignMode = body.mode === "AUTO" || body.mode === "MANUAL" ? body.mode : (existing?.mode ?? "MANUAL");
  const enabled = typeof body.enabled === "boolean" ? body.enabled : (existing?.enabled ?? false);
  const sessionId = typeof body.sessionId === "string" ? body.sessionId : (existing?.session_id ?? null);
  const config: CampaignConfig = body.config !== undefined
    ? normalizeCampaignConfig({ ...normalizeCampaignConfig(existing?.config ?? {}), ...(body.config as Record<string, unknown>) })
    : normalizeCampaignConfig(existing?.config ?? {});

  // Campanha ativa exige sessão WhatsApp válida — sem ela nada seria enviado.
  if (enabled && !sessionId) {
    return NextResponse.json({ error: "Selecione a sessão WhatsApp antes de ativar a campanha." }, { status: 400 });
  }

  const saved = await deps.upsertCampaign({
    kind,
    name: CAMPAIGN_NAMES[kind],
    mode,
    enabled,
    sessionId,
    config,
    actorId: access.user.id,
  });
  await deps.recordEvent({
    campaignId: saved.id,
    event: "CAMPAIGN_CONFIG",
    payload: { kind, mode, enabled, config, actorId: access.user.id },
  }).catch(() => {});

  return NextResponse.json({ campaign: saved });
}
