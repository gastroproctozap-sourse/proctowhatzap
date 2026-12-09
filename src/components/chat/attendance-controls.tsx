"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { changeAttendance, getAttendanceStatus, getAttendanceTransferCandidates, retryAttendanceIntro, sendAttendanceIntro } from "@/app/dashboard/chat/actions";
import { Button } from "@/components/ui/button";
import { useSocket } from "./socket-context";

type Status = {
  state: "AUTOMATED" | "HUMAN_ACTIVE";
  assignedUserId: string | null;
  version: number;
  canSend: boolean;
  canManageAttendance?: boolean;
  intro?: {
    status: "pending" | "sent" | "unknown";
    canSend: boolean;
    canRetry?: boolean;
    preview: string;
  } | null;
};
type TransferCandidate = { userId: string; name: string };
type PendingCommand = {
  type: "assume" | "transfer" | "release";
  expectedVersion: number;
  idempotencyKey: string;
  targetUserId?: string;
};

const ATTENDANCE_STATE_LABELS: Record<Status["state"], string> = {
  AUTOMATED: "Atendimento automático",
  HUMAN_ACTIVE: "Em atendimento humano",
};

const ATTENDANCE_ERROR_LABELS: Record<string, string> = {
  ATTENDANCE_UNAVAILABLE: "Atendimento indisponível.",
  ATTENDANCE_HISTORY_KEY_UNAVAILABLE: "Chave do histórico de atendimento indisponível.",
  AUTHENTICATION_REQUIRED: "Autenticação necessária.",
  FORBIDDEN: "Você não tem permissão para esta ação.",
  NOT_FOUND: "Registro não encontrado.",
  INVALID_INPUT: "Dados inválidos.",
  SEND_RESULT_UNKNOWN: "Resultado do envio incerto — verifique manualmente antes de reenviar.",
  DELIVERY_CONFIRMED: "Entrega confirmada — recuperação não permitida.",
  CONFIRMATION_REQUIRED: "É necessário confirmar que o paciente não recebeu a apresentação.",
  JUSTIFICATION_REQUIRED: "Informe a justificativa para auditoria.",
  INTRO_NOT_FOUND: "Apresentação não encontrada.",
  INTRO_NOT_PENDING: "Nenhuma apresentação pendente.",
  INTRO_NOT_UNKNOWN: "A apresentação não está em estado de entrega incerta.",
  INTRO_STALE: "A versão do atendimento mudou — atualize a tela.",
  RECOVERY_ALREADY_ATTEMPTED: "A recuperação desta apresentação já foi tentada.",
  IDEMPOTENCY_CONFLICT: "Conflito de idempotência na operação.",
};

