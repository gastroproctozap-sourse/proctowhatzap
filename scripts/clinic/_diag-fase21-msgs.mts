// FASE 2.1 — busca das mensagens dos 3 testes (somente leitura)
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient();

const kws = ["manometria", "acacio", "acácio", "900", "unimed", "particular", "preço", "preco", "valor"];
for (const kw of kws) {
  const msgs = await prisma.message.findMany({
    where: { content: { contains: kw } },
    orderBy: { timestamp: "desc" },
    take: 40,
    select: { sessionId: true, remoteJid: true, fromMe: true, content: true, timestamp: true },
  });
  console.log(`\n########## "${kw}" — ${msgs.length} msgs ##########`);
  for (const m of msgs.reverse()) {
    console.log(m.timestamp.toISOString(), "|", m.remoteJid, "|", m.fromMe ? "BOT" : "USER", "|", (m.content || "").slice(0, 200).replace(/\n/g, " ⏎ "));
  }
}
await prisma.$disconnect();
