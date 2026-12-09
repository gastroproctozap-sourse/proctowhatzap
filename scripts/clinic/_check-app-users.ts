import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

import { findAppUserByEmail, findAppUserById, listAppUsers } from "../../src/lib/users-store";

async function main() {
    const byEmail = await findAppUserByEmail("admin@whatzap.local");
    console.log("findByEmail:", byEmail?.id, byEmail?.role, "| password:", byEmail?.password ? "presente" : "ausente");
    const byId = await findAppUserById(byEmail!.id);
    console.log("findById:", byId?.email);
    const list = await listAppUsers();
    console.log("listAppUsers:", list.length, "| password exposto:", list.some(u => u.password !== undefined));
}
main().catch(e => { console.error(e); process.exit(1); });
