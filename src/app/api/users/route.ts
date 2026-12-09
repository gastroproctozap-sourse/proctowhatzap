import { NextResponse, NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { listAppUsers } from "@/lib/users-store";
import { getAuthenticatedUser, isAdmin } from "@/lib/api-auth";
import { createAdminUser } from "@/lib/admin-user-operations";
import bcrypt from "bcryptjs";
import { z } from "zod";

const createUserSchema = z.object({
    name: z.string().min(2),
    email: z.string().email(),
    password: z.string().min(6),
    role: z.enum(["SUPERADMIN", "OWNER", "STAFF"]).default("OWNER"),
});

export async function GET(request: NextRequest) {
    const user = await getAuthenticatedUser(request);

    // Only SUPERADMIN can list users
    if (!user || !isAdmin(user.role)) {
        return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 403 });
    }

    try {
        const [appUsers, sessionGroups] = await Promise.all([
            listAppUsers(),
            prisma.session.groupBy({ by: ["userId"], _count: { _all: true } }),
        ]);
        const sessionCounts = new Map(sessionGroups.map(g => [g.userId, g._count._all]));
        const users = appUsers.map(u => ({
            id: u.id,
            name: u.name,
            email: u.email,
            role: u.role,
            createdAt: u.createdAt,
            _count: { sessions: sessionCounts.get(u.id) ?? 0 },
        }));

        return NextResponse.json({ status: true, message: "Users fetched successfully", data: users });
    } catch {
        return NextResponse.json({ status: false, message: "Failed to fetch users", error: "Failed to fetch users" }, { status: 500 });
    }
}

export async function POST(request: NextRequest) {
    const user = await getAuthenticatedUser(request);

    // Only SUPERADMIN can create users
    if (!user || !isAdmin(user.role)) {
        return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 403 });
    }

    try {
        const body = await request.json();
        const parseResult = createUserSchema.safeParse(body);

        if (!parseResult.success) {
            return NextResponse.json({ status: false, message: "Validation error", error: parseResult.error.flatten() }, { status: 400 });
        }

        const { name, email, password, role } = parseResult.data;

        const hashedPassword = await bcrypt.hash(password, 10);
        const result = await createAdminUser({
            name,
            email,
            password: hashedPassword,
            role,
        }, user.id);
        if (!result.ok) {
            const status = result.reason === "forbidden" ? 403 : result.reason === "duplicate" ? 400 : 500;
            const message = result.reason === "forbidden" ? "Unauthorized"
                : result.reason === "duplicate" ? "Email already exists"
                    : "Failed to create user";
            return NextResponse.json({ status: false, message, error: message }, { status });
        }

        return NextResponse.json({ status: true, message: "User created successfully", data: result.value }, { status: 201 });

    } catch (error) {
        console.error("Create user error:", error);
        return NextResponse.json({ status: false, message: "Failed to create user", error: "Failed to create user" }, { status: 500 });
    }
}
