import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

import { prisma } from "../src/lib/prisma";

const TARGETS = [
    "demo-ai-tf02-whatsapp-fresh-2",
    "demo-ai-tf02-whatsapp-fresh",
    "demo-ai-tf02-whatsapp",
];

async function main() {
    for (const sessionId of TARGETS) {
        const session = await prisma.session.findUnique({
            where: { sessionId },
            select: { id: true, name: true, status: true },
        });
        if (!session) { console.log(`SKIP ${sessionId}: não existe`); continue; }
        await prisma.session.delete({ where: { sessionId } });
        console.log(`DELETADA ${sessionId} (${session.name}, ${session.status})`);
    }
    const remaining = await prisma.session.findMany({ select: { sessionId: true, name: true, status: true } });
    console.log("Restantes:", JSON.stringify(remaining));
    await prisma.$disconnect();
}

main().catch(async e => { console.error(e); await prisma.$disconnect(); process.exit(1); });
