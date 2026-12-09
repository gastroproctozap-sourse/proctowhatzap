import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";
import { assessPreparation, controlledScenarios, parsePreparationArguments } from "./controlled-test-readiness";
import { getLlmStatus } from "../../src/lib/llm/service";

loadEnvConfig(process.cwd());
const prisma = new PrismaClient();
async function main() {
  const args = parsePreparationArguments(process.argv.slice(2));
  // Read-only preparation: no create/update, socket initialization or send capability.
  const session = await prisma.session.findUnique({ where: { sessionId: args.sessionId }, select: { status: true, config: true, botConfig: { select: { enabled: true } } } });
  const config = session?.config;
  const ai = config && typeof config === "object" && !Array.isArray(config) && config.aiWhatsapp && typeof config.aiWhatsapp === "object" && !Array.isArray(config.aiWhatsapp) ? config.aiWhatsapp : {};
  const report = assessPreparation({
    ...args, sessionFound: Boolean(session), status: session?.status || "NOT_CREATED",
    aiEnabled: ai.enabled === true, automationEnabled: session?.botConfig?.enabled !== false,
    testOnly: ai.testOnly === true, allowedJids: Array.isArray(ai.allowedJids) ? ai.allowedJids.filter((value): value is string => typeof value === "string") : [],
    globalAiEnabled: process.env.WHATSAPP_AI_ENABLED === "true", production: process.env.NODE_ENV === "production",
    llmConfigured: getLlmStatus().configured,
    historyConfigured: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY && process.env.CLINIC_TENANT_ID),
  });
  console.log(JSON.stringify({ ...report, scenarios: controlledScenarios }, null, 2));
  if (!report.prepared) process.exitCode = 1;
}
main().catch(() => { console.error("Não foi possível verificar a preparação. Nenhuma ativação foi executada."); process.exitCode = 1; }).finally(() => prisma.$disconnect());
