"use client";

import { useEffect, useRef, useState } from "react";
import {
  revokeBrowserTestHandler,
  sendChatMessage,
} from "../../../scripts/dashboard-browser/actions";
import { useSocket } from "@/components/chat/socket-context";
import { fixtureJid, fixtureSessionId } from "../../../scripts/dashboard-browser/fixture-store";

type Counts = { state: number; queue: number; access: number; messages: number };

export function BrowserSocketProbe() {
  const { getSocket } = useSocket();
  const [connected, setConnected] = useState(false);
  const [counts, setCounts] = useState<Counts>({ state: 0, queue: 0, access: 0, messages: 0 });

  useEffect(() => {
    let attachedSocket: ReturnType<typeof getSocket> = null;
    let detachListeners = () => {};
    const interval = window.setInterval(() => {
      const socket = getSocket();
      if (!socket || socket === attachedSocket) return;
      attachedSocket = socket;
      setConnected(socket.connected);
      const onConnect = () => setConnected(true);
      const onDisconnect = () => setConnected(false);
      const onAttendanceUpdate = (update: { type?: string }) => {
        if (update.type === "state") setCounts(previous => ({ ...previous, state: previous.state + 1 }));
        else if (update.type === "queue") setCounts(previous => ({ ...previous, queue: previous.queue + 1 }));
        else if (update.type === "access") setCounts(previous => ({ ...previous, access: previous.access + 1 }));
      };
      const onMessageUpdate = () => setCounts(previous => ({
        ...previous,
        messages: previous.messages + 1,
      }));
      socket.on("connect", onConnect);
      socket.on("disconnect", onDisconnect);
      socket.on("attendance:update", onAttendanceUpdate);
      socket.on("message.update", onMessageUpdate);
      detachListeners = () => {
        socket.off("connect", onConnect);
        socket.off("disconnect", onDisconnect);
        socket.off("attendance:update", onAttendanceUpdate);
        socket.off("message.update", onMessageUpdate);
      };
    }, 25);
    return () => {
      window.clearInterval(interval);
      detachListeners();
    };
  }, [getSocket]);

  return (
    <output
      data-testid="socket-probe"
      data-connected={connected}
      data-state-events={counts.state}
      data-queue-events={counts.queue}
      data-access-events={counts.access}
      data-message-events={counts.messages}
    >
      Socket {connected ? "connected" : "disconnected"} · state {counts.state} · queue {counts.queue} · access {counts.access} · messages {counts.messages}
    </output>
  );
}

export function BrowserFixtureControls({ userId }: { userId: string }) {
  const { getSocket } = useSocket();
  const [revocation, setRevocation] = useState("");
  const reconnectTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (reconnectTimer.current !== null) window.clearTimeout(reconnectTimer.current);
  }, []);

  const reconnect = () => {
    const socket = getSocket();
    if (!socket) return;
    socket.disconnect();
    reconnectTimer.current = window.setTimeout(() => socket.connect(), 100);
  };

  const revokeHandler = async () => {
    const result = await revokeBrowserTestHandler("handler-a");
    setRevocation(result.ok ? "Handler A revoked." : `Revocation blocked: ${result.error}`);
  };

  const attemptSyntheticSend = async () => {
    try {
      await sendChatMessage(
        fixtureSessionId,
        fixtureJid,
        "Unauthorized synthetic probe.",
        globalThis.crypto.randomUUID(),
      );
      setRevocation("Unexpected synthetic send succeeded.");
    } catch (error) {
      setRevocation(error instanceof Error ? `Synthetic send blocked: ${error.message}` : "Synthetic send blocked.");
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3 border-b bg-muted/30 p-2 text-xs">
      <strong data-testid="fixture-user">{userId}</strong>
      <a href="/browser-test/login?user=owner">Owner</a>
      <a href="/browser-test/login?user=handler-a">Handler A</a>
      <a href="/browser-test/login?user=handler-b">Handler B</a>
      <a href="/browser-test/login?user=reader">Reader</a>
      <button type="button" onClick={reconnect}>Reconnect socket</button>
      {userId === "owner" && <button type="button" onClick={revokeHandler}>Revoke handler A</button>}
      {userId !== "owner" && <button type="button" onClick={attemptSyntheticSend}>Attempt synthetic send</button>}
      {revocation && <span role="status">{revocation}</span>}
      <BrowserSocketProbe />
    </div>
  );
}
