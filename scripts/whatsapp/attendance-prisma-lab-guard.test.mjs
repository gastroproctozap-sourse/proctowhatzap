import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { safeTests } from "../test/safe-test-manifest.mjs";
import {
  assertLabIdentityRow,
  disconnectAfterPreflightFailure,
  importPrismaClientSafely,
  LabIntegrationGuardError,
  resolveLabConfig,
  serializeLabIdentityRow,
} from "./attendance-prisma-lab-config.mjs";
import {
  createIsolatedPrismaClient,
  createChildEnvironment,
  validateRunnerInvocation,
} from "../test/run-attendance-prisma-lab-integration.mjs";

const labUrl =
  "mysql://wa_akg_lab:synthetic-offline-password@127.0.0.1:3306/wa_akg_homolog";

function validEnvironment(overrides = {}) {
  return {
    WA_AKG_ALLOW_LAB_INTEGRATION_TESTS: "true",
    WA_AKG_LAB_CONFIRM_TARGET: "wa_akg_homolog",
    WA_AKG_LAB_DATABASE_URL: labUrl,
    ...overrides,
  };
}

test("accepts only the explicitly confirmed lab identity", () => {
  const config = resolveLabConfig(validEnvironment());
  assert.equal(config.database, "wa_akg_homolog");
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 3306);
  assert.equal(config.user, "wa_akg_lab");
});

test("fails closed for missing opt-ins and the safe test mode", () => {
  for (const env of [
    {},
    validEnvironment({ WA_AKG_ALLOW_LAB_INTEGRATION_TESTS: "false" }),
    validEnvironment({ WA_AKG_LAB_CONFIRM_TARGET: "whatzap" }),
    validEnvironment({ WA_AKG_TEST_MODE: "true" }),
  ]) {
    assert.throws(() => resolveLabConfig(env), LabIntegrationGuardError);
  }
});

test("rejects wrong hosts, ports, users, databases, and URL options", () => {
  const urls = [
    "mysql://wa_akg_lab:pass@localhost:3306/wa_akg_homolog",
    "mysql://wa_akg_lab:pass@127.0.0.1:3307/wa_akg_homolog",
    "mysql://root:pass@127.0.0.1:3306/wa_akg_homolog",
    "mysql://wa_akg_lab:pass@127.0.0.1:3306/whatzap",
    "mysql://wa_akg_lab:pass@127.0.0.1:3306/wa_akg_homolog?sslaccept=accept_invalid_certs",
    "mysql://wa_akg_lab@127.0.0.1:3306/wa_akg_homolog",
  ];
  for (const url of urls) {
    assert.throws(
      () =>
        resolveLabConfig(
          validEnvironment({ WA_AKG_LAB_DATABASE_URL: url }),
        ),
      LabIntegrationGuardError,
    );
  }
});

test("rejects operational database environment variables", () => {
  for (const key of [
    "DATABASE_URL",
    "DIRECT_URL",
    "SHADOW_DATABASE_URL",
    "PRISMA_DATABASE_URL",
    "MYSQL_URL",
    "MYSQL_PWD",
  ]) {
    for (const value of ["not-used", ""]) {
      assert.throws(
        () => resolveLabConfig(validEnvironment({ [key]: value })),
        (error) =>
          error instanceof LabIntegrationGuardError &&
          error.code === "OPERATIONAL_DATABASE_ENV_PRESENT",
      );
    }
  }
});

test("rejects operational variables before invoking the Prisma importer", async () => {
  let importCalled = false;
  const env = validEnvironment({ DATABASE_URL: "synthetic-operational-value" });
  await assert.rejects(
    importPrismaClientSafely(env, async () => {
      importCalled = true;
      return {};
    }),
    (error) =>
      error instanceof LabIntegrationGuardError &&
      error.code === "OPERATIONAL_DATABASE_ENV_PRESENT",
  );
  assert.equal(importCalled, false);
});

test("rechecks and rejects operational variables introduced by the importer", async () => {
  for (const key of [
    "DATABASE_URL",
    "DIRECT_URL",
    "SHADOW_DATABASE_URL",
    "PRISMA_DATABASE_URL",
    "MYSQL_URL",
    "MYSQL_PWD",
  ]) {
    const env = validEnvironment();
    let constructed = false;
    await assert.rejects(
      (async () => {
        const prismaModule = await importPrismaClientSafely(env, async () => {
          env[key] = "synthetic-operational-value";
          return {
            PrismaClient: class {
              constructor() {
                constructed = true;
              }
            },
          };
        });
        return new prismaModule.PrismaClient();
      })(),
      (error) =>
        error instanceof LabIntegrationGuardError &&
        error.code === "OPERATIONAL_DATABASE_ENV_PRESENT",
    );
    assert.equal(env[key], "synthetic-operational-value");
    assert.equal(constructed, false);
  }
});

