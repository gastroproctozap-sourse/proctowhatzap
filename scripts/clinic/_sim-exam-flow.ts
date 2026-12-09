// Simula o fluxo de exames do menu-router contra o Supabase real
// (somente leitura — nenhuma mensagem enviada, nenhum agendamento).
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

async function main() {
  const { handleMenuOption } = await import("../../src/lib/clinic/menu-router");
  const msgs: string[] = [];
  const show = (label: string, r: { response: string; newState: { activeFlow?: string | null; step?: number; data?: Record<string, unknown> } }) => {
    console.log(`\n=== ${label} ===`);
    console.log(r.response);
    console.log("state:", JSON.stringify({ activeFlow: r.newState.activeFlow, step: r.newState.step, data: r.newState.data }));
  };

  // TESTE A — mensagem completa
  let r = await handleMenuOption(
    { id: "exams", name: "Exames", via: "text" },
    ["quero marcar exame de colonoscopia com dr acacio"],
    null,
    undefined,
    undefined,
    "quero marcar exame de colonoscopia com dr acacio",
  );
  show("A1: mensagem completa", r);
  msgs.push("quero marcar exame de colonoscopia com dr acacio", r.response);

  // TESTE D — seleção "1"
  const { handleContinuationMessage } = await import("../../src/lib/clinic/menu-router");
  const r2 = await handleContinuationMessage("1", [...msgs, "1"], r.newState);
  if (r2) show("A2: resposta '1'", r2);

  // TESTE B — mensagem incompleta
  const rb = await handleMenuOption(
    { id: "exams", name: "Exames", via: "text" },
    ["quero marcar exame com dr acacio"],
    null,
    undefined,
    undefined,
    "quero marcar exame com dr acacio",
  );
  show("B1: só médico", rb);
  const rb2 = await handleContinuationMessage("colonoscopia", ["quero marcar exame com dr acacio", rb.response, "colonoscopia"], rb.newState);
  if (rb2) show("B2: paciente informa exame", rb2);
}
main();