export function AttendanceControls({
  sessionId,
  jid,
  onCanSendChange,
}: {
  sessionId: string;
  jid: string;
  onCanSendChange: (canSend: boolean) => void;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  const [target, setTarget] = useState("");
  const [candidates, setCandidates] = useState<TransferCandidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [introBusy, setIntroBusy] = useState(false);
  const [introRetryOpen, setIntroRetryOpen] = useState(false);
  const [introConfirmed, setIntroConfirmed] = useState(false);
  const [introJustification, setIntroJustification] = useState("");
  const [pendingCommand, setPendingCommand] = useState<PendingCommand | null>(null);
  const requestSequence = useRef(0);
  const { getSocket } = useSocket();
  const pendingStorageKey = `wa-akg-attendance-retry:v1:${sessionId}:${jid}`;

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(pendingStorageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as PendingCommand;
      if (
        ["assume", "transfer", "release"].includes(parsed.type) &&
        Number.isSafeInteger(parsed.expectedVersion) &&
        typeof parsed.idempotencyKey === "string" &&
        /^[A-Za-z0-9._:-]{8,128}$/.test(parsed.idempotencyKey)
      ) {
        setPendingCommand(parsed);
      } else {
        sessionStorage.removeItem(pendingStorageKey);
      }
    } catch {
      sessionStorage.removeItem(pendingStorageKey);
    }
  }, [pendingStorageKey]);

  const refreshStatus = useCallback(async () => {
    const requestId = ++requestSequence.current;
    setStatus(null);
    onCanSendChange(false);
    setCandidates([]);
    setTarget("");
    setError("");
    try {
      const result = await getAttendanceStatus(sessionId, jid);
      if (requestSequence.current !== requestId) return;
      if (!result.ok) {
        setStatus(null);
        onCanSendChange(false);
        setError(result.error);
        return;
      }

      if (result.value.state === "HUMAN_ACTIVE" && result.value.canManageAttendance !== false) {
        const eligible = await getAttendanceTransferCandidates(sessionId, jid);
        if (requestSequence.current !== requestId) return;
        if (eligible.ok) setCandidates(eligible.value);
        else setError(eligible.error ?? "ATTENDANCE_UNAVAILABLE");
      } else {
        setError("");
      }
      setStatus(result.value);
      onCanSendChange(result.value.canSend);
    } catch {
      if (requestSequence.current !== requestId) return;
      setStatus(null);
      onCanSendChange(false);
      setError("ATTENDANCE_UNAVAILABLE");
    }
  }, [sessionId, jid, onCanSendChange]);

  useEffect(() => {
    void refreshStatus();
    return () => { requestSequence.current++; };
  }, [refreshStatus]);

  useEffect(() => {
    const socket = getSocket();
    if (!socket) return;
    const handler = (update: { sessionId?: string; jid?: string; type?: string }) => {
      if (
        update?.sessionId === sessionId &&
        (update.type === "queue" ||
          (update.type === "state" && update.jid === jid) ||
          update.type === "access")
      ) {
        void refreshStatus();
      }
    };
    socket.on("attendance:update", handler);
    return () => { socket.off("attendance:update", handler); };
  }, [getSocket, sessionId, jid, refreshStatus]);

  async function execute(command: PendingCommand) {
    setBusy(true);
    setError("");
    try {
      sessionStorage.setItem(pendingStorageKey, JSON.stringify(command));
      const result = await changeAttendance(
        sessionId,
        jid,
        command.type,
        command.expectedVersion,
        command.idempotencyKey,
        command.targetUserId,
      );
      if (!result.ok) {
        setError(result.error);
        return;
      }
      sessionStorage.removeItem(pendingStorageKey);
      setPendingCommand(null);
      await refreshStatus();
    } catch {
      setError("ATTENDANCE_UNAVAILABLE");
    } finally {
      setBusy(false);
    }
  }

  async function sendIntro() {
    if (!status?.intro || introBusy) return;
    setIntroBusy(true);
    setError("");
    try {
      const result = await sendAttendanceIntro(sessionId, jid);
      if (!result.ok) {
        setError(result.error);
        await refreshStatus();
        return;
      }
      await refreshStatus();
    } catch {
      setError("ATTENDANCE_UNAVAILABLE");
    } finally {
      setIntroBusy(false);
    }
  }

  async function retryIntro() {
    if (!status?.intro || introBusy) return;
    setIntroBusy(true);
    setError("");
    try {
      const result = await retryAttendanceIntro(sessionId, jid, {
        confirmedNotDelivered: introConfirmed,
        justification: introJustification,
      });
      if (!result.ok) {
        setError(result.error);
        await refreshStatus();
        return;
      }
      setIntroRetryOpen(false);
      setIntroConfirmed(false);
      setIntroJustification("");
      await refreshStatus();
    } catch {
      setError("ATTENDANCE_UNAVAILABLE");
    } finally {
      setIntroBusy(false);
    }
  }

  async function act(type: "assume" | "transfer" | "release") {
    if (!status || busy || pendingCommand) return;
    const command: PendingCommand = {
      type,
      expectedVersion: status.version,
      idempotencyKey: crypto.randomUUID(),
      ...(type === "transfer" ? { targetUserId: target } : {}),
    };
    setPendingCommand(command);
    await execute(command);
  }

  return (
    <div className="shrink-0 flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
      <span role="status">{status ? `${ATTENDANCE_STATE_LABELS[status.state]}${status.assignedUserId ? ` · ${status.assignedUserId}` : ""}` : "Atendimento indisponível"}</span>
      {pendingCommand && (
        <Button size="sm" variant="outline" disabled={busy || !status || status.canManageAttendance === false} onClick={() => void execute(pendingCommand)}>
          {busy ? "Tentando..." : "Tentar novamente a ação anterior"}
        </Button>
      )}
      {status && <>
        <Button size="sm" variant="outline" disabled={status.canManageAttendance === false || busy || Boolean(pendingCommand) || status.state !== "AUTOMATED"} onClick={() => act("assume")}>Assumir atendimento</Button>
        <Button size="sm" variant="outline" disabled={status.canManageAttendance === false || busy || Boolean(pendingCommand) || status.state !== "HUMAN_ACTIVE"} onClick={() => act("release")}>Liberar para a IA</Button>
        {status.state === "HUMAN_ACTIVE" && <>
          <select
            className="h-8 w-48 rounded-md border bg-background px-2"
            aria-label="Transferir para atendente autorizado"
            value={target}
            onChange={event => setTarget(event.target.value)}
            disabled={status.canManageAttendance === false || busy || Boolean(pendingCommand)}
          >
            <option value="">Selecionar atendente autorizado</option>
            {candidates.map(candidate => <option key={candidate.userId} value={candidate.userId}>{candidate.name}</option>)}
          </select>
          <Button size="sm" variant="outline" disabled={status.canManageAttendance === false || busy || Boolean(pendingCommand) || !target} onClick={() => act("transfer")}>Transferir atendimento</Button>
        </>}
        {status.intro && status.intro.status !== "sent" && (
          <span className="flex items-center gap-2 text-muted-foreground">
            {status.intro.status === "pending" && status.intro.canSend && (
              <>
                <span className="max-w-72 truncate" title={status.intro.preview}>
                  {status.intro.preview}
                </span>
                <Button size="sm" variant="secondary" disabled={introBusy || busy || Boolean(pendingCommand)} onClick={() => void sendIntro()}>
                  {introBusy ? "Enviando..." : "Enviar apresentação"}
                </Button>
              </>
            )}
            {status.intro.status === "unknown" && (
              <span className="flex flex-col gap-1 text-amber-600">
                <span>Entrega da apresentação não confirmada — verifique manualmente antes de reenviar.</span>
                {status.intro.canRetry && !introRetryOpen && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={introBusy || busy || Boolean(pendingCommand)}
                    onClick={() => setIntroRetryOpen(true)}
                  >
                    Tentar enviar apresentação novamente
                  </Button>
                )}
                {status.intro.canRetry && introRetryOpen && (
                  <span className="flex flex-col gap-1 rounded border border-amber-300 bg-amber-50 p-2 text-foreground">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={introConfirmed}
                        onChange={event => setIntroConfirmed(event.target.checked)}
                      />
                      Confirmo que o paciente não recebeu a apresentação
                    </label>
                    <input
                      className="h-8 rounded-md border bg-background px-2"
                      placeholder="Justificativa (obrigatória, registrada para auditoria)"
                      value={introJustification}
                      onChange={event => setIntroJustification(event.target.value)}
                      maxLength={500}
                    />
                    <span className="flex gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={introBusy || !introConfirmed || !introJustification.trim()}
                        onClick={() => void retryIntro()}
                      >
                        {introBusy ? "Enviando..." : "Confirmar e reenviar uma vez"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={introBusy}
                        onClick={() => {
                          setIntroRetryOpen(false);
                          setIntroConfirmed(false);
                          setIntroJustification("");
                        }}
                      >
                        Cancelar
                      </Button>
                    </span>
                  </span>
                )}
              </span>
            )}
          </span>
        )}
      </>}
      {error && <span role="alert" className="text-destructive">{ATTENDANCE_ERROR_LABELS[error] ?? error}</span>}
    </div>
  );
}
