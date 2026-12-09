import { auth } from "@/lib/auth";
import { ChatInterface } from "@/components/chat/chat-interface";
import { ChatLayoutClient } from "@/components/chat/chat-layout-client";
import { cookies } from "next/headers";
import { canAccessSession } from "@/lib/api-auth";
import { SessionGuard } from "@/components/dashboard/session-guard";
import { BrowserFixtureControls } from "../../__browser-test/browser-controls";
import { fixtureJid, fixtureSessionId, getFixtureUser } from "../../../../scripts/dashboard-browser/fixture-store";
import { isControlledTestMode, isControlledTf02ReadOnly } from "@/lib/runtime-mode";
import { SYNTHETIC_ATTENDANCE_SESSION_ID } from "@/modules/whatsapp/ai/synthetic-attendance-journal";

export default async function ChatPage({
    searchParams,
}: {
    searchParams: Promise<{ jid?: string }>;
}) {
    if (
        process.env.WA_AKG_TEST_MODE === "true"
        && process.env.WA_AKG_BROWSER_TEST_MODE === "true"
    ) {
        const cookieStore = await cookies();
        const user = getFixtureUser(cookieStore.get("wa-akg-browser-user")?.value);
        if (!user) return <div>Escolha uma identidade sintética em /browser-test/login.</div>;
        const params = await searchParams;
        const initialJid = params.jid === fixtureJid ? fixtureJid : undefined;
        return (
            <div className="flex h-full flex-col">
                <BrowserFixtureControls userId={user.id} />
                <div className="h-[calc(100vh-7rem)] min-h-[480px] p-3">
                    <ChatLayoutClient sessionId={fixtureSessionId} initialJid={initialJid} />
                </div>
            </div>
        );
    }

    const session = await auth();
    console.log("ChatPage Session (Role debug):", session?.user?.role);

    if (!session?.user?.id) return <div>Não autorizado</div>;

    const cookieStore = await cookies();
    const sessionId = cookieStore.get("sessionId")?.value;
    let validSessionId: string | null = null;

    if (sessionId) {
        // Validate access
        const hasAccess = await canAccessSession(session.user.id, session.user.role, sessionId);
        if (hasAccess) {
            // Ideally also check if CONNECTED but canAccessSession checks ownership.
            // We can do an extra check if needed.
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
                key={validSessionId}
                sessionId={validSessionId}
                readOnly={isControlledTf02ReadOnly(validSessionId)}
                allowSyntheticFixture={
                    isControlledTestMode() &&
                    session.user.role === "SUPERADMIN" &&
                    validSessionId === SYNTHETIC_ATTENDANCE_SESSION_ID
                }
            />
        </div>
    );
}
