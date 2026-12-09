import { auth } from "@/lib/auth";
import { ChatInterface } from "@/components/chat/chat-interface";
import { ChatLayoutClient } from "@/components/chat/chat-layout-client";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { parseChatJidSegment } from "@/lib/chat-jid-path";
import { canAccessSession } from "@/lib/api-auth";
import { SessionGuard } from "@/components/dashboard/session-guard";
import {
    canViewFixtureConversation,
    fixtureJid,
    fixtureSessionId,
    getFixtureUser,
} from "../../../../../scripts/dashboard-browser/fixture-store";
import { isControlledTestMode, isControlledTf02ReadOnly } from "@/lib/runtime-mode";
import { SYNTHETIC_ATTENDANCE_SESSION_ID } from "@/modules/whatsapp/ai/synthetic-attendance-journal";

export default async function ChatWithJidPage({
    params,
}: {
    params: Promise<{ jid: string }>;
}) {
    const { jid: rawJid } = await params;
    const resolvedJid = parseChatJidSegment(rawJid);
    if (!resolvedJid) notFound();

    if (
        process.env.WA_AKG_TEST_MODE === "true"
        && process.env.WA_AKG_BROWSER_TEST_MODE === "true"
    ) {
        const cookieStore = await cookies();
        const user = getFixtureUser(cookieStore.get("wa-akg-browser-user")?.value);
        if (!user || resolvedJid !== fixtureJid || !canViewFixtureConversation(user)) {
            return <div>Não autorizado</div>;
        }
        return (
            <div className="h-[calc(100vh-6.5rem)] sm:h-[calc(100vh-6rem)]">
                <ChatLayoutClient
                    key={`${fixtureSessionId}-${fixtureJid}`}
                    sessionId={fixtureSessionId}
                    initialJid={fixtureJid}
                />
            </div>
        );
    }

    const session = await auth();

    if (!session?.user?.id) return <div>Não autorizado</div>;

    const cookieStore = await cookies();
    const sessionId = cookieStore.get("sessionId")?.value;
    let validSessionId: string | null = null;

    if (sessionId) {
        const hasAccess = await canAccessSession(session.user.id, session.user.role, sessionId);
        if (hasAccess) {
            validSessionId = sessionId;
        }
    }

    if (!validSessionId) {
        return (
            <SessionGuard>
                <ChatInterface sessionId={null} />
            </SessionGuard>
        );
    }

    return (
        <div className="h-[calc(100vh-6.5rem)] sm:h-[calc(100vh-6rem)]">
            <ChatLayoutClient
                key={`${validSessionId}-${resolvedJid}`}
                sessionId={validSessionId}
                readOnly={isControlledTf02ReadOnly(validSessionId)}
                initialJid={resolvedJid}
                allowSyntheticFixture={
                    isControlledTestMode() &&
                    session.user.role === "SUPERADMIN" &&
                    validSessionId === SYNTHETIC_ATTENDANCE_SESSION_ID
                }
            />
        </div>
    );
}