test("safe import does not construct or connect a Prisma client", async () => {
  let constructed = false;
  let connected = false;
  class SyntheticPrismaClient {
    constructor() {
      constructed = true;
    }

    async $connect() {
      connected = true;
    }
  }
  const prismaModule = await importPrismaClientSafely(
    validEnvironment(),
    async () => ({ PrismaClient: SyntheticPrismaClient }),
  );
  assert.equal(typeof prismaModule.PrismaClient, "function");
  assert.equal(constructed, false);
  assert.equal(connected, false);
});

test("isolated Prisma generation removes env paths and imports without connecting", async () => {
  const isolatedClient = await createIsolatedPrismaClient(validEnvironment());
  try {
    const configUrl = new URL(
      "./attendance-prisma-lab-config.mjs",
      import.meta.url,
    ).href;
    const script = `
      import assert from "node:assert/strict";
      import net from "node:net";
      import tls from "node:tls";
      net.Socket.prototype.connect = function () {
        throw new Error("NETWORK_BLOCKED");
      };
      tls.connect = function () {
        throw new Error("NETWORK_BLOCKED");
      };
      const { importPrismaClientSafely } = await import(${JSON.stringify(configUrl)});
      const module = await importPrismaClientSafely(
        process.env,
        () => import(process.env.WA_AKG_LAB_PRISMA_CLIENT_URL),
      );
      assert.equal(typeof module.PrismaClient, "function");
      for (const key of [
        "DATABASE_URL",
        "DIRECT_URL",
        "SHADOW_DATABASE_URL",
        "PRISMA_DATABASE_URL",
        "MYSQL_URL",
        "MYSQL_PWD",
      ]) {
        assert.equal(process.env[key], undefined);
      }
    `;
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        cwd: fileURLToPath(new URL(".", isolatedClient.clientUrl)),
        encoding: "utf8",
        env: {
          ...Object.fromEntries(
            [
              "PATH",
              "SystemRoot",
              "WINDIR",
              "TEMP",
              "TMP",
              "ComSpec",
              "PATHEXT",
            ]
              .filter((key) => process.env[key])
              .map((key) => [key, process.env[key]]),
          ),
          WA_AKG_LAB_PRISMA_CLIENT_URL: isolatedClient.clientUrl,
        },
      },
    );
    assert.equal(result.status, 0, "isolated client import probe failed");
    assert.doesNotMatch(result.stdout + result.stderr, /NETWORK_BLOCKED/);
  } finally {
    await isolatedClient.cleanup();
  }
});

test("accepts only canonical port representations for the exact lab identity", () => {
  for (const serverPort of [3306, 3306n, "3306"]) {
    assert.doesNotThrow(() =>
      assertLabIdentityRow({
        databaseName: "wa_akg_homolog",
        currentUser: "wa_akg_lab@127.0.0.1",
        serverPort,
      }),
    );
  }
});

test("fails closed when the database reports the wrong identity", () => {
  assertLabIdentityRow({
    databaseName: "wa_akg_homolog",
    currentUser: "wa_akg_lab@127.0.0.1",
    serverPort: 3306,
  });
  for (const row of [
    {
      databaseName: "wa_akg_homolog",
      currentUser: "wa_akg_lab@localhost",
      serverPort: 3306,
    },
    {
      databaseName: "wa_akg_homolog",
      currentUser: "wa_akg_lab@%",
      serverPort: 3306,
    },
    {
      databaseName: "wa_akg_homolog",
      currentUser: "root@127.0.0.1",
      serverPort: 3306,
    },
    {
      databaseName: "wa_akg_homolog",
      currentUser: "",
      serverPort: 3306,
    },
    {
      databaseName: "wa_akg_homolog",
      currentUser: null,
      serverPort: 3306,
    },
    {
      databaseName: "whatzap",
      currentUser: "wa_akg_lab@127.0.0.1",
      serverPort: 3306,
    },
    {
      databaseName: "wa_akg_homolog",
      currentUser: "wa_akg_lab@127.0.0.1",
      serverPort: 3307,
    },
    {
      databaseName: "wa_akg_homolog",
      currentUser: "wa_akg_lab@127.0.0.1",
      serverPort: 3307n,
    },
    null,
    ...[null, "", " 3306", "3306 ", "03306", "3306.0", "not-a-port", 3306.1].map(
      (serverPort) => ({
        databaseName: "wa_akg_homolog",
        currentUser: "wa_akg_lab@127.0.0.1",
        serverPort,
      }),
    ),
  ]) {
    assert.throws(
      () => assertLabIdentityRow(row),
      (error) =>
        error instanceof LabIntegrationGuardError &&
        error.code === "CONNECTED_DATABASE_IDENTITY_MISMATCH",
    );
  }
});

