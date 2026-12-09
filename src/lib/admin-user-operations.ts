import { Prisma, type Role } from "@prisma/client";
import { prisma } from "./prisma";
import {
    createAppUser,
    deleteAppUser,
    DuplicateUserError,
    findAppUserById,
    listAppUsers,
    updateAppUser,
} from "./users-store";

export type LockedUser = { id: string; role: Role };
export type UserUpdate = {
    name?: string | null;
    email?: string;
    password?: string;
    role?: Role;
    apiKey?: string | null;
};
export type UserCreate = {
    name?: string | null;
    email: string;
    password: string;
    role?: Role;
};

export type AdminUserResult<T> =
    | { ok: true; value: T }
    | { ok: false; reason: "forbidden" | "not_found" | "last_superadmin" | "self_delete" | "owned_sessions" | "active_handler" | "duplicate" };

export type AdminUserTransaction = {
    lockSuperAdmins(): Promise<Array<{ id: string }>>;
    lockUser(id: string): Promise<LockedUser | null>;
    lockOwnedSessions(userId: string): Promise<number>;
    lockActiveHandlerAssignments(userId: string): Promise<number>;
    createUser(data: UserCreate): Promise<unknown>;
    updateUser(id: string, data: UserUpdate): Promise<unknown>;
    deleteUser(id: string): Promise<void>;
};

export type AdminUserStore = {
    transaction<T>(operation: (tx: AdminUserTransaction) => Promise<T>): Promise<T>;
};

// Sem transacao real no Supabase (PostgREST nao suporta): as verificacoes
// sao sequenciais. O MySQL `user` segue como espelho de FKs.
const adminUserStore: AdminUserStore = {
    transaction: operation => operation({
        lockSuperAdmins: async () =>
            (await listAppUsers())
                .filter(user => user.role === "SUPERADMIN")
                .map(user => ({ id: user.id })),
        lockUser: async id => {
            const user = await findAppUserById(id);
            return user ? { id: user.id, role: user.role } : null;
        },
        lockOwnedSessions: async userId =>
            prisma.session.count({ where: { userId } }),
        lockActiveHandlerAssignments: async userId =>
            prisma.conversationAttendance.count({
                where: { assignedUserId: userId, state: "HUMAN_ACTIVE" },
            }),
        createUser: data => createAppUser(data),
        updateUser: async (id, data) => {
            const user = await updateAppUser(id, data);
            if (!user) throw new Prisma.PrismaClientKnownRequestError(
                "User not found",
                { code: "P2025", clientVersion: Prisma.prismaVersion.client }
            );
            return user;
        },
        deleteUser: id => deleteAppUser(id),
    }),
};

export async function runAsCurrentSuperAdmin<T>(
    store: AdminUserStore,
    actorId: string,
    operation: (tx: AdminUserTransaction, admins: Array<{ id: string }>) => Promise<AdminUserResult<T>>
): Promise<AdminUserResult<T>> {
    return store.transaction(async tx => {
        const admins = await tx.lockSuperAdmins();
        const actor = await tx.lockUser(actorId);
        if (!actor || actor.role !== "SUPERADMIN") return { ok: false, reason: "forbidden" };
        return operation(tx, admins);
    });
}

export function createAdminUserWithStore(store: AdminUserStore, data: UserCreate, actorId: string) {
    return runAsCurrentSuperAdmin(store, actorId, async tx => {
        try {
            return { ok: true, value: await tx.createUser(data) };
        } catch (error) {
            if (
                error instanceof DuplicateUserError ||
                (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
            ) {
                return { ok: false, reason: "duplicate" };
            }
            throw error;
        }
    });
}

export function updateAdminUserWithStore(store: AdminUserStore, id: string, data: UserUpdate, actorId: string) {
    return runAsCurrentSuperAdmin(store, actorId, async (tx, admins) => {
        const target = await tx.lockUser(id);
        if (!target) return { ok: false, reason: "not_found" };
        if (
            target.role === "SUPERADMIN" &&
            data.role !== undefined &&
            data.role !== "SUPERADMIN" &&
            admins.length <= 1
        ) {
            return { ok: false, reason: "last_superadmin" };
        }
        return { ok: true, value: await tx.updateUser(id, data) };
    });
}

export function deleteAdminUserWithStore(store: AdminUserStore, id: string, actorId: string) {
    return runAsCurrentSuperAdmin(store, actorId, async (tx, admins) => {
        if (id === actorId) return { ok: false, reason: "self_delete" };
        const target = await tx.lockUser(id);
        if (!target) return { ok: false, reason: "not_found" };
        if (target.role === "SUPERADMIN" && admins.length <= 1) {
            return { ok: false, reason: "last_superadmin" };
        }
        if (await tx.lockOwnedSessions(id) > 0) {
            return { ok: false, reason: "owned_sessions" };
        }
        if (await tx.lockActiveHandlerAssignments(id) > 0) {
            return { ok: false, reason: "active_handler" };
        }
        await tx.deleteUser(id);
        return { ok: true, value: undefined };
    });
}

export function createAdminUser(data: UserCreate, actorId: string) {
    return createAdminUserWithStore(adminUserStore, data, actorId);
}

export function updateAdminUser(id: string, data: UserUpdate, actorId: string) {
    return updateAdminUserWithStore(adminUserStore, id, data, actorId);
}

export function deleteAdminUser(id: string, actorId: string) {
    return deleteAdminUserWithStore(adminUserStore, id, actorId);
}
