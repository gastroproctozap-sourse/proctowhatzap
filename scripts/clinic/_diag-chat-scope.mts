import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { createResponseJournal } = await import("../../src/modules/whatsapp/ai/journal.ts");
const journal = createResponseJournal();
const SESSION = "fh8uql";
const CHAT = process.argv[2] ?? "559196324825@s.whatsapp.net";
console.log("chat scope:", JSON.stringify(await journal.read(JSON.stringify([SESSION, CHAT]))));
