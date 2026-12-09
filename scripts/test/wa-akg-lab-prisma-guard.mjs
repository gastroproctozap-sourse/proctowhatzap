import { assertLabIdentityRow, resolveLabConfig } from "../whatsapp/attendance-prisma-lab-config.mjs";

function blocked(code) {
  throw Object.assign(new Error(`LAB_PRISMA_BLOCKED:${code}`), { code });
}

function checkedConfig(env) {
  if (env.WA_AKG_TEST_MODE !== "true" || env.WA_AKG_BROWSER_TEST_MODE === "true") {
    blocked("SAFE_SERVER_MODE_REQUIRED");
  }
  const { WA_AKG_TEST_MODE, ...labEnv } = env;
  void WA_AKG_TEST_MODE;
  return resolveLabConfig(labEnv, { requireRunner: true });
}

async function assertIdentity(tx) {
  const rows = await tx.$queryRaw`
    SELECT DATABASE() AS databaseName, CURRENT_USER() AS currentUser, @@port AS serverPort
  `;
  if (!Array.isArray(rows) || rows.length !== 1) blocked("IDENTITY_ROW_COUNT");
  assertLabIdentityRow(rows[0]);
}

// Each operation and interactive transaction receives its own identity check
// on the transaction connection. This wrapper is not a network sandbox.
export function createVerifiedLabPrisma(PrismaClient, env) {
  const config = checkedConfig(env);
  if (typeof PrismaClient !== "function") blocked("INVALID_CLIENT_CONSTRUCTOR");
  const client = new PrismaClient({ datasources: { db: { url: config.databaseUrl } } });

  function run(work, options) {
    if (checkedConfig(env).databaseUrl !== config.databaseUrl) blocked("CONFIG_CHANGED");
    return client.$transaction(async tx => {
      await assertIdentity(tx);
      return work(tx);
    }, options);
  }

  const rawMethods = new Set(["$queryRaw", "$queryRawUnsafe", "$executeRaw", "$executeRawUnsafe"]);
  return new Proxy(client, {
    get(target, property) {
      if (property === "$transaction") {
        return (work, options) => {
          if (typeof work !== "function") blocked("INTERACTIVE_TRANSACTION_REQUIRED");
          return run(work, options);
        };
      }
      if (property === "$disconnect") return target.$disconnect.bind(target);
      if (rawMethods.has(property)) {
        return (...args) => run(tx => Reflect.apply(tx[property], tx, args));
      }
      if (typeof property !== "string" || property.startsWith("$")) {
        blocked("UNSUPPORTED_CLIENT_OPERATION");
      }
      const delegate = target[property];
      if (!delegate || typeof delegate !== "object") blocked("UNKNOWN_MODEL");
      return new Proxy(delegate, {
        get(model, operation) {
          if (typeof operation !== "string" || typeof model[operation] !== "function") {
            blocked("UNSUPPORTED_MODEL_OPERATION");
          }
          return (...args) => run(tx => Reflect.apply(tx[property][operation], tx[property], args));
        },
      });
    },
  });
}
