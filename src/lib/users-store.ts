import { randomUUID } from "crypto";
import type { Role } from "@prisma/client";
import { prisma } from "./prisma";
import { logger } from "./logger";
import { store } from "./supabase/store";

export class DuplicateUserError extends Error {
    constructor() {
        super("User with this email already exists");
        this.name = "DuplicateUserError";
    }
}

export type AppUser = {
    id: string;
    name: string | null;
    email: string;
    role: Role;
    apiKey: string | null;
    password?: string;
    createdAt: string;
    updatedAt: string;
};

type AppUserRow = {
    id: string;
    name: string | null;
    email: string;
    password: string;
    role: string;
    api_key: string | null;
    created_at: string;
    updated_at: string;
};

const USER_SELECT = "id,name,email,password,role,api_key,created_at,updated_at";
const LIST_SELECT = "id,name,email,role,api_key,created_at,updated_at";

function toAppUser(row: AppUserRow, withPassword = true): AppUser {
    return {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role as Role,
        apiKey: row.api_key,
        ...(withPassword ? { password: row.password } : {}),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function eq(value: string) {
    return encodeURIComponent(value);
}

// Garante que o usuário do Supabase tenha a linha-espelho no MySQL.
// MySQL `user` permanece por causa das FKs (session, webhook, notification,
// sessionaccess, conversationattendance). Chamado de forma lazy pelos finders:
// se o espelho não existir, é recriado na primeira leitura do usuário.
// Falhas são logadas e nunca quebram a leitura do Supabase (fonte de verdade).
export async function ensureMySqlUserMirror(user: AppUser): Promise<void> {
    try {
        if (!user.password) return;
        const existing = await prisma.user.findUnique({
            where: { id: user.id },
            select: { id: true },
        });
        if (existing) return;
        await prisma.user.upsert({
            where: { id: user.id },
            create: {
                id: user.id,
                name: user.name,
                email: user.email,
                password: user.password,
                role: user.role,
                apiKey: user.apiKey,
                createdAt: new Date(user.createdAt),
                updatedAt: new Date(user.updatedAt),
            },
            update: {
                name: user.name,
                email: user.email,
                password: user.password,
                role: user.role,
                apiKey: user.apiKey,
                updatedAt: new Date(user.updatedAt),
            },
        });
        logger.info("Users", `Espelho MySQL criado para ${user.email}`);
    } catch (error) {
        logger.error("Users", "Falha ao garantir espelho MySQL do usuário:", error);
    }
}

function touchMirror(user: AppUser | null): AppUser | null {
    if (user) void ensureMySqlUserMirror(user);
    return user;
}

export async function findAppUserById(id: string): Promise<AppUser | null> {
    const rows = await store<AppUserRow[]>(
        `app_users?select=${USER_SELECT}&id=eq.${eq(id)}&limit=1`
    );
    return touchMirror(rows[0] ? toAppUser(rows[0]) : null);
}

export async function findAppUserByEmail(email: string): Promise<AppUser | null> {
    const rows = await store<AppUserRow[]>(
        `app_users?select=${USER_SELECT}&email=eq.${eq(email)}&limit=1`
    );
    return touchMirror(rows[0] ? toAppUser(rows[0]) : null);
}

export async function findAppUserByApiKey(apiKey: string): Promise<AppUser | null> {
    const rows = await store<AppUserRow[]>(
        `app_users?select=${USER_SELECT}&api_key=eq.${eq(apiKey)}&limit=1`
    );
    return touchMirror(rows[0] ? toAppUser(rows[0]) : null);
}

export async function listAppUsers(): Promise<AppUser[]> {
    const rows = await store<AppUserRow[]>(
        `app_users?select=${LIST_SELECT}&order=created_at.desc`
    );
    return rows.map(row => toAppUser({ ...row, password: "" }, false));
}

// Backfill: espelha TODOS os app_users do Supabase no MySQL.
// Usado por scripts/mirror-app-users-to-mysql.ts em setups novos (ex.: Railway).
export async function mirrorAllAppUsersToMysql(): Promise<{ mirrored: number; failed: number }> {
    const rows = await store<AppUserRow[]>(`app_users?select=${USER_SELECT}`);
    let mirrored = 0;
    let failed = 0;
    for (const row of rows) {
        try {
            await mirrorToMysql(row);
            mirrored++;
        } catch (error) {
            failed++;
            logger.error("Users", `Falha ao espelhar ${row.email} no MySQL:`, error);
        }
    }
    return { mirrored, failed };
}

async function mirrorToMysql(row: AppUserRow): Promise<void> {
    const data = {
        name: row.name,
        email: row.email,
        password: row.password,
        role: row.role as Role,
        apiKey: row.api_key,
        updatedAt: new Date(row.updated_at),
    };
    await prisma.user.upsert({
        where: { id: row.id },
        create: { id: row.id, ...data, createdAt: new Date(row.created_at) },
        update: data,
    });
}

async function unmirrorFromMysql(id: string): Promise<void> {
    try {
        await prisma.user.delete({ where: { id } });
    } catch (error) {
        logger.error("Users", "Falha ao remover usuario-espelho do MySQL:", error);
    }
}

export type AppUserCreate = {
    name?: string | null;
    email: string;
    password: string;
    role?: Role;
};

export async function createAppUser(data: AppUserCreate): Promise<AppUser> {
    const role = data.role ?? "OWNER";
    let rows: AppUserRow[];
    try {
        rows = await store<AppUserRow[]>("app_users", {
            method: "POST",
            body: JSON.stringify({
                id: randomUUID(),
                name: data.name ?? null,
                email: data.email,
                password: data.password,
                role,
            }),
        });
    } catch (error) {
        const existing = await findAppUserByEmail(data.email).catch(() => null);
        if (existing) throw new DuplicateUserError();
        throw error;
    }
    const row = rows[0];
    if (!row) throw new Error("Supabase não retornou o usuário criado.");
    try {
        await mirrorToMysql(row);
    } catch (error) {
        await store(`app_users?id=eq.${eq(row.id)}`, { method: "DELETE" }).catch(() => {});
        throw error;
    }
    return toAppUser(row);
}

export type AppUserUpdate = {
    name?: string | null;
    email?: string;
    password?: string;
    role?: Role;
    apiKey?: string | null;
};

export async function updateAppUser(id: string, patch: AppUserUpdate): Promise<AppUser | null> {
    const body: Record<string, unknown> = {};
    if (patch.name !== undefined) body.name = patch.name;
    if (patch.email !== undefined) body.email = patch.email;
    if (patch.password !== undefined) body.password = patch.password;
    if (patch.role !== undefined) body.role = patch.role;
    if (patch.apiKey !== undefined) body.api_key = patch.apiKey;
    if (Object.keys(body).length === 0) return findAppUserById(id);

    const rows = await store<AppUserRow[]>(`app_users?id=eq.${eq(id)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
    });
    const row = rows[0];
    if (!row) return null;
    await mirrorToMysql(row);
    return toAppUser(row);
}

export async function deleteAppUser(id: string): Promise<void> {
    await store(`app_users?id=eq.${eq(id)}`, { method: "DELETE" });
    await unmirrorFromMysql(id);
}
