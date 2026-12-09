import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

import { prisma } from "../src/lib/prisma";
import { deleteAdminUser } from "../src/lib/admin-user-operations";
import { listAppUsers } from "../src/lib/users-store";

const TARGET_EMAILS = [
    "tf01a.staff-a@example.test",
    "tf01a.staff-b@example.test",
    "tf01a.owner@example.test",
    "tf01a.reader@example.test",
];

async function main() {
    const admin = (await listAppUsers()).find(u => u.role === "SUPERADMIN");
    if (!admin) throw new Error("Nenhum SUPERADMIN encontrado");
    console.log(`Ator: ${admin.email} (${admin.id})`);

    for (const email of TARGET_EMAILS) {
        const target = (await listAppUsers()).find(u => u.email === email);
        if (!target) { console.log(`SKIP ${email}: não existe`); continue; }
        const result = await deleteAdminUser(target.id, admin.id);
        console.log(result.ok
            ? `DELETADO ${email}`
            : `FALHOU ${email}: ${result.reason}`);
    }
    await prisma.$disconnect();
}

main().catch(async e => { console.error(e); await prisma.$disconnect(); process.exit(1); });
