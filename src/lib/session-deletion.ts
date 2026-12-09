/**
 * Shared access grants use of a session, not ownership or deletion rights.
 */
export function canDeleteSession(userId: string, userRole: string, ownerId: string): boolean {
    return userRole === "SUPERADMIN" || userId === ownerId;
}
