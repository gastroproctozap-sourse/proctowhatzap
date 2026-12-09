import { NextResponse, NextRequest } from "next/server";
import { getAuthenticatedUser, isAdmin } from "@/lib/api-auth";
import { deleteAdminUser, updateAdminUser } from "@/lib/admin-user-operations";
import { revokeUserSockets } from "@/server/socket";
import bcrypt from "bcryptjs";
import { z } from "zod";

const updateUserSchema = z.object({
    name: z.string().optional(),
    email: z.string().email().optional(),
    password: z.string().min(6).optional(),
    role: z.enum(["SUPERADMIN", "OWNER", "STAFF"]).optional(),
});

export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const user = await getAuthenticatedUser(request);

    // Only SUPERADMIN can update users
    if (!user || !isAdmin(user.role)) {
        return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 403 });
    }

    const { id } = await params;

    try {
        const parsed = updateUserSchema.safeParse(await request.json());
        if (!parsed.success) {
            return NextResponse.json({ status: false, message: "Validation error", error: parsed.error.flatten() }, { status: 400 });
        }
        const { name, email, password } = parsed.data;
        const role = parsed.data.role;

        const updateData: { name?: string; email?: string; password?: string; role?: "SUPERADMIN" | "OWNER" | "STAFF"; apiKey?: string | null } = {};
        if (name !== undefined) updateData.name = name;
        if (email !== undefined) updateData.email = email;
        if (role !== undefined) updateData.role = role;
        if (password) {
            updateData.password = await bcrypt.hash(password, 10);
            updateData.apiKey = null;
        }

        const result = await updateAdminUser(id, updateData, user.id);
        if (!result.ok) {
            const status = result.reason === "forbidden" ? 403 : result.reason === "not_found" ? 404 : 409;
            const message = result.reason === "last_superadmin"
                ? "At least one SUPERADMIN must remain."
                : result.reason === "not_found"
                    ? "User not found."
                    : "Unauthorized";
            return NextResponse.json({ status: false, message, error: message }, { status });
        }

        if (role !== undefined || password !== undefined) {
            const io = (globalThis as typeof globalThis & { io?: import("socket.io").Server }).io;
            await revokeUserSockets(io, id);
        }
        return NextResponse.json({ status: true, message: "User updated successfully", data: result.value });

    } catch (error) {
        console.error("Update user error:", error);
        return NextResponse.json({ status: false, message: "Failed to update user", error: "Failed to update user" }, { status: 500 });
    }
}

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const user = await getAuthenticatedUser(request);

    // Only SUPERADMIN can delete users
    if (!user || !isAdmin(user.role)) {
        return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 403 });
    }

    const { id } = await params;

    try {
        const result = await deleteAdminUser(id, user.id);
        if (!result.ok) {
            const status = result.reason === "forbidden" ? 403
                : result.reason === "not_found" ? 404
                    : result.reason === "self_delete" ? 400 : 409;
            const message = result.reason === "last_superadmin"
                ? "At least one SUPERADMIN must remain."
                : result.reason === "owned_sessions"
                    ? "User owns sessions and cannot be deleted."
                : result.reason === "active_handler"
                    ? "Transfer active attendances before deleting this user."
                : result.reason === "not_found"
                    ? "User not found."
                    : result.reason === "self_delete"
                        ? "Cannot delete yourself."
                        : "Unauthorized";
            return NextResponse.json({ status: false, message, error: message }, { status });
        }
        const io = (globalThis as typeof globalThis & { io?: import("socket.io").Server }).io;
        await revokeUserSockets(io, id);
        return NextResponse.json({ status: true, message: "User deleted successfully" });
    } catch (error) {
        console.error("Delete user error:", error);
        return NextResponse.json({ status: false, message: "Failed to delete user", error: "Failed to delete user" }, { status: 500 });
    }
}
