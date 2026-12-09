import { test } from "node:test";
import assert from "node:assert/strict";
import { getAttendanceHistoryKey } from "../../src/modules/whatsapp/ai/attendance-history-key";

const keyV1 = Buffer.alloc(32, 0x31).toString("base64");
const keyV2 = Buffer.alloc(32, 0x52).toString("base64");

test("attendance history key provider loads the configured current key version", () => {
  const result = getAttendanceHistoryKey({
    WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION: "2",
    WA_AKG_ATTENDANCE_HISTORY_KEY_V1: keyV1,
    WA_AKG_ATTENDANCE_HISTORY_KEY_V2: keyV2,
  });
  assert.equal(result.keyVersion, 2);
  assert.deepEqual(result.key, new Uint8Array(Buffer.from(keyV2, "base64")));
});

test("attendance history key provider can reopen only the requested stored version", () => {
  const environment = {
    WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION: "2",
    WA_AKG_ATTENDANCE_HISTORY_KEY_V1: keyV1,
    WA_AKG_ATTENDANCE_HISTORY_KEY_V2: keyV2,
  };
  const historical = getAttendanceHistoryKey(environment, 1);
  assert.equal(historical.keyVersion, 1);
  assert.deepEqual(historical.key, new Uint8Array(Buffer.from(keyV1, "base64")));
  assert.throws(
    () => getAttendanceHistoryKey({ ...environment, WA_AKG_ATTENDANCE_HISTORY_KEY_V1: undefined }, 1),
    { message: "ATTENDANCE_HISTORY_KEY_UNAVAILABLE" },
  );
  assert.throws(
    () => getAttendanceHistoryKey(environment, 0),
    { message: "ATTENDANCE_HISTORY_KEY_INVALID" },
  );
});

test("attendance history key provider never falls back to unrelated application secrets", () => {
  assert.throws(
    () => getAttendanceHistoryKey({ AUTH_SECRET: keyV1 }),
    { message: "ATTENDANCE_HISTORY_KEY_UNAVAILABLE" },
  );
});

test("attendance history key provider rejects malformed versions and noncanonical or short keys", () => {
  assert.throws(
    () => getAttendanceHistoryKey({
      WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION: "01",
      WA_AKG_ATTENDANCE_HISTORY_KEY_V1: keyV1,
    }),
    { message: "ATTENDANCE_HISTORY_KEY_INVALID" },
  );
  assert.throws(
    () => getAttendanceHistoryKey({
      WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION: "1",
      WA_AKG_ATTENDANCE_HISTORY_KEY_V1: "not-base64",
    }),
    { message: "ATTENDANCE_HISTORY_KEY_INVALID" },
  );
  assert.throws(
    () => getAttendanceHistoryKey({
      WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION: "1",
      WA_AKG_ATTENDANCE_HISTORY_KEY_V1: Buffer.alloc(16, 0x31).toString("base64"),
    }),
    { message: "ATTENDANCE_HISTORY_KEY_INVALID" },
  );
});