test("serializes identity rows after converting BigInt ports to strings", () => {
  const serialized = serializeLabIdentityRow({
    databaseName: "wa_akg_homolog",
    currentUser: "wa_akg_lab@127.0.0.1",
    serverPort: 3306n,
  });
  assert.deepEqual(JSON.parse(serialized), {
    databaseName: "wa_akg_homolog",
    currentUser: "wa_akg_lab@127.0.0.1",
    serverPort: "3306",
  });
});

test("preserves the primary failure when disconnect also fails", async () => {
  const primaryError = Object.assign(new Error("synthetic secret"), {
    code: "P1000",
  });
  const failure = await disconnectAfterPreflightFailure(
    primaryError,
    async () => {
      throw new Error("synthetic disconnect secret");
    },
    "CONNECTION_OR_AUTH_FAILED",
  );
  assert.equal(failure.code, "P1000");
  assert.equal(failure.disconnectCode, "DISCONNECT_FAILED");
  assert.match(failure.message, /P1000;DISCONNECT=DISCONNECT_FAILED/);
  assert.doesNotMatch(failure.message, /synthetic secret|mysql:\/\//);
});

test("requires explicit runner arguments and a separate destructive-test opt-in", () => {
  const env = validEnvironment();
  assert.throws(
    () => validateRunnerInvocation([], env),
    /INVALID_RUNNER_ARGUMENTS/,
  );
  assert.throws(
    () =>
      validateRunnerInvocation(
        ["--confirm-target", "wa_akg_homolog", "--include-session-delete-test"],
        env,
      ),
    /SESSION_DELETE_OPT_IN_MISMATCH/,
  );
  assert.doesNotThrow(() =>
    validateRunnerInvocation(["--confirm-target", "wa_akg_homolog"], env),
  );
});

test("imports of the lab guard and runner make no network connections", () => {
  const script = `
    import net from "node:net";
    import tls from "node:tls";
    net.Socket.prototype.connect = function () {
      throw new Error("NETWORK_BLOCKED");
    };
    tls.connect = function () {
      throw new Error("NETWORK_BLOCKED");
    };
    await import("./scripts/whatsapp/attendance-prisma-lab-config.mjs");
    await import("./scripts/test/run-attendance-prisma-lab-integration.mjs");
  `;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /NETWORK_BLOCKED/);
});

test("direct runner invocation fails before spawning tests when the lab URL is absent", () => {
  const result = spawnSync(
    process.execPath,
    [
      "scripts/test/run-attendance-prisma-lab-integration.mjs",
      "--confirm-target",
      "wa_akg_homolog",
    ],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        WA_AKG_ALLOW_LAB_INTEGRATION_TESTS: "true",
        WA_AKG_LAB_CONFIRM_TARGET: "wa_akg_homolog",
      },
    },
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /DEDICATED_LAB_URL_REQUIRED/);
  assert.doesNotMatch(result.stdout + result.stderr, /synthetic-offline-password/);
  assert.doesNotMatch(result.stdout + result.stderr, /\[B3P9_FIXTURE\]/);
});

