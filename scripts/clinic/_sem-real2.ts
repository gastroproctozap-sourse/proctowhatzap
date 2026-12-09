import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
async function main() {
  const r = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ model: process.env.OPENAI_MODEL, instructions: "Responda SOMENTE com JSON: {\"ok\":true}", input: [{ role: "user", content: "diga ok" }], store: false, max_output_tokens: 50 }),
    signal: AbortSignal.timeout(20000),
  });
  console.log("status", r.status);
  const t = await r.text();
  console.log(t.slice(0, 500));
}
main().catch(e => console.log("ERR", e.message));
