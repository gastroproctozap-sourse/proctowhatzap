import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
const mode = process.argv[2];
if (mode) {
  process.env.NODE_ENV = mode;
}

loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production");

if (typeof globalThis.AsyncLocalStorage !== "function") {
  globalThis.AsyncLocalStorage = AsyncLocalStorage;
}

await import("../src/server/index.ts");
