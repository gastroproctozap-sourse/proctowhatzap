import type { Prisma, PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import type { PathLike } from "node:fs";
import { createRequire } from "node:module";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";

type TestTarget = {
  email: string;
  sessionId: string;
};

type DatabaseTarget = {
  host: string;
  port: number;
  database: string;
  user: string;
};

type SetupArguments = TestTarget & {
  database: DatabaseTarget;
  serverHostname: string;
  serverPort: number;
};

type ConnectedDatabaseIdentity = {
  serverHostname: string;
  databasePort: number;
  databaseName: string | null;
  databaseUser: string;
};

type DatabaseIdentityTarget = DatabaseTarget & {
  serverHostname: string;
  serverPort: number;
};

type SetupPrisma = Pick<
  PrismaClient,
  "$connect" | "$transaction" | "$disconnect"
>;

type TestSetupDependencies = {
  createPrisma: () => SetupPrisma | Promise<SetupPrisma>;
  hashPassword: (password: string, rounds: number) => Promise<string>;
};

const PASSWORD_ENV = "TEST_USER_PASSWORD";
const API_KEY_ENV = "TEST_USER_API_KEY";
const DATABASE_ARGUMENTS = [
  "--confirm-db-host",
  "--confirm-db-port",
  "--confirm-db-name",
  "--confirm-db-user",
  "--confirm-db-server-hostname",
  "--confirm-db-server-port",
] as const;
const require = createRequire(import.meta.url);

function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/^\[|\]$/g, "");
}

function isEnvironmentFilePath(path: PathLike): boolean {
  const filePath = Buffer.isBuffer(path) ? path.toString() : path.toString();
  return basename(filePath).toLowerCase() === ".env";
}

async function createPrismaWithoutEnvironmentFiles(): Promise<SetupPrisma> {
  const fs = require("node:fs") as typeof import("node:fs");
  const originalExistsSync = fs.existsSync;
  // Prisma 5.22 reads the generated .env path during module import and construction.
  fs.existsSync = (path: PathLike): boolean =>
    isEnvironmentFilePath(path) ? false : originalExistsSync(path);

  try {
    const { PrismaClient } = await import("@prisma/client");
    return new PrismaClient();
  } finally {
    fs.existsSync = originalExistsSync;
  }
}

function validateTestTarget(email: string, sessionId: string): TestTarget {
  if (
    email.length > 191 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    sessionId.length > 191 ||
    /\s/.test(sessionId)
  ) {
    throw new Error("The confirmed test target is invalid.");
  }
  return { email, sessionId };
}

export function parseTestTargetArguments(args: string[]): TestTarget {
  if (
    args.length !== 4 ||
    args[0] !== "--confirm-test-target" ||
    args[2] !== "--confirm-test-session" ||
    !args[1] ||
    !args[3]
  ) {
    throw new Error("Explicit test user and session confirmation is required.");
  }
  return validateTestTarget(args[1], args[3]);
}

export function parseSetupArguments(args: string[]): SetupArguments {
  const expectedFlags = new Set([
    ...DATABASE_ARGUMENTS,
    "--confirm-test-target",
    "--confirm-test-session",
  ]);
  if (args.length !== expectedFlags.size * 2) {
    throw new Error("Explicit database and test-target confirmations are required.");
  }

  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (
      !expectedFlags.has(flag) ||
      !value ||
      value.startsWith("--") ||
      values.has(flag)
    ) {
      throw new Error("Explicit database and test-target confirmations are required.");
    }
    values.set(flag, value);
  }
  if (values.size !== expectedFlags.size) {
    throw new Error("Explicit database and test-target confirmations are required.");
  }

  const host = values.get("--confirm-db-host");
  const rawPort = values.get("--confirm-db-port");
  const database = values.get("--confirm-db-name");
  const user = values.get("--confirm-db-user");
  const serverHostname = values.get("--confirm-db-server-hostname");
  const rawServerPort = values.get("--confirm-db-server-port");
  const email = values.get("--confirm-test-target");
  const sessionId = values.get("--confirm-test-session");
  const port = rawPort ? Number(rawPort) : Number.NaN;
  const serverPort = rawServerPort ? Number(rawServerPort) : Number.NaN;
  if (
    !host ||
    /\s/.test(host) ||
    !database ||
    /[\/\s]/.test(database) ||
    !user ||
    /\s/.test(user) ||
    !serverHostname ||
    /\s/.test(serverHostname) ||
    !Number.isInteger(serverPort) ||
    serverPort < 1 ||
    serverPort > 65535 ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !email ||
    !sessionId
  ) {
    throw new Error("The confirmed database or test target is invalid.");
  }

  return {
    ...validateTestTarget(email, sessionId),
    database: { host, port, database, user },
    serverHostname,
    serverPort,
  };
}

