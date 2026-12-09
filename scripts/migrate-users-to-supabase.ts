import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

import { prisma } from "../src/lib/prisma";
import { listAppUsers } from "../src/lib/users-store";

async function main() {
    const mysqlUsers = await prisma.user.findMany();
    const existing = new Set((await listAppUsers()).map(u => u.id));
    console.log(`MySQL: ${mysqlUsers.length} usuarios | Supabase app_users: ${existing.size} já migrados`);

    let created = 0;
    let skipped = 0;
    for (const u of mysqlUsers) {
        if (existing.has(u.id)) { skipped++; continue; }
        const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/app_users`, {
            method: "POST",
            headers: {
                apikey: process.env.SUPABASE_SECRET_KEY!,
                "Content-Type": "application/json",
                Prefer: "return=representation",
            },
            body: JSON.stringify({
                id: u.id,
                name: u.name,
                email: u.email,
                password: u.password,
                role: u.role,
                api_key: u.apiKey,
                created_at: u.createdAt.toISOString(),
                updated_at: u.updatedAt.toISOString(),
            }),
        });
        if (!res.ok) {
            console.error(`FALHA ${u.email}: ${res.status} ${await res.text()}`);
            continue;
        }
        created++;
        console.log(`OK ${u.email} (${u.role})`);
    }
    console.log(`Migrados: ${created} | Já existiam: ${skipped}`);
    await prisma.$disconnect();
}

main().catch(async e => { console.error(e); await prisma.$disconnect(); process.exit(1); });
