"use client";

import { createContext, useContext, useEffect, useRef } from "react";
import { io, Socket } from "socket.io-client";

type SocketContextValue = {
    getSocket: () => Socket | null;
    joinSession: (sessionId: string) => void;
    joinConversation: (sessionId: string, remoteJid: string) => void;
};

const SocketContext = createContext<SocketContextValue>({
    getSocket: () => null,
    joinSession: () => {},
    joinConversation: () => {},
});

export function useSocket() {
    return useContext(SocketContext);
}

export function SocketProvider({ children }: { children: React.ReactNode }) {
    const socketRef = useRef<Socket | null>(null);
    const joinedSessionRef = useRef<string | null>(null);
    const conversationRoomsRef = useRef(new Map<string, { sessionId: string; remoteJid: string }>());
    useEffect(() => {
        const socket = io({
            path: "/api/socket/io",
            addTrailingSlash: false,
            transports: ["websocket", "polling"],
        });

        socketRef.current = socket;

        return () => {
            socket.disconnect();
            socketRef.current = null;
        };
    }, []);

    const getSocket = () => socketRef.current;

    const joinSession = (sessionId: string) => {
        const s = socketRef.current;
        if (s?.connected) {
            if (joinedSessionRef.current && joinedSessionRef.current !== sessionId) {
                s.emit("leave-session", joinedSessionRef.current);
                for (const [key, conversation] of conversationRoomsRef.current) {
                    if (conversation.sessionId !== sessionId) {
                        s.emit("leave-conversation", conversation);
                        conversationRoomsRef.current.delete(key);
                    }
                }
            }
            joinedSessionRef.current = sessionId;
            s.emit("join-session", sessionId);
        }
    };

    const joinConversation = (sessionId: string, remoteJid: string) => {
        const s = socketRef.current;
        if (s?.connected) {
            s.emit("join-conversation", { sessionId, remoteJid });
            conversationRoomsRef.current.set(`${sessionId}:${remoteJid}`, { sessionId, remoteJid });
        }
    };

    return (
        <SocketContext.Provider value={{ getSocket, joinSession, joinConversation }}>
            {children}
        </SocketContext.Provider>
    );
}