function parseDatabaseUrl(databaseUrl: string | undefined): DatabaseTarget {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required; no environment file is loaded.");
  }

  try {
    const url = new URL(databaseUrl);
    const host = url.hostname;
    const user = decodeURIComponent(url.username);
    const database = decodeURIComponent(url.pathname.slice(1));
    const port = url.port ? Number(url.port) : 3306;
    if (
      url.protocol !== "mysql:" ||
      !host ||
      !user ||
      !database ||
      database.includes("/") ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      url.hash
    ) {
      throw new Error("Invalid target.");
    }
    return { host, port, database, user };
  } catch {
    throw new Error("DATABASE_URL is missing or invalid for the configured MySQL datasource.");
  }
}

export function validateDatabaseUrlTarget(
  confirmation: DatabaseTarget,
  databaseUrl: string | undefined,
): DatabaseTarget {
  const configured = parseDatabaseUrl(databaseUrl);
  if (
    normalizeHost(confirmation.host) !== normalizeHost(configured.host) ||
    confirmation.port !== configured.port ||
    confirmation.database !== configured.database ||
    confirmation.user !== configured.user
  ) {
    throw new Error("Database confirmation does not match DATABASE_URL.");
  }
  return configured;
}

export function validateConnectedDatabaseIdentity(
  expected: DatabaseIdentityTarget,
  identity: ConnectedDatabaseIdentity | undefined,
): void {
  if (
    !identity ||
    typeof identity.serverHostname !== "string" ||
    typeof identity.databaseName !== "string" ||
    typeof identity.databaseUser !== "string" ||
    Number(identity.databasePort) !== expected.serverPort ||
    normalizeHost(identity.serverHostname) !== normalizeHost(expected.serverHostname) ||
    identity.databaseName !== expected.database ||
    identity.databaseUser !== expected.user
  ) {
    throw new Error("Connected database identity does not match the confirmed target.");
  }
}

export async function createTestUserAndSession(
  args: string[],
  env: NodeJS.ProcessEnv,
  dependencies: TestSetupDependencies,
): Promise<void> {
  const setup = parseSetupArguments(args);
  const expectedDatabase = validateDatabaseUrlTarget(setup.database, env.DATABASE_URL);
  const expectedIdentity = {
    ...expectedDatabase,
    serverHostname: setup.serverHostname,
    serverPort: setup.serverPort,
  };
  const password = env[PASSWORD_ENV];
  const apiKey = env[API_KEY_ENV];
  if (
    !password ||
    password.length < 12 ||
    !apiKey ||
    apiKey.length < 32 ||
    password === apiKey
  ) {
    throw new Error("Fresh test credentials must be provided through the documented environment variables.");
  }

  const passwordHash = await dependencies.hashPassword(password, 10);
  const prisma = await dependencies.createPrisma();
  try {
    await prisma.$connect();
    await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const existingSessions = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM \`session\` WHERE sessionId = ${setup.sessionId} FOR UPDATE
      `;
      if (existingSessions.length > 0) {
        throw new Error("Session records already exist for the confirmed session target.");
      }

      const existingAuthState = await tx.authState.count({
        where: { sessionId: setup.sessionId },
      });
      if (existingAuthState > 0) {
        throw new Error("AuthState records already exist for the confirmed session target.");
      }

      const identityRows = await tx.$queryRaw<ConnectedDatabaseIdentity[]>`
        SELECT DATABASE() AS databaseName,
               CAST(SUBSTRING_INDEX(CURRENT_USER(), '@', 1) AS CHAR) AS databaseUser,
               CAST(@@hostname AS CHAR) AS serverHostname,
               CAST(@@port AS UNSIGNED) AS databasePort
      `;
      validateConnectedDatabaseIdentity(expectedIdentity, identityRows[0]);

      const user = await tx.user.create({
        data: {
          email: setup.email,
          password: passwordHash,
          name: "Test user",
          apiKey,
          role: "OWNER",
        },
      });

      await tx.session.create({
        data: {
          sessionId: setup.sessionId,
          name: "Test session",
          userId: user.id,
        },
      });
    });
  } finally {
    await prisma.$disconnect();
  }
}

async function runCli(): Promise<void> {
  try {
    await createTestUserAndSession(process.argv.slice(2), process.env, {
      createPrisma: createPrismaWithoutEnvironmentFiles,
      hashPassword: bcrypt.hash,
    });
    console.info("A new OWNER test user and session were created.");
  } catch {
    console.error("Setup failed closed. No existing user or session was updated.");
    process.exitCode = 1;
  }
}

if (
  typeof process.argv[1] === "string" &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  void runCli();
}
