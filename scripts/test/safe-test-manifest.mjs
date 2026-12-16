export const safeTestGroups = {
  local: [
    "scripts/test/containment.test.mjs",
    "scripts/test/controlled-runtime.test.mjs",
    "scripts/test/isolated-dev-containment.test.mjs",
    "scripts/test/isolated-content.test.mjs",
    "scripts/test/chat-window-key.test.mjs",
    "scripts/test/chat-jid-navigation.test.mjs",
    "scripts/test/next-router-convention.test.mjs",
    "scripts/test/next-server-bootstrap.test.mjs",
    "scripts/test/auth-config-origin.test.ts",
    "scripts/test/scheduler-time.test.ts",
    "scripts/test/scheduler-timezone.test.ts",
    "scripts/setup-test-user.test.ts",
    "scripts/server/binding.test.ts",
    "scripts/test/session-deletion-authorization.test.ts",
    "scripts/whatsapp/auth-state-session-guard.test.mjs",
    "scripts/admin/user-administration.test.ts",
    "scripts/auth/live-session-user.test.ts",
    "scripts/server/socket-authorization.test.ts",
    "scripts/clinic/authorization.test.ts",
    "scripts/clinic/patient-authorization.test.ts",
    "scripts/whatsapp/controlled-test-readiness.test.ts",
  ],
  simulated: [
    "scripts/test/scheduler-deletion-authorization.test.mjs",
    "scripts/test/webhook-transport.test.ts",
    "scripts/test/session-security.test.cjs",
    "scripts/test/stop-session-races.test.cjs",
    "scripts/test/tf02-controlled-read.test.cjs",
    "scripts/test/chat-exact-read.test.cjs",
    "scripts/test/session-mutation-authorization.test.mjs",
    "scripts/test/swagger-authorization.test.mjs",
    "scripts/clinic/identification.test.ts",
    "scripts/clinic/agenda-store.test.ts",
    "scripts/clinic/flow-state-store.test.ts",
    "scripts/clinic/consultation-flow.test.ts",
    "scripts/clinic/conversation-style.test.ts",
    "scripts/clinic/attend-style.test.ts",
    "scripts/clinic/exam-agenda.test.ts",
    "scripts/clinic/exam-flow-routing.test.ts",
    "scripts/clinic/exam-schedule-context.test.ts",
    "scripts/clinic/exam-pagination.test.ts",
    "scripts/clinic/institutional-presentation.test.ts",
    "scripts/clinic/menu-hint-footer.test.ts",
    "scripts/clinic/exit-command-loop.test.ts",
    "scripts/clinic/catalog-modality.test.ts",
    "scripts/clinic/sync-plan.test.ts",
    "scripts/clinic/confirmation-service.test.ts",
    "scripts/clinic/campaign-service.test.ts",
    "scripts/clinic/intent-engine.test.ts",
    "scripts/clinic/conversation-memory.test.ts",
    "scripts/supabase/knowledge-authorization.test.ts",
    "scripts/supabase/storage.test.ts",
    "scripts/supabase/scheduled-message-state.test.ts",
    "scripts/llm/service.test.ts",
    "scripts/llm/rag-grounding.test.ts",
    "scripts/whatsapp/attendance-domain.test.ts",
    "scripts/whatsapp/attendance-service.test.ts",
    "scripts/whatsapp/human-referral-queue.test.ts",
    "scripts/whatsapp/attendance-history-key.test.ts",
    "scripts/whatsapp/synthetic-attendance-journal.test.ts",
    "scripts/whatsapp/attendance-fixture-action.test.ts",
    "scripts/whatsapp/attendance-finalization.test.ts",
    "scripts/whatsapp/attendance-socket.test.ts",
    "scripts/whatsapp/attendance-intro.test.ts",
    "scripts/whatsapp/coordinator.test.ts",
    "scripts/whatsapp/manual-send.test.ts",
    "scripts/whatsapp/attendance.test.ts",
    "scripts/whatsapp/media-security.test.ts",
    "scripts/whatsapp/chat-list-state.test.ts",
  ],
};

export const safeTests = Object.values(safeTestGroups).flat();

export const integrationTests = {
  "clinic-identification-sql": {
    file: "scripts/clinic/identification-sql.test.cjs",
    description: "Local SQL Server WhatzapClinicDemo read-only integration.",
    writesPersistentData: false,
  },
  "clinic-identification-api": {
    file: "scripts/clinic/identification-api.test.cjs",
    description: "HTTP, OpenAI, and Supabase integration with persistent test fixtures.",
    writesPersistentData: true,
  },
  "supabase-database": {
    file: "scripts/supabase/database.test.sql",
    description: "Supabase integration test that writes fictitious conversations and documents.",
    writesPersistentData: true,
    manual: true,
  },
};

export function integrationAuthorizationError(name, env) {
  const test = integrationTests[name];
  if (!test) return `Unknown integration test "${name}". Choose an explicitly listed test.`;
  if (env.WA_AKG_ALLOW_INTEGRATION_TESTS !== "true") {
    return `${name} requires WA_AKG_ALLOW_INTEGRATION_TESTS=true. ${test.description}`;
  }
  if (test.writesPersistentData && env.WA_AKG_ALLOW_PERSISTENT_TEST_WRITES !== "true") {
    return `${name} requires WA_AKG_ALLOW_PERSISTENT_TEST_WRITES=true. ${test.description}`;
  }
  return null;
}
