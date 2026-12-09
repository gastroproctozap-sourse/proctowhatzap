import { NextResponse, NextRequest } from "next/server";
import { getAuthenticatedUser, canAccessSession, isSessionOwner } from "@/lib/api-auth";
import { prisma } from "@/lib/prisma";
import { attendanceService } from "@/modules/whatsapp/ai/attendance-runtime-service";
import { isControlledTf02LabelBlocked } from "@/lib/controlled-label-guard";

// GET: Get chats assigned to a specific label OR get labels for a specific chat
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string }> }
) {
    try {
        const { sessionId } = await params;
        const { searchParams } = new URL(request.url);
        const labelId = searchParams.get("labelId");
        const jid = searchParams.get("jid");

        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized" }, { status: 401 });
        }
        if (await isControlledTf02LabelBlocked(sessionId)) {
            return NextResponse.json({ status: false, message: "Unavailable in controlled read-only mode" }, { status: 403 });
        }

        const canAccess = await canAccessSession(user.id, user.role, sessionId);
        if (!canAccess) {
            return NextResponse.json({ status: false, message: "Forbidden" }, { status: 403 });
        }

        let visibleJids: Set<string> | null = null;
        if (!await isSessionOwner(user.id, user.role, sessionId)) {
            const visibility = await attendanceService.listVisibleConversations(
                { userId: user.id, authMethod: user.authMethod },
                sessionId,
            );
            if (!visibility.ok) {
                return NextResponse.json({ status: false, message: "Forbidden" }, { status: 403 });
            }
            if (!visibility.value.all) visibleJids = new Set(visibility.value.jids);
        }

        // Mode: Get labels assigned to a specific chat JID
        if (jid) {
            const decodedJid = decodeURIComponent(jid);
            if (visibleJids && !visibleJids.has(decodedJid)) {
                return NextResponse.json({ status: false, message: "Forbidden" }, { status: 403 });
            }
            const chatLabels = await prisma.chatLabel.findMany({
                where: {
                    chatJid: decodedJid,
                    label: { sessionId }
                },
                include: {
                    label: { select: { id: true, name: true, colorHex: true } }
                }
            });
            return NextResponse.json({
                status: true,
                data: chatLabels.map(cl => ({
                    id: cl.id,
                    chatJid: cl.chatJid,
                    labelId: cl.labelId,
                    labelName: cl.label.name,
                    colorHex: cl.label.colorHex
                }))
            });
        }

        // Mode: Get all chat-label assignments (batch for label dots)
        if (!labelId && !jid) {
            const chatLabels = await prisma.chatLabel.findMany({
                where: {
                    label: { sessionId },
                    ...(visibleJids ? { chatJid: { in: [...visibleJids] } } : {}),
                },
                include: {
                    label: { select: { colorHex: true, name: true } }
                }
            });
            return NextResponse.json({
                status: true,
                data: chatLabels.map(cl => ({
                    chatJid: cl.chatJid,
                    labelId: cl.labelId,
                    colorHex: cl.label.colorHex,
                    labelName: cl.label.name
                }))
            });
        }

        if (!labelId) {
            return NextResponse.json({ status: false, message: "labelId query param is required" }, { status: 400 });
        }

        // Verify label belongs to session
        const label = await prisma.label.findUnique({
            where: { id: labelId }
        });

        if (!label || label.sessionId !== sessionId) {
            return NextResponse.json({ status: false, message: "Label not found" }, { status: 404 });
        }

        // Resolve sessionId to dbSession id for contact lookup
        const dbSession = await prisma.session.findUnique({
            where: { sessionId },
            select: { id: true }
        });

        // Get all chatLabels for this label with contact info
        const chatLabels = await prisma.chatLabel.findMany({
            where: {
                labelId,
                ...(visibleJids ? { chatJid: { in: [...visibleJids] } } : {}),
            },
            orderBy: { createdAt: "desc" }
        });

        // Enrich with contact names if available
        const enriched = await Promise.all(
            chatLabels.map(async (cl) => {
                let contactName: string | undefined;
                if (dbSession) {
                    const contact = await prisma.contact.findFirst({
                        where: {
                            sessionId: dbSession.id,
                            jid: cl.chatJid
                        },
                        select: { name: true, notify: true }
                    });
                    contactName = contact?.name || contact?.notify || undefined;
                }
                return {
                    id: cl.id,
                    chatJid: cl.chatJid,
                    labelId: cl.labelId,
                    contactName
                };
            })
        );

        return NextResponse.json({ status: true, data: enriched });

    } catch (error) {
        console.error("Get label chats error:", error);
        return NextResponse.json({ status: false, message: "Failed to get label chats" }, { status: 500 });
    }
}
