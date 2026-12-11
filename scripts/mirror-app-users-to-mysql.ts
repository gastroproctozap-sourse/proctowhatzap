import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

import { prisma } from "../src/lib/prisma";
import { mirrorAllAppUsersToMysql } from "../src/lib/users-store";

// Backfill do espelho MySQL: copia TODOS os app_users do Supabase para a
// tabela `user` do MySQL apontado por DATABASE_URL.
// Uso (ex.: MySQL do Railway via URL pública):
//   $env:DATABASE_URL="mysql://root:...@host.proxy.rlwy.net:porta/railway"
//   npx tsx scripts/mirror-app-users-to-mysql.ts
// ATENCAO: a variavel de ambiente sobrescreve o .env — confira o alvo antes.

async function main() {
    console.log(`Alvo MySQL: ${process.env.DATABASE_URL?.replace(/:[^:@]+@/, ":***@")}`);
    const result = await mirrorAllAppUsersToMysql();
    console.log(`Espelhados: ${result.mirrored} | Falhas: ${result.failed}`);
    await prisma.$disconnect();
    if (result.failed > 0) process.exit(1);
}

main().catch(async e => { console.error(e); await prisma.$disconnect(); process.exit(1); });
