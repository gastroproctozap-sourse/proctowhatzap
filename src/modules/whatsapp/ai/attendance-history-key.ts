import type { AttendanceHistoryKey } from "./attendance-repository";

type Environment = Readonly<Record<string, string | undefined>>;

const KEY_VERSION_ENV = "WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION";
const KEY_ENV_PREFIX = "WA_AKG_ATTENDANCE_HISTORY_KEY_V";
const MAX_KEY_VERSION = 2_147_483_647;
const MIN_KEY_BYTES = 32;

export function getAttendanceHistoryKey(
  environment: Environment = process.env,
  requestedKeyVersion?: number,
): AttendanceHistoryKey {
  const versionText = environment[KEY_VERSION_ENV];
  if (requestedKeyVersion === undefined) {
    if (!versionText) throw new Error("ATTENDANCE_HISTORY_KEY_UNAVAILABLE");
    if (!/^[1-9]\d*$/.test(versionText)) {
      throw new Error("ATTENDANCE_HISTORY_KEY_INVALID");
    }
  } else if (
    !Number.isSafeInteger(requestedKeyVersion) ||
    requestedKeyVersion < 1
  ) {
    throw new Error("ATTENDANCE_HISTORY_KEY_INVALID");
  }

  const keyVersion = requestedKeyVersion ?? Number(versionText);
  if (!Number.isSafeInteger(keyVersion) || keyVersion > MAX_KEY_VERSION) {
    throw new Error("ATTENDANCE_HISTORY_KEY_INVALID");
  }

  const encodedKey = environment[`${KEY_ENV_PREFIX}${keyVersion}`];
  if (!encodedKey) throw new Error("ATTENDANCE_HISTORY_KEY_UNAVAILABLE");

  const key = Buffer.from(encodedKey, "base64");
  if (
    key.byteLength < MIN_KEY_BYTES ||
    key.toString("base64") !== encodedKey
  ) {
    throw new Error("ATTENDANCE_HISTORY_KEY_INVALID");
  }

  return { key: new Uint8Array(key), keyVersion };
}
