import { getAuthenticatedUser, isAdmin } from "@/lib/api-auth";

export type KnowledgeActor = {
  id: string;
  role: string;
};

type KnowledgeUserLookup = () => Promise<KnowledgeActor | null>;

export async function resolveKnowledgeActor(
  lookup: KnowledgeUserLookup = getAuthenticatedUser,
) {
  try {
    const user = await lookup();
    if (!user?.id) return { allowed: false as const, status: 401 as const };
    return { allowed: true as const, user };
  } catch {
    return { allowed: false as const, status: 503 as const };
  }
}

export function canManageKnowledge(actor: KnowledgeActor): boolean {
  return isAdmin(actor.role);
}