test("child process receives only the lab URL and cannot inherit DATABASE_URL", () => {
  const config = resolveLabConfig(validEnvironment());
  const syntheticHistoryKey = Buffer.alloc(32, 0x31).toString("base64");
  const child = createChildEnvironment(
    {
      PATH: "synthetic-path",
      DATABASE_URL: "mysql://operational",
      WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION: "99",
      WA_AKG_ATTENDANCE_HISTORY_KEY_V99: "unrelated-operational-key",
      TEMP: "synthetic-temp",
    },
    config,
    false,
    "file:///synthetic/client/index.js",
    syntheticHistoryKey,
  );
  assert.equal(child.WA_AKG_LAB_DATABASE_URL, labUrl);
  assert.equal(child.WA_AKG_LAB_SYNTHETIC_ATTENDANCE_HISTORY_KEY, syntheticHistoryKey);
  assert.equal(child.DATABASE_URL, undefined);
  assert.equal(child.WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION, undefined);
  assert.equal(child.WA_AKG_ATTENDANCE_HISTORY_KEY_V99, undefined);
  assert.equal(child.WA_AKG_LAB_RUNNER, "true");
  assert.equal(child.WA_AKG_TEST_MODE, undefined);
  assert.equal(
    child.WA_AKG_LAB_PRISMA_CLIENT_URL,
    "file:///synthetic/client/index.js",
  );
});

test("child process rejects absent or weak synthetic history keys", () => {
  const config = resolveLabConfig(validEnvironment());
  const args = [
    { PATH: "synthetic-path" },
    config,
    false,
    "file:///synthetic/client/index.js",
  ];
  assert.throws(() => createChildEnvironment(...args), {
    code: "SYNTHETIC_HISTORY_KEY_REQUIRED",
  });
  assert.throws(() => createChildEnvironment(...args, "weak"), {
    code: "SYNTHETIC_HISTORY_KEY_INVALID",
  });
});

test("lab integration remains outside the safe runner allowlist", async () => {
  assert.ok(
    !safeTests.includes(
      "scripts/whatsapp/attendance-prisma-lab.integration.test.ts",
    ),
  );
  assert.ok(
    !safeTests.includes(
      "scripts/test/run-attendance-prisma-lab-integration.mjs",
    ),
  );
  const [runner, integrationSuite] = await Promise.all([
    readFile(
      new URL("../test/run-attendance-prisma-lab-integration.mjs", import.meta.url),
      "utf8",
    ),
    readFile(
      new URL("./attendance-prisma-lab.integration.test.ts", import.meta.url),
      "utf8",
    ),
  ]);
  assert.doesNotMatch(runner, /loadEnvConfig|dotenv|prisma migrate|db push/i);
  assert.match(runner, /relativeEnvPaths/);
  assert.doesNotMatch(runner, /createFixture|["']\.env/i);
  assert.match(runner, /validateRunnerInvocation/);
  assert.match(integrationSuite, /resolveLabConfig\(process\.env, \{ requireRunner: true \}\)/);
  assert.match(integrationSuite, /CURRENT_USER\(\)\s+AS currentUser/);
  assert.doesNotMatch(integrationSuite, /SUBSTRING_INDEX\s*\(\s*CURRENT_USER\(\)/i);
  assert.match(integrationSuite, /assertLabIdentityRow\(identity\[0\]\)/);
  assert.match(integrationSuite, /serializeLabIdentityRow\(identity\[0\]\)/);
  assert.match(integrationSuite, /importPrismaClientSafely\(\s*process\.env/);
  assert.match(integrationSuite, /serverPort:\s*number\s*\|\s*bigint\s*\|\s*string/);
  assert.match(integrationSuite, /disconnectAfterPreflightFailure/);
  assert.match(integrationSuite, /FOR UPDATE/);
  assert.match(integrationSuite, /sessionIdSnapshot: session\.id/);
  assert.match(integrationSuite, /B3P12_CLEANUP/);
  assert.doesNotMatch(
    integrationSuite,
    /^import\s+(?!type\b).*["']@prisma\/client["']/m,
  );
  assert.ok(
    integrationSuite.indexOf("await importPrismaClientSafely(") <
      integrationSuite.indexOf("new prismaModule.PrismaClient"),
  );
  const beforeHookStart = integrationSuite.indexOf("before(async () => {");
  assert.ok(
    integrationSuite.indexOf("config = resolveLabConfig", beforeHookStart) <
      integrationSuite.indexOf(
        "client = await connectAndVerifyIdentity()",
        beforeHookStart,
      ),
  );
  assert.ok(
    integrationSuite.indexOf("assertLabIdentityRow(identity[0])") <
      integrationSuite.indexOf("createFixture(runId)"),
  );
  assert.match(
    integrationSuite,
    /test\("handlers can read only assigned attendance without implicit writes"/,
  );
  assert.doesNotMatch(
    integrationSuite,
    /test\(\s*"handler cannot read another handler's conversation",\s*\{\s*skip:/,
  );
});
