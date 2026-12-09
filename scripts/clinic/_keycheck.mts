import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), true);
const present = {
  version: Boolean(process.env.WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION),
  keyV1: Boolean(process.env.WA_AKG_ATTENDANCE_HISTORY_KEY_V1),
};
console.log("ENV_PRESENCE", JSON.stringify(present));
const { getAttendanceHistoryKey } = await import("../../src/modules/whatsapp/ai/attendance-history-key");
try {
  const k = getAttendanceHistoryKey();
  console.log("KEY_PROVIDER_OK version=" + k.keyVersion + " bytes=" + k.key.length);
} catch (e) {
  console.log("KEY_PROVIDER_FAIL " + (e as Error).message);
}
