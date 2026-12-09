import { findAppUserById } from "./users-store";

export type LiveSessionUser = { id: string };
export type LiveSessionUserLookup = (id: string) => Promise<LiveSessionUser | null>;

export async function resolveLiveSessionUser(
  id: string,
  lookup: LiveSessionUserLookup,
): Promise<LiveSessionUser | null> {
  if (!id) return null;
  try {
    const user = await lookup(id);
    return user?.id === id ? user : null;
  } catch {
    return null;
  }
}

export function getLiveSessionUser(id: string): Promise<LiveSessionUser | null> {
  return resolveLiveSessionUser(id, userId => findAppUserById(userId));
}
