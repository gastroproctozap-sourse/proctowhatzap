import type { SocketSetupDependencies } from "../../src/server/socket";
import {
  canViewFixtureConversation,
  fixtureSessionId,
  getFixtureSocketUser,
  getFixtureState,
  getFixtureUserById,
} from "./fixture-store";

export const dashboardBrowserSocketDependencies: SocketSetupDependencies = {
  async authenticate(socket) {
    const user = getFixtureSocketUser(socket);
    return user ? { id: user.id, role: user.role } : null;
  },
  async isSessionOwner(user, sessionId) {
    return sessionId === fixtureSessionId && (user.role === "OWNER" || user.role === "SUPERADMIN");
  },
  async getAttendance(user, sessionId, remoteJid) {
    const state = getFixtureState();
    const fixtureUser = getFixtureUserById(user.id);
    if (
      sessionId !== fixtureSessionId
      || remoteJid !== "12025550123@s.whatsapp.net"
      || !fixtureUser
      || !canViewFixtureConversation(fixtureUser, state)
      || state.attendance.state !== "HUMAN_ACTIVE"
      || state.attendance.assignedUserId !== user.id
    ) {
      return { ok: false };
    }
    return {
      ok: true,
      value: {
        state: state.attendance.state,
        assignedUserId: state.attendance.assignedUserId,
      },
    };
  },
};
