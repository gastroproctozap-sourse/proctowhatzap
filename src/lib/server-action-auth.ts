import { auth } from "./auth";
import { findAppUserById } from "./users-store";
import { logger } from "./logger";

/**
 * Gets the currently authenticated user from Next Auth without requiring a Request object.
 * Used primarily for Server Actions.
 */
export async function getAuthenticatedUserForAction() {
    try {
        const session = await auth();
        
        if (session?.user?.id) {
            // Fetch full user data including role to ensure it's up to date
            const user = await findAppUserById(session.user.id);

            if (user) {
                return { id: user.id, email: user.email, name: user.name, role: user.role };
            }
        }
        return null;
    } catch (error) {
        logger.error("Auth", "Error getting authenticated user for action:", error);
        return null;
    }
}
