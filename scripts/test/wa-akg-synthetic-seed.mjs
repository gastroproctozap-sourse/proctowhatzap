import { randomBytes, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import bcrypt from "bcryptjs";
import {
  assertLabIdentityRow,
  resolveLabConfig,
} from "../whatsapp/attendance-prisma-lab-config.mjs";

const USER_ROLES = {
  owner: "OWNER",
  superadmin: "SUPERADMIN",
  handlerA: "STAFF",
  handlerB: "STAFF",
  reader: "STAFF",
  outsider: "STAFF",
};

function blocked(code) {
  throw Object.assign(new Error(`SYNTHETIC_SEED_BLOCKED:${code}`), { code });
}

function buildPlan(runId, passwordHash) {
  const prefix = `waakg-${runId}`;
  const users = Object.entries(USER_ROLES).map(([key, role]) => ({
    key,
    id: `${prefix}-user-${key.toLowerCase()}`,
    name: `Synthetic ${key} ${runId}`,
    email: `${prefix}-${key.toLowerCase()}@invalid.test`,
    password: passwordHash,
    role,
  }));
  const user = (key) => users.find((item) => item.key === key);
  const sessions = ["a", "b"].map((key) => ({
    key,
    id: `${prefix}-session-${key}`,
    sessionId: `${prefix}-wa-${key}`,
    userId: user("owner").id,
    name: `Synthetic session ${key} ${runId}`,
    status: "DISCONNECTED",
  }));
  const accesses = ["handlerA", "handlerB", "reader"].map((key) => ({
    id: `${prefix}-access-${key.toLowerCase()}`,
    sessionId: sessions[0].id,
    userId: user(key).id,
    canHandle: key !== "reader",
  }));
  // Conversations are represented by a contact and messages, not a Prisma model.
  const phone = `999${(BigInt(`0x${runId}`) % 10_000_000_000_000n).toString().padStart(13, "0")}`;
  const conversations = sessions.map((session) => ({
    sessionId: session.id,
    sessionExternalId: session.sessionId,
    jid: `${phone}@s.whatsapp.net`,
    contactId: `${prefix}-contact-${session.key}`,
    requestKeyId: `${prefix}-request-${session.key}`,
  }));
  const contacts = conversations.map((conversation, index) => ({
    id: conversation.contactId,
    sessionId: conversation.sessionId,
    jid: conversation.jid,
    name: `Synthetic contact ${sessions[index].key} ${runId}`,
  }));
  const messages = conversations.flatMap((conversation, index) => [
    {
      id: `${prefix}-message-${sessions[index].key}-intro`,
      sessionId: conversation.sessionId,
      contactId: conversation.contactId,
      remoteJid: conversation.jid,
      keyId: `${prefix}-intro-${sessions[index].key}`,
      fromMe: false,
      type: "TEXT",
      content: "Olá, mensagem sintética de teste.",
      status: "DELIVERED",
      timestamp: "2020-01-01T00:00:00.000Z",
    },
    {
      id: `${prefix}-message-${sessions[index].key}-request`,
      sessionId: conversation.sessionId,
      contactId: conversation.contactId,
      remoteJid: conversation.jid,
      keyId: conversation.requestKeyId,
      fromMe: false,
      type: "TEXT",
      content: "Quero falar com um atendente.",
      status: "DELIVERED",
      timestamp: "2020-01-01T00:00:01.000Z",
    },
  ]);
  return { version: 2, runId, users, sessions, accesses, conversations, contacts, messages };
}

export async function planSyntheticFixture() {
  const runId = randomUUID().replaceAll("-", "");
  const password = randomBytes(32).toString("base64url");
  const passwordHash = await bcrypt.hash(password, 10);
  return { plan: buildPlan(runId, passwordHash), password };
}

export function validateSyntheticPlan(plan) {
  if (
    !plan ||
    typeof plan.runId !== "string" ||
    !/^[0-9a-f]{32}$/.test(plan.runId) ||
    !Array.isArray(plan.users) ||
    typeof plan.users[0]?.password !== "string" ||
    !/^\$2[aby]\$10\$[./A-Za-z0-9]{53}$/.test(plan.users[0].password) ||
    !isDeepStrictEqual(plan, buildPlan(plan.runId, plan.users[0].password))
  ) {
    blocked("INVALID_PLAN");
  }
}

async function preflight(tx) {
  const rows = await tx.$queryRaw`
    SELECT DATABASE() AS databaseName, CURRENT_USER() AS currentUser, @@port AS serverPort
  `;
  if (!Array.isArray(rows) || rows.length !== 1) blocked("IDENTITY_ROW_COUNT");
  assertLabIdentityRow(rows[0]);
}

// The caller supplies the isolated client constructor produced by the lab runner,
// never an already-connected client whose datasource cannot be established here.
export function createSyntheticSeedApi(PrismaClient, env) {
  const config = resolveLabConfig(env, { requireRunner: true });
  if (typeof PrismaClient !== "function") blocked("INVALID_CLIENT_CONSTRUCTOR");
  let client;
  try {
    client = new PrismaClient({ datasources: { db: { url: config.databaseUrl } } });
  } catch {
    blocked("CLIENT_INITIALIZATION_FAILED");
  }

  async function transaction(plan, operation) {
    let snapshot;
    try {
      snapshot = structuredClone(plan);
    } catch {
      blocked("INVALID_PLAN");
    }
    validateSyntheticPlan(snapshot);
    // Re-check the caller's environment for each operation, before connecting.
    const current = resolveLabConfig(env, { requireRunner: true });
    if (current.databaseUrl !== config.databaseUrl) blocked("CONFIG_CHANGED");
    try {
      return await client.$transaction(async (tx) => {
        await preflight(tx);
        return operation(tx, snapshot);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (typeof error?.code === "string" &&
          (/^(INVALID_PLAN|CONFIG_CHANGED|IDENTITY_ROW_COUNT|CONNECTED_DATABASE_IDENTITY_MISMATCH|FIXTURE_MISMATCH|UNEXPECTED_RELATIONS)$/.test(error.code))) {
        throw error;
      }
      blocked("TRANSACTION_FAILED");
    }
  }

  return {
    async seed(plan) {
      return transaction(plan, async (tx, plan) => {
        for (const { key, ...data } of plan.users) {
          void key;
          await tx.user.create({ data });
        }
        for (const { key, ...data } of plan.sessions) {
          void key;
          await tx.session.create({ data });
        }
        for (const data of plan.accesses) {
          await tx.sessionAccess.create({ data });
        }
        for (const data of plan.contacts) {
          await tx.contact.create({ data });
        }
        for (const data of plan.messages) {
          await tx.message.create({ data });
        }
        return { runId: plan.runId };
      });
    },

    // This is intentionally a non-destructive cleanup guard. The live schema,
    // storage engines, triggers and concurrent writers have not been verified.
    async cleanup(plan) {
      return transaction(plan, async (tx, plan) => {
        const userIds = plan.users.map(({ id }) => id);
        const sessionIds = plan.sessions.map(({ id }) => id);
        const users = await tx.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, email: true, role: true },
        });
        const sessions = await tx.session.findMany({
          where: { id: { in: sessionIds } },
          select: { id: true, userId: true, sessionId: true },
        });
        const accesses = await tx.sessionAccess.findMany({
          where: { OR: [{ sessionId: { in: sessionIds } }, { userId: { in: userIds } }] },
          select: { id: true, sessionId: true, userId: true, canHandle: true },
        });
        const contactIds = plan.contacts.map(({ id }) => id);
        const messageIds = plan.messages.map(({ id }) => id);
        const contacts = await tx.contact.findMany({
          where: { id: { in: contactIds } },
          select: { id: true, sessionId: true, jid: true, name: true },
        });
        const messages = await tx.message.findMany({
          where: { id: { in: messageIds } },
          select: {
            id: true, sessionId: true, contactId: true, remoteJid: true,
            keyId: true, fromMe: true, type: true, content: true, status: true,
            timestamp: true,
          },
        });
        const sameRows = (actual, expected) =>
          actual.length === expected.length &&
          expected.every((row) => actual.some((item) => isDeepStrictEqual(item, row)));
        if (
          !sameRows(users, plan.users.map(({ id, email, role }) => ({ id, email, role }))) ||
          !sameRows(sessions, plan.sessions.map(({ id, userId, sessionId }) => ({ id, userId, sessionId }))) ||
          !sameRows(accesses, plan.accesses) ||
          !sameRows(contacts, plan.contacts) ||
          !sameRows(messages.map((message) => ({
            ...message,
            timestamp: message.timestamp instanceof Date
              ? message.timestamp.toISOString()
              : message.timestamp,
          })), plan.messages)
        ) blocked("FIXTURE_MISMATCH");

        const sessionWhere = { sessionId: { in: sessionIds } };
        const checks = await Promise.all([
          tx.session.count({ where: { userId: { in: userIds }, id: { notIn: sessionIds } } }),
          tx.webhook.count({ where: { OR: [sessionWhere, { userId: { in: userIds } }] } }),
          tx.notification.count({ where: { userId: { in: userIds } } }),
          tx.conversationAttendance.count({ where: { OR: [sessionWhere, { assignedUserId: { in: userIds } }] } }),
          tx.contact.count({ where: { ...sessionWhere, id: { notIn: contactIds } } }),
          tx.message.count({ where: { OR: [
            { ...sessionWhere, id: { notIn: messageIds } },
            { contactId: { in: contactIds }, id: { notIn: messageIds } },
          ] } }),
          ...["group", "autoReply", "story", "scheduledMessage", "botConfig", "label"]
            .map((model) => tx[model].count({ where: sessionWhere })),
          tx.authState.count({ where: { sessionId: { in: [...sessionIds, ...plan.sessions.map(({ sessionId }) => sessionId)] } } }),
          tx.broadcastLog.count({ where: { sessionId: { in: [...sessionIds, ...plan.sessions.map(({ sessionId }) => sessionId)] } } }),
          tx.conversationEvent.count({ where: { OR: [
            { sessionIdSnapshot: { in: sessionIds } },
            { sessionOwnerIdSnapshot: { in: userIds } },
            { actorId: { in: userIds } },
            { assigneeId: { in: userIds } },
            { previousAssigneeId: { in: userIds } },
          ] } }),
        ]);
        if (checks.some((count) => count !== 0)) blocked("UNEXPECTED_RELATIONS");
        return { runId: plan.runId, deleted: false, reason: "SAFETY_NOT_PROVEN" };
      });
    },

    async disconnect() {
      try {
        await client.$disconnect();
      } catch {
        blocked("DISCONNECT_FAILED");
      }
    },
  };
}
