export const LAB_DATABASE_IDENTITY = Object.freeze({
  database: "wa_akg_homolog",
  host: "127.0.0.1",
  port: 3306,
  user: "wa_akg_lab",
});

const OPERATIONAL_DATABASE_ENV = [
  "DATABASE_URL",
  "DIRECT_URL",
  "SHADOW_DATABASE_URL",
  "PRISMA_DATABASE_URL",
  "MYSQL_URL",
  "MYSQL_PWD",
];

export class LabIntegrationGuardError extends Error {
  constructor(code) {
    super(`LAB_INTEGRATION_BLOCKED:${code}`);
    this.name = "LabIntegrationGuardError";
    this.code = code;
  }
}

function blocked(code) {
  throw new LabIntegrationGuardError(code);
}

export function assertNoOperationalDatabaseEnv(env) {
  if (
    OPERATIONAL_DATABASE_ENV.some(
      (key) => env[key] !== undefined,
    )
  ) {
    blocked("OPERATIONAL_DATABASE_ENV_PRESENT");
  }
}

export function resolveLabConfig(env, { requireRunner = false } = {}) {
  if (env.WA_AKG_TEST_MODE === "true") blocked("SAFE_TEST_MODE");
  if (
    requireRunner &&
    env.WA_AKG_LAB_RUNNER !== "true"
  ) {
    blocked("DEDICATED_RUNNER_REQUIRED");
  }
  if (env.WA_AKG_ALLOW_LAB_INTEGRATION_TESTS !== "true") {
    blocked("EXPLICIT_LAB_OPT_IN_REQUIRED");
  }
  if (env.WA_AKG_LAB_CONFIRM_TARGET !== LAB_DATABASE_IDENTITY.database) {
    blocked("TARGET_CONFIRMATION_REQUIRED");
  }
  assertNoOperationalDatabaseEnv(env);

  const rawUrl = env.WA_AKG_LAB_DATABASE_URL;
  if (typeof rawUrl !== "string" || rawUrl.length === 0) {
    blocked("DEDICATED_LAB_URL_REQUIRED");
  }

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    blocked("INVALID_LAB_URL");
  }
  if (
    url.protocol !== "mysql:" ||
    url.username !== LAB_DATABASE_IDENTITY.user ||
    url.password.length === 0 ||
    url.hostname !== LAB_DATABASE_IDENTITY.host ||
    url.port !== String(LAB_DATABASE_IDENTITY.port) ||
    url.pathname !== `/${LAB_DATABASE_IDENTITY.database}` ||
    url.search.length > 0 ||
    url.hash.length > 0
  ) {
    blocked("LAB_URL_IDENTITY_MISMATCH");
  }

  return Object.freeze({
    databaseUrl: rawUrl,
    ...LAB_DATABASE_IDENTITY,
  });
}

export async function importPrismaClientSafely(env, importer) {
  assertNoOperationalDatabaseEnv(env);
  const prismaModule = await importer();
  assertNoOperationalDatabaseEnv(env);
  return prismaModule;
}

function getSafeErrorCode(error, fallbackCode) {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[A-Z0-9_]{1,48}$/.test(error.code)
  ) {
    return error.code;
  }
  return fallbackCode;
}

export function createLabPreflightError(error, fallbackCode, disconnectError) {
  const code = getSafeErrorCode(error, fallbackCode);
  const disconnectCode = disconnectError
    ? getSafeErrorCode(disconnectError, "DISCONNECT_FAILED")
    : undefined;
  const suffix = disconnectCode ? `;DISCONNECT=${disconnectCode}` : "";
  const safeError = new Error(
    `LAB_INTEGRATION_PRECHECK_FAILED:${code}${suffix}`,
  );
  safeError.name = "LabIntegrationPreflightError";
  safeError.code = code;
  if (disconnectCode) safeError.disconnectCode = disconnectCode;
  return safeError;
}

export async function disconnectAfterPreflightFailure(
  error,
  disconnect,
  fallbackCode,
) {
  let disconnectError;
  try {
    await disconnect();
  } catch (caught) {
    disconnectError = caught;
  }
  return createLabPreflightError(error, fallbackCode, disconnectError);
}

export function serializeLabIdentityRow(row) {
  const safeString = (value) => (typeof value === "string" ? value : null);
  const port = row?.serverPort;
  const safePort =
    typeof port === "bigint"
      ? port.toString()
      : typeof port === "number" && Number.isFinite(port)
        ? String(port)
        : typeof port === "string"
          ? port
          : null;

  return JSON.stringify({
    databaseName: safeString(row?.databaseName),
    currentUser: safeString(row?.currentUser),
    serverPort: safePort,
  });
}

export function assertLabIdentityRow(row) {
  const serverPort = row?.serverPort;
  const portMatches =
    serverPort === LAB_DATABASE_IDENTITY.port ||
    serverPort === BigInt(LAB_DATABASE_IDENTITY.port) ||
    serverPort === String(LAB_DATABASE_IDENTITY.port);
  if (
    !row ||
    row.databaseName !== LAB_DATABASE_IDENTITY.database ||
    row.currentUser !==
      `${LAB_DATABASE_IDENTITY.user}@${LAB_DATABASE_IDENTITY.host}` ||
    !portMatches
  ) {
    blocked("CONNECTED_DATABASE_IDENTITY_MISMATCH");
  }
}
