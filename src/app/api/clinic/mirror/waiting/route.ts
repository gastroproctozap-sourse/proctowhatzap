import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { findAppUserById } from "@/lib/users-store";
import { authorizeClinicActor } from "@/lib/clinic/authorization";
import { prisma } from "@/lib/prisma";
import { attendanceService } from "@/modules/whatsapp/ai/attendance-runtime-service";
import { createResponseJournal } from "@/modules/whatsapp/ai/journal";
import { listActiveHumanReferrals } from "@/modules/whatsapp/ai/human-referral-queue";
import { ChatService, type ChatListItem } from "@/modules/whatsapp/chat.service";
import { isControlledTestMode } from "@/lib/runtime-mode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type WaitingConversation = {
  sessionId: string;
  sessionName: string;
  jid: string;
  phone: string;
  name: string | null;
  notify: string | null;
  lastMessage: { content: string | null; timestamp: string; type: string } | null;
};

// Conversas que pediram atendimento humano e seguem na fila da recepção.
// Fonte: índice human-referrals do ResponseJournal (por sessão WhatsApp),
// o mesmo usado pela lista de Conversas — não passa pelo Supabase.
export async function GET() {
  if (isControlledTestMode()) return NextResponse.json({ items: [] });

  const authSession = await auth();
  let access;
  try {
    access = await authorizeClinicActor(authSession?.user?.id, findAppUserById);
  } catch {
    return NextResponse.json({ error: "Não foi possível validar a autorização atual." }, { status: 503 });
  }
  if (!access.allowed) {
    return NextResponse.json(
      { error: access.status === 401 ? "Entre com seu usuário de atendimento." : "Seu perfil não tem acesso à agenda da clínica." },
      { status: access.status },
    );
  }
  const user = access.user;

  try {
    const isAdmin = user.role === "SUPERADMIN";
    const [owned, shared] = await Promise.all([
      prisma.session.findMany({
        where: isAdmin ? {} : { userId: user.id },
        select: { id: true, sessionId: true, name: true, status: true },
        orderBy: { createdAt: "desc" },
      }),
      isAdmin
        ? Promise.resolve([] as { sessionId: string }[])
        : prisma.sessionAccess.findMany({
            where: { userId: user.id },
            select: { sessionId: true },
          }),
    ]);

    const ownedIds = new Set(owned.map(s => s.id));
    const missingIds = [...new Set(shared.map(a => a.sessionId))].filter(id => !ownedIds.has(id));
    const sharedSessions = missingIds.length
      ? await prisma.session.findMany({
          where: { id: { in: missingIds } },
          select: { id: true, sessionId: true, name: true, status: true },
        })
      : [];
    const sessions = [...owned, ...sharedSessions];

    const journal = createResponseJournal();
    const principal = { userId: user.id, authMethod: "session" as const };
    const items: WaitingConversation[] = [];

    for (const session of sessions) {
      let jids: string[];
      try {
        jids = await listActiveHumanReferrals(journal, attendanceService, principal, session.sessionId);
      } catch {
        continue;
      }
      if (jids.length === 0) continue;

      let chats: ChatListItem[] = [];
      try {
        chats = await ChatService.getChatsList(session.id, 50, undefined, undefined, jids, true);
      } catch {
        // Sem histórico de mensagens o contato ainda entra na lista —
        // o journal garante que houve uma mensagem de handoff.
      }
      const byJid = new Map(chats.map(c => [c.jid, c]));
      for (const jid of jids) {
        const chat = byJid.get(jid);
        items.push({
          sessionId: session.sessionId,
          sessionName: session.name ?? session.sessionId,
          jid,
          phone: jid.split("@")[0] ?? jid,
          name: chat?.name ?? chat?.notify ?? null,
          notify: chat?.notify ?? null,
          lastMessage: chat?.lastMessage ?? null,
        });
      }
    }

    items.sort((a, b) =>
      (b.lastMessage?.timestamp ?? "").localeCompare(a.lastMessage?.timestamp ?? ""),
    );
    return NextResponse.json({ items });
  } catch {
    return NextResponse.json({ error: "Não foi possível consultar as conversas pendentes." }, { status: 500 });
  }
}
