import { attendanceIntroIdempotencyKey, attendanceIntroRetryIdempotencyKey } from "../../src/modules/whatsapp/ai/attendance-intro";
console.log("V7_BASE", attendanceIntroIdempotencyKey("fh8uql", "559196324825@s.whatsapp.net", 7));
console.log("V7_RETRY", attendanceIntroRetryIdempotencyKey("fh8uql", "559196324825@s.whatsapp.net", 7));
