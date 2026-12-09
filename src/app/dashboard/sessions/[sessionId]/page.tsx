"use client";

import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle, CardDescription, CardFooter } from "@/components/ui/card";
import { toast } from "sonner";
import { ArrowLeft, Play, Square, RotateCcw, LogOut, Power, Trash2, QrCode, Activity, HardDrive, Wifi, MemoryStick, Copy, Check } from "lucide-react";
import Link from "next/link";
import { io, Socket } from "socket.io-client";
import { QRCodeSVG } from "qrcode.react";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { isTf02TestSessionId } from "@/lib/runtime-mode";

type SessionDetail = {
    id: string;
    name: string;
    sessionId: string;
    status: string;
    userId: string;
    uptime: number; // in seconds
    me?: {
        id: string;
        name: string;
    };
    hasInstance: boolean | null;
};

export default function SessionDetailPage() {
    const params = useParams();
    const router = useRouter();
    const sessionId = params.sessionId as string;
    const isTf02TestSession = isTf02TestSessionId(sessionId);

    const [session, setSession] = useState<SessionDetail | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [qrCode, setQrCode] = useState<string | null>(null);
    const [socket, setSocket] = useState<Socket | null>(null);
    const [uptime, setUptime] = useState(0);
    const [systemMetrics, setSystemMetrics] = useState<any>(null);
    const [phoneNumber, setPhoneNumber] = useState("");
    const [pairingCode, setPairingCode] = useState<string | null>(null);
    const [isPairing, setIsPairing] = useState(false);
    const requestSequence = useRef(0);
    const instanceAccessBlocked = useRef(true);
    const generation = useRef(0);
    const fetchingSession = useRef(false);
    const pendingSocketRefresh = useRef(false);

    const fetchSession = async (expectedGeneration: number) => {
        if (generation.current !== expectedGeneration) return;
        const requestId = ++requestSequence.current;
        const isCurrent = () => generation.current === expectedGeneration && requestSequence.current === requestId;
        fetchingSession.current = true;
        instanceAccessBlocked.current = true;
        setLoadError(null);
        try {
            const res = await fetch(`/api/sessions/${sessionId}`);
            if (!isCurrent()) return;
            if (!res.ok) {
                if (res.status === 404) {
                    setSession(null);
                    setQrCode(null);
                    setPairingCode(null);
                    toast.error("Sessão não encontrada");
                    router.push("/dashboard/sessions");
                    return;
                }
                throw new Error("Failed to fetch");
            }
            const responseData = await res.json();
            if (!isCurrent()) return;
            const data = responseData?.data;
            if (!data) throw new Error("No data returned");
            instanceAccessBlocked.current = data.hasInstance === null;
            setSession(data);
            setQrCode(data.qr || null);
            setPairingCode(data.pairingCode || null);
            setUptime(data.uptime || 0);
        } catch (error) {
            if (!isCurrent()) return;
            console.error(error);
            instanceAccessBlocked.current = true;
            setSession(null);
            setQrCode(null);
            setPairingCode(null);
            setLoadError("Falha ao carregar os detalhes da sessão");
            toast.error("Falha ao carregar os detalhes da sessão");
        } finally {
            if (isCurrent()) {
                fetchingSession.current = false;
                setLoading(false);
                if (pendingSocketRefresh.current && !instanceAccessBlocked.current) {
                    pendingSocketRefresh.current = false;
                    void fetchSession(expectedGeneration);
                } else {
                    pendingSocketRefresh.current = false;
                }
            }
        }
    };

    const fetchMetrics = async (expectedGeneration: number) => {
        if (isTf02TestSession) return;
        try {
            const res = await fetch(`/api/system/monitor/${sessionId}`);
            const result = await res.json();
            if (generation.current === expectedGeneration && result.status) {
                setSystemMetrics(result.data);
            }
        } catch (e) {
            // silent ignore
        }
    };

    useEffect(() => {
        const currentGeneration = ++generation.current;
        instanceAccessBlocked.current = true;
        fetchingSession.current = false;
        pendingSocketRefresh.current = false;
        setSession(null);
        setQrCode(null);
        setPairingCode(null);
        setIsPairing(false);
        setSystemMetrics(null);
        setLoading(true);
        void fetchSession(currentGeneration);

        const socketInstance = io({
            path: "/api/socket/io",
            addTrailingSlash: false,
        });
        socketInstance.on("connect", () => {
            console.log("Connected to socket");
            socketInstance.emit("join-session", sessionId, (result: { ok?: boolean }) => {
                if (result?.ok && generation.current === currentGeneration) {
                    void fetchSession(currentGeneration);
                }
            });
        });

        socketInstance.on("connection.update", (data: { status: string, qr: string, pairingCode?: string }) => {
            if (generation.current !== currentGeneration) return;
            if (fetchingSession.current) {
                pendingSocketRefresh.current = true;
                return;
            }
            if (instanceAccessBlocked.current) return;
            setSession(prev => prev ? { ...prev, status: data.status } : null);
            setQrCode(data.qr || null);
            if (data.pairingCode) setPairingCode(data.pairingCode);

            // Re-fetch full details on major status change (like connection) to get 'me' info
            if (data.status === 'CONNECTED') {
                void fetchSession(currentGeneration);
            }
        });

        setSocket(socketInstance);

        // Uptime counter
        const interval = setInterval(() => {
            setUptime(prev => prev + 1);
        }, 1000);

        // Fetch metrics periodically
        if (!isTf02TestSession) void fetchMetrics(currentGeneration);
        const metricsInterval = isTf02TestSession ? null : setInterval(() => void fetchMetrics(currentGeneration), 3000);

        return () => {
            requestSequence.current++;
            generation.current++;
            instanceAccessBlocked.current = true;
            socketInstance.disconnect();
            clearInterval(interval);
            if (metricsInterval) clearInterval(metricsInterval);
        };
    }, [sessionId, isTf02TestSession]);

    const performAction = async (action: string, payload: any = {}) => {
        const currentGeneration = generation.current;
        const loadingToast = toast.loading(`Executando ${action}...`);
        try {
            const res = await fetch(`/api/sessions/${sessionId}/${action}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (generation.current !== currentGeneration) return;

            if (!res.ok) throw new Error(data.message || data.error || "Ação falhou");

            toast.success(data.message || "Sucesso");

            // Refresh logic
            if (action === 'logout') {
                setQrCode(null);
                setPairingCode(null);
            }
            if (action === 'pair' && data.data?.pairingCode) {
                setPairingCode(data.data.pairingCode);
            }
            void fetchSession(currentGeneration);

        } catch (error: any) {
            if (generation.current === currentGeneration) toast.error(error.message);
        } finally {
            toast.dismiss(loadingToast);
        }
    };

    const handlePairingRequest = async () => {
        if (!phoneNumber) {
            toast.error("Digite um número de telefone");
            return;
        }
        const currentGeneration = generation.current;
        setIsPairing(true);
        await performAction('pair', { phoneNumber });
        if (generation.current === currentGeneration) setIsPairing(false);
    };

    const copyToClipboard = (text: string) => {
        navigator.clipboard.writeText(text);
        toast.success("Copiado para a área de transferência");
    };

    const deleteSession = async () => {
        const currentGeneration = generation.current;
        try {
            const res = await fetch(`/api/sessions/${sessionId}/settings`, { method: 'DELETE' });
            if (generation.current !== currentGeneration) return;
            if (res.ok) {
                toast.success("Sessão excluída");
                router.push("/dashboard/sessions");
            } else {
                toast.error("Falha ao excluir");
            }
        } catch (e) {
            if (generation.current === currentGeneration) toast.error("Erro ao excluir a sessão");
        }
    };

    const formatUptime = (seconds: number) => {
        if (session?.status === "UNKNOWN") return "Desconhecido";
        if (!session?.status || session.status !== "CONNECTED") return "Desconectado";
        const d = Math.floor(seconds / (3600 * 24));
        const h = Math.floor((seconds % (3600 * 24)) / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const s = Math.floor(seconds % 60);
        return `${d}d ${h}h ${m}min ${s}s`;
    };

    if (loading) return <div className="p-8">Carregando...</div>;
    if (!session && loadError) return (
        <div className="p-8" role="alert">
            <p>{loadError}</p>
            <Button onClick={() => {
                setLoading(true);
                void fetchSession(generation.current);
            }}>Tentar novamente</Button>
        </div>
    );
    if (!session) return <div className="p-8">Sessão não encontrada</div>;

    return (
        <div className="max-w-4xl mx-auto space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-6">
                <Button variant="ghost" asChild className="self-start">
                    <Link href="/dashboard/sessions">
                        <ArrowLeft className="mr-2 h-4 w-4" /> Voltar às sessões
                    </Link>
                </Button>
                <h1 className="text-xl sm:text-2xl font-bold truncate">
                    {session.name} <span className="text-gray-400 font-normal text-xs sm:text-sm block sm:inline mt-1 sm:mt-0">({session.sessionId})</span>
                </h1>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {/* Status Card */}
                <Card className="md:col-span-2">
                    <CardHeader>
                        <CardTitle className="flex items-center justify-between">
                            Estado da sessão
                            <div className={`px-3 py-1 rounded-full text-xs font-bold ${session.status === 'CONNECTED' ? 'bg-green-100 text-green-700' :
                                session.status === 'STOPPED' ? 'bg-red-100 text-red-700' :
                                    'bg-yellow-100 text-yellow-700'
                                }`}>
                                {session.status}
                            </div>
                        </CardTitle>
                        <CardDescription>
                            {session.status === "UNKNOWN"
                                ? "O estado de execução não está disponível no modo controlado."
                                : "Status de conexão em tempo real e tempo de atividade."}
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                        <div className="grid grid-cols-2 gap-4">
                            <div className="p-4 bg-gray-50 rounded-lg">
                                <span className="text-sm text-gray-500 block">Tempo de atividade</span>
                                <span className="text-xl font-mono font-medium">{formatUptime(uptime)}</span>
                            </div>
                            <div className="p-4 bg-gray-50 rounded-lg">
                                <span className="text-sm text-gray-500 block">Conectado como</span>
                                <span className="text-lg font-medium truncate">
                                    {isTf02TestSession
                                        ? session.status === "CONNECTED" && session.me ? "Conta de teste autorizada" : "-"
                                        : session.me?.name || session.me?.id || "-"}
                                </span>
                            </div>
                        </div>

                        {/* System Resource Extension */}
                        {!isTf02TestSession && session.status === 'CONNECTED' && systemMetrics && (
                            <div className="mt-4 pt-4 border-t">
                                <h4 className="text-sm font-semibold mb-3 flex items-center gap-2"><Activity className="h-4 w-4" /> Saúde do sistema</h4>
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                    <div className="bg-slate-50 p-3 rounded border text-center relative overflow-hidden">
                                        <Wifi className="h-4 w-4 text-slate-400 absolute top-2 right-2" />
                                        <div className="text-xs text-slate-500">Estado do ping</div>
                                        <div className="font-bold text-green-600 mt-1">{systemMetrics.ping}</div>
                                    </div>
                                    <div className="bg-slate-50 p-3 rounded border text-center">
                                        <div className="text-xs text-slate-500">Contatos no store</div>
                                        <div className="font-bold text-slate-700 mt-1">{systemMetrics.store?.contacts || 0}</div>
                                    </div>
                                    <div className="bg-slate-50 p-3 rounded border text-center">
                                        <div className="text-xs text-slate-500">Conversas no store</div>
                                        <div className="font-bold text-slate-700 mt-1">{systemMetrics.store?.chats || 0}</div>
                                    </div>
                                    <div className="bg-slate-50 p-3 rounded border text-center relative">
                                        <MemoryStick className="h-4 w-4 text-slate-400 absolute top-2 right-2 opacity-50" />
                                        <div className="text-xs text-slate-500">Mensagens no store</div>
                                        <div className="font-bold text-slate-700 mt-1">{systemMetrics.store?.messages || 0}</div>
                                    </div>
                                </div>
                            </div>
                        )}

                        {qrCode && (
                            <div className="flex flex-col items-center justify-center p-6 border-2 border-dashed rounded-lg bg-white relative group">
                                <QRCodeSVG value={qrCode} size={256} />
                                <p className="mt-4 text-sm text-gray-500 animate-pulse">
                                    {isTf02TestSession ? "Escaneie com a conta de teste aprovada" : "Escaneie com o WhatsApp para conectar"}
                                </p>

                                {!isTf02TestSession && <div className="mt-6 pt-6 border-t w-full">
                                    <div className="flex flex-col items-center gap-3">
                                        <div className="text-xs text-muted-foreground uppercase tracking-wider font-semibold">Ou vincule com o número de telefone</div>
                                        <div className="flex flex-col w-full max-w-sm gap-2 mt-1">
                                            <div className="flex gap-2">
                                                <Input
                                                    placeholder="628123456789"
                                                    value={phoneNumber}
                                                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPhoneNumber(e.target.value)}
                                                    className="font-mono"
                                                />
                                                <Button onClick={handlePairingRequest} disabled={isPairing || !phoneNumber}>
                                                    Vincular
                                                </Button>
                                            </div>
                                            <p className="text-[10px] text-muted-foreground text-center">Use o código do país sem + ou espaços (ex.: 628123456789)</p>
                                        </div>
                                        {pairingCode && (
                                            <div className="mt-4 p-4 bg-slate-900 rounded-lg w-full max-w-[320px] text-center border-2 border-slate-700 shadow-xl relative group/code">
                                                <div className="text-[10px] text-slate-400 uppercase tracking-[0.2em] mb-2 font-semibold">Seu código de pareamento</div>
                                                <div
                                                    className="text-3xl font-mono font-bold text-white tracking-[0.3em] flex justify-center cursor-pointer hover:text-blue-400 transition-colors py-2"
                                                    onClick={() => copyToClipboard(pairingCode)}
                                                    title="Clique para copiar"
                                                >
                                                    {pairingCode.toUpperCase().replace('-', '').split('').map((char, i) => (
                                                        <span key={i} className="flex items-center">
                                                            {char}
                                                            {i === 3 && <span className="mx-2 text-slate-600 opacity-50">-</span>}
                                                        </span>
                                                    ))}
                                                </div>
                                                <Button
                                                    size="icon"
                                                    variant="ghost"
                                                    className="absolute top-2 right-2 h-7 w-7 text-slate-500 hover:text-white"
                                                    onClick={() => copyToClipboard(pairingCode)}
                                                >
                                                    <Copy className="h-3.5 w-3.5" />
                                                </Button>
                                                <div className="text-[9px] text-slate-500 mt-2 italic">Digite este código no seu telefone</div>
                                            </div>
                                        )}
                                    </div>
                                </div>}
                            </div>
                        )}
                    </CardContent>
                </Card>

                {/* Actions Panel */}
                <Card>
                    <CardHeader>
                        <CardTitle>Controles</CardTitle>
                        <CardDescription>Gerencie a sessão ativa.</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                        <Button
                            variant="outline"
                            className="w-full justify-start text-green-600 hover:text-green-700 hover:bg-green-50"
                            onClick={() => performAction('start')}
                            disabled={session.status === 'UNKNOWN' || session.status === 'CONNECTED' || session.status === 'SCAN_QR'}
                        >
                            <Play className="mr-2 h-4 w-4" /> Iniciar sessão
                        </Button>

                        {!isTf02TestSession && <Button
                            variant="outline"
                            className="w-full justify-start text-orange-600 hover:text-orange-700 hover:bg-orange-50"
                            onClick={() => performAction('restart')}
                            disabled={!session.hasInstance && session.status !== 'CONNECTED'}
                        >
                            <RotateCcw className="mr-2 h-4 w-4" /> Reiniciar sessão
                        </Button>}

                        <Button
                            variant="outline"
                            className="w-full justify-start text-red-600 hover:text-red-700 hover:bg-red-50"
                            onClick={() => performAction('stop')}
                            disabled={session.status === 'UNKNOWN' || session.status === 'STOPPED'}
                        >
                            <Square className="mr-2 h-4 w-4" /> Parar sessão
                        </Button>

                        {!isTf02TestSession && <div className="border-t my-4 pt-4 space-y-3">
                            <Button
                                variant="outline"
                                className="w-full justify-start"
                                onClick={() => performAction('logout')}
                                disabled={session.status !== 'CONNECTED'}
                            >
                                <LogOut className="mr-2 h-4 w-4" /> Sair
                            </Button>

                            <AlertDialog>
                                <AlertDialogTrigger asChild>
                                    <Button
                                        variant="destructive"
                                        className="w-full justify-start"
                                    >
                                        <Trash2 className="mr-2 h-4 w-4" /> Excluir sessão
                                    </Button>
                                </AlertDialogTrigger>
                                <AlertDialogContent>
                                    <AlertDialogHeader>
                                        <AlertDialogTitle>Tem certeza absoluta?</AlertDialogTitle>
                                        <AlertDialogDescription>
                                            Esta ação não pode ser desfeita. Isso excluirá permanentemente a sessão
                                            e removerá seus dados de conexão do servidor.
                                        </AlertDialogDescription>
                                    </AlertDialogHeader>
                                    <AlertDialogFooter>
                                        <AlertDialogCancel>Cancelar</AlertDialogCancel>
                                        <AlertDialogAction onClick={deleteSession} className="bg-red-600 hover:bg-red-700">
                                            Excluir
                                        </AlertDialogAction>
                                    </AlertDialogFooter>
                                </AlertDialogContent>
                            </AlertDialog>
                        </div>}
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}
