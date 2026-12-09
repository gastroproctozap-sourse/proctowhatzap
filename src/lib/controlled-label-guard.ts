import { prisma } from "@/lib/prisma";
import { isControlledTestMode, isControlledTf02ReadOnly } from "@/lib/runtime-mode";

export async function isControlledTf02LabelBlocked(sessionId: string): Promise<boolean> {
    if (!isControlledTestMode()) return false;
    if (isControlledTf02ReadOnly(sessionId)) return true;
    const session = await prisma.session.findUnique({
        where: { sessionId },
        select: { sessionId: true },
    });
    return isControlledTf02ReadOnly(session?.sessionId);
}
