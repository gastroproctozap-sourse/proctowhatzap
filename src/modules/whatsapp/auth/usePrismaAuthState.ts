import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { BufferJSON, initAuthCreds } from "@whiskeysockets/baileys";
import type { AuthenticationCreds, AuthenticationState, SignalDataTypeMap } from "@whiskeysockets/baileys";
import { logger } from "@/lib/logger";

type AuthStateDatabase = Pick<PrismaClient, "$transaction" | "session">;

async function lockSessionGeneration(
    tx: Prisma.TransactionClient,
    sessionId: string,
    generationId: string,
): Promise<void> {
    const sessions = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT id, status
        FROM \`session\`
        WHERE sessionId = ${sessionId}
        FOR UPDATE
    `;
    if (
        !sessions[0] ||
        sessions[0].id !== generationId ||
        sessions[0].status === "DELETING"
    ) {
        throw new Error("AUTH_STATE_SESSION_UNAVAILABLE");
    }
}

export async function markSessionLoggedOut(
    sessionId: string,
    generationId: string,
    database: AuthStateDatabase = prisma,
): Promise<void> {
    await database.$transaction(async (tx) => {
        await lockSessionGeneration(tx, sessionId, generationId);
        await tx.session.update({
            where: { id: generationId },
            data: { status: "LOGGED_OUT", qr: null }
        });
        await tx.authState.deleteMany({ where: { sessionId } });
    });
}

export function observeCredentialsUpdate(
    saveCreds: () => Promise<void>,
    onError: (error: unknown) => void,
): () => void {
    return () => {
        void saveCreds().catch(onError);
    };
}

export const createPrismaAuthState = async (
    sessionId: string,
    database: AuthStateDatabase = prisma,
    expectedGenerationId?: string,
): Promise<{ state: AuthenticationState, saveCreds: () => Promise<void> }> => {
    const session = await database.session.findUnique({
        where: { sessionId },
        select: { id: true, status: true }
    });
    if (
        !session ||
        session.status === "DELETING" ||
        (expectedGenerationId && session.id !== expectedGenerationId)
    ) {
        throw new Error("AUTH_STATE_SESSION_UNAVAILABLE");
    }
    const sessionGenerationId = session.id;

    const readData = async (tx: Prisma.TransactionClient, type: string, id: string) => {
        const key = `${type}-${id}`;
        const data = await tx.authState.findUnique({
            where: { sessionId_key: { sessionId, key } }
        });
        if (data && data.value) {
            return JSON.parse(JSON.stringify(data.value), BufferJSON.reviver);
        }
        return null;
    };

    const writeData = async (
        tx: Prisma.TransactionClient,
        type: string,
        id: string,
        data: unknown,
    ) => {
        const key = `${type}-${id}`;
        const value = JSON.parse(JSON.stringify(data, BufferJSON.replacer));
        await tx.authState.upsert({
            where: { sessionId_key: { sessionId, key } },
            create: { sessionId, key, value },
            update: { value }
        });
    };

    const removeData = async (tx: Prisma.TransactionClient, type: string, id: string) => {
        const key = `${type}-${id}`;
        await tx.authState.deleteMany({
            where: { sessionId, key }
        });
    };

    const storedCreds = await database.$transaction(async (tx) => {
        await lockSessionGeneration(tx, sessionId, sessionGenerationId);
        return readData(tx, "creds", "me");
    });
    const creds: AuthenticationCreds = storedCreds || initAuthCreds();

    return {
        state: {
            creds,
            keys: {
                get: async (type, ids) => {
                    const data: { [key: string]: SignalDataTypeMap[typeof type] } = {};
                    await database.$transaction(async (tx) => {
                        await lockSessionGeneration(tx, sessionId, sessionGenerationId);
                        for (const id of ids) {
                            let value = await readData(tx, type, id);
                            if (type === "app-state-sync-key" && value) {
                                value = BufferJSON.reviver(null, value);
                            }
                            if (value) data[id] = value;
                        }
                    });
                    return data;
                },
                set: async (data) => {
                    try {
                        await database.$transaction(async (tx) => {
                            await lockSessionGeneration(tx, sessionId, sessionGenerationId);
                            for (const category in data) {
                                const categoryData = data[category as keyof typeof data];
                                if (!categoryData) continue;

                                for (const id in categoryData) {
                                    const value = categoryData[id];
                                    if (value) {
                                        await writeData(tx, category, id, value);
                                    } else {
                                        await removeData(tx, category, id);
                                    }
                                    }
                                }
                        });
                    } catch (error) {
                        logger.error("Auth", "Error writing auth state:", error);
                        throw error;
                    }
                }
            }
        },
        saveCreds: async () => {
            try {
                await database.$transaction(async (tx) => {
                    await lockSessionGeneration(tx, sessionId, sessionGenerationId);
                    await writeData(tx, "creds", "me", creds);
                });
            } catch (error) {
                logger.error("Auth", "Error writing auth credentials:", error);
                throw error;
            }
        }
    }
}
