import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd());

import { defaultCampaignDeps } from "../../src/lib/clinic/campaign-deps";
import { resendCampaignRecipient, type CampaignRow } from "../../src/lib/clinic/campaign-service";

async function main() {
  const deps = defaultCampaignDeps();
  if (!deps) throw new Error("deps indisponíveis");
  const campaigns = await deps.listCampaigns();
  const camp = campaigns.find((c: CampaignRow) => c.kind === "CONSULTA");
  if (!camp) throw new Error("campanha não encontrada");
  const res = await resendCampaignRecipient(deps, camp, "c38036e5-5715-4744-8123-117f7e31ab20");
  console.log(JSON.stringify(res));
  const rows = await deps.listRecipients(camp.id);
  console.log(JSON.stringify(rows.map(r => ({ id: r.id, status: r.status, key: r.idempotency_key, msg: (r.message_text ?? "").slice(0, 140) })), null, 1));
}
main().catch(e => { console.error(e); process.exit(1); });
