// Diagnóstico (read-only) + liberação controlada do human-pause do journal.
// Uso: npx tsx scripts/clinic/_p0-release-chat.mts [--apply]
// Sem --apply apenas lê o estado. Com --apply reproduz exatamente o que o
// coordinator faz quando a pausa expira (human=false, remove humanSince).
import { readFileSync } from "node:fs";
import journalModule from "../../src/modules/whatsapp/ai/journal";

const { createResponseJournal } = journalModule as typeof import("../../src/modules/whatsapp/ai/journal");
type ChatState = import("../../src/modules/whatsapp/ai/journal").ChatState;

// Carrega AUTH_SECRET do .env (mesmo segredo usado pelo journal em produção)
for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}

const SESSION = "fh8uql";
const CHAT = "559196324825@s.whatsapp.net";
const scope = JSON.stringify([SESSION, CHAT]);

const journal = createResponseJournal();
const chat = await journal.read<ChatState>(scope);
console.log("chat state:", JSON.stringify({ human: chat?.human, humanSince: chat?.humanSince, botIds: chat?.botIds?.length }));

if (process.argv.includes("--apply")) {
  await journal.locked(scope, async () => {
    const current = (await journal.read<ChatState>(scope)) ?? { human: false, botIds: [] };
    current.human = false;
    delete current.humanSince;
    await journal.write(scope, current);
  });
  const after = await journal.read<ChatState>(scope);
  console.log("após liberação:", JSON.stringify({ human: after?.human, humanSince: after?.humanSince }));
}
