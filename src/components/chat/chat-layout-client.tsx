"use client";

import { useState, useEffect } from "react";
import { ChatList } from "./chat-list";
import { ChatWindow } from "./chat-window";
import { MessageCircle } from "lucide-react";
import { chatJidFromPathname, chatJidToPath } from "@/lib/chat-jid-path";
import { Button } from "@/components/ui/button";
import { createAttendanceTestFixture } from "@/app/dashboard/chat/actions";

interface ChatLayoutClientProps {
    sessionId: string;
    initialJid?: string;
    allowSyntheticFixture?: boolean;
    readOnly?: boolean;
}

interface SelectedChat {
    jid: string;
    name?: string;
}

export function ChatLayoutClient({
    sessionId,
    initialJid,
    allowSyntheticFixture = false,
    readOnly = false,
}: ChatLayoutClientProps) {
    const [selectedChat, setSelectedChat] = useState<SelectedChat | null>(
        initialJid ? { jid: initialJid } : null
    );
    const [fixtureBusy, setFixtureBusy] = useState(false);
    const [fixtureError, setFixtureError] = useState("");

    // Sync selected chat to URL pathname
    useEffect(() => {
        if (typeof window === "undefined") return;
        const base = "/dashboard/chat";
        if (selectedChat) {
            const newPath = chatJidToPath(selectedChat.jid);
            if (window.location.pathname !== newPath && chatJidFromPathname(window.location.pathname) !== chatJidFromPathname(newPath)) {
                window.history.replaceState(null, "", newPath);
            }
        } else {
            if (window.location.pathname !== base) {
                window.history.replaceState(null, "", base);
            }
        }
    }, [selectedChat]);

    // Handle browser back/forward
    useEffect(() => {
        const handlePopState = () => {
            const jid = chatJidFromPathname(window.location.pathname);
            setSelectedChat(jid ? { jid } : null);
        };
        window.addEventListener("popstate", handlePopState);
        return () => window.removeEventListener("popstate", handlePopState);
    }, []);

    const handleSelectChat = (jid: string, name?: string) => {
        setSelectedChat({ jid, name });
    };

    const handleBack = () => {
        setSelectedChat(null);
        if (typeof window !== "undefined") {
            window.history.replaceState(null, "", "/dashboard/chat");
        }
    };

    const handleCreateFixture = async () => {
        if (fixtureBusy) return;
        setFixtureBusy(true);
        setFixtureError("");
        try {
            const result = await createAttendanceTestFixture();
            setSelectedChat({ jid: result.jid, name: "TF-01B Atendimento Sintético" });
        } catch (error) {
            const code = error instanceof Error ? error.message : "";
            const safeErrors = new Set([
                "ATTENDANCE_HISTORY_KEY_UNAVAILABLE",
                "ATTENDANCE_DATABASE_IDENTITY_MISMATCH",
                "CONTROLLED_TEST_MODE_REQUIRED",
                "APPROVED_SESSION_NOT_STOPPED",
                "APPROVED_SESSION_ACCESS_CHANGED",
                "SOCKET_IO_UNAVAILABLE",
                "SYNTHETIC_JOURNAL_ROOT_UNAVAILABLE",
                "SYNTHETIC_JOURNAL_ROOT_UNSAFE",
                "SYNTHETIC_JOURNAL_ACL_UNVERIFIED",
                "SYNTHETIC_JOURNAL_PATH_UNSAFE",
                "JOURNAL_SECRET_REQUIRED",
                "SYNTHETIC_FIXTURE_CONFLICT",
                "SYNTHETIC_REFERRAL_NOT_CREATED",
            ]);
            setFixtureError(safeErrors.has(code) ? code : "FIXTURE_CREATION_FAILED");
        } finally {
            setFixtureBusy(false);
        }
    };

    return (
        // Outer: flex row, full height, overflow hidden — containment chain root
        <div className="flex h-full bg-background rounded-xl border border-border/40 shadow-sm overflow-hidden min-h-0">
            {/* Chat List Panel */}
            <div className={`w-full md:w-80 lg:w-[340px] border-r border-border/30 overflow-hidden shrink-0 flex flex-col
                ${selectedChat ? "hidden md:flex" : "flex"}`}
            >
                {allowSyntheticFixture && (
                    <div className="shrink-0 border-b border-border/30 p-3">
                        <Button
                            className="w-full"
                            size="sm"
                            variant="outline"
                            disabled={fixtureBusy}
                            onClick={handleCreateFixture}
                        >
                            {fixtureBusy ? "Preparando conversa sintética..." : "Preparar conversa sintética"}
                        </Button>
                        {fixtureError && <p role="alert" className="mt-2 text-xs text-destructive">{fixtureError}</p>}
                    </div>
                )}
                {/* Inner flex-col: header fixed + virtuoso fills rest */}
                <ChatList
                    sessionId={sessionId}
                    onSelectChat={handleSelectChat}
                    selectedJid={selectedChat?.jid}
                    readOnly={readOnly}
                />
            </div>

            {/* Chat Window Panel */}
            <div className={`flex-1 overflow-hidden flex flex-col min-w-0
                ${!selectedChat ? "hidden md:flex" : "flex"}`}
            >
                {selectedChat ? (
                    <ChatWindow
                        key={`${sessionId}:${selectedChat.jid}`}
                        sessionId={sessionId}
                        jid={selectedChat.jid}
                        name={selectedChat.name}
                        onBack={handleBack}
                        readOnly={readOnly}
                    />
                ) : (
                    <div className="flex-1 flex items-center justify-center min-w-0 min-h-0">
                        <div className="text-center p-6">
                            <div className="h-16 w-16 rounded-2xl bg-muted/50 flex items-center justify-center mx-auto mb-4">
                                <MessageCircle className="h-8 w-8 text-muted-foreground/40" />
                            </div>
                            <p className="text-sm text-muted-foreground">
                                Select a chat to start messaging
                            </p>
                        </div>
                    </div>
                )}
            </div>
        </div>
    )
}
