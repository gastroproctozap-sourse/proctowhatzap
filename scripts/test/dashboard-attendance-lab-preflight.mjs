import {
  assertLabIdentityRow,
  assertNoOperationalDatabaseEnv,
  createLabPreflightError,
  disconnectAfterPreflightFailure,
  importPrismaClientSafely,
  resolveLabConfig,
} from "../whatsapp/attendance-prisma-lab-config.mjs";
import { createIsolatedPrismaClient } from "./run-attendance-prisma-lab-integration.mjs";

export async function openVerifiedLabClient(env, generateClient = createIsolatedPrismaClient) {
  const config = resolveLabConfig(env, { requireRunner: true });
  const isolated = await generateClient(env);
  let prisma;
  try {
    if (typeof isolated.clientUrl !== "string" || !isolated.clientUrl.startsWith("file:")) {
      throw Object.assign(new Error("Isolated Prisma Client is required"), {
        code: "ISOLATED_PRISMA_CLIENT_REQUIRED",
      });
    }
    const clientModule = await importPrismaClientSafely(env, () => import(isolated.clientUrl));
    assertNoOperationalDatabaseEnv(env);
    prisma = new clientModule.PrismaClient({ datasources: { db: { url: config.databaseUrl } } });
    await prisma.$connect();
    const rows = await prisma.$queryRaw`
      SELECT DATABASE() AS databaseName, CURRENT_USER() AS currentUser, @@port AS serverPort
    `;
    if (!Array.isArray(rows) || rows.length !== 1) {
      throw Object.assign(new Error("Unexpected identity row count"), { code: "IDENTITY_ROW_COUNT" });
    }
    assertLabIdentityRow(rows[0]);
    return {
      prisma,
      async close() {
        try {
          await prisma.$disconnect();
        } finally {
          await isolated.cleanup();
        }
      },
    };
  } catch (error) {
    let safeError = prisma
      ? await disconnectAfterPreflightFailure(error, () => prisma.$disconnect(), "PREFLIGHT_FAILED")
      : createLabPreflightError(error, "PREFLIGHT_FAILED");
    try {
      await isolated.cleanup();
    } catch {
      safeError = createLabPreflightError(safeError, "PREFLIGHT_FAILED", { code: "ISOLATED_CLIENT_CLEANUP_FAILED" });
    }
    throw safeError;
  }
}
