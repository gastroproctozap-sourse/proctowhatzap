const CLINIC_ACCESS_ROLES = new Set(["OWNER", "STAFF", "SUPERADMIN"]);

export function hasClinicAccess(role: string | undefined): boolean {
  return role !== undefined && CLINIC_ACCESS_ROLES.has(role);
}

export async function authorizeClinicActor(
  userId: string | undefined,
  findCurrentUser: (id: string) => Promise<{ id: string; role: string } | null>,
) {
  if (!userId) return { allowed: false as const, status: 401 as const };

  const user = await findCurrentUser(userId);
  if (!user || user.id !== userId) return { allowed: false as const, status: 401 as const };
  if (!hasClinicAccess(user.role)) return { allowed: false as const, status: 403 as const };

  return { allowed: true as const, user };
}

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function hasValidClinicOrigin(origin: string | null, baseUrl?: string): boolean {
  if (!origin) return false;
  try {
    const requestOrigin = new URL(origin);
    const expected = new URL(baseUrl || "http://localhost:3000");
    if (requestOrigin.origin === expected.origin) return true;
    return requestOrigin.protocol === expected.protocol
      && LOOPBACK_HOSTNAMES.has(requestOrigin.hostname)
      && LOOPBACK_HOSTNAMES.has(expected.hostname)
      && requestOrigin.port === expected.port;
  } catch {
    return false;
  }
}
