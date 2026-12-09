# Attendance integration

Attendance history mutations require a securely provisioned, dedicated versioned
key. Configure `WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION` and the matching
`WA_AKG_ATTENDANCE_HISTORY_KEY_V<n>` as canonical standard Base64 encoding of at
least 32 random bytes in the deployment secret manager. Do not put these values in
source control or reuse `AUTH_SECRET`. Rotation adds a new version and advances the current version. Retain prior key
material in the secret manager according to the audit retention policy; the
runtime records the version used in each history snapshot and does not re-hash
existing snapshots. If either setting is absent or invalid, mutations fail
closed. No key is generated at runtime.

Shared handlers can read and send only for assigned active conversations in the
attendance-aware chat paths. Unfiltered session socket rooms and broadcast history
remain restricted to session owners and superadmins. Live message updates use
user-scoped conversation rooms, and media is authorized against the current
assignment before serving a file. Label assignments are filtered to visible chats;
global label management remains owner-only. Message mutation requests require an
`Idempotency-Key`.

The active `src/lib/cron.ts` scheduler requires the history-key provider and checks
attendance immediately before transport. HUMAN_ACTIVE conversations and failed
attendance reads release the existing Supabase claim back to PENDING; an unavailable
history key fails the claim before transport. This is not an atomic
attendance/dispatch claim: `PrismaAttendanceRepository` does not yet support the
domain dispatch/schedule persistence contract, and races after the check or
in-flight sends cannot be excluded. Do not treat this integration as production
readiness or migration validation.

Scheduled sending is disabled by default and in controlled test mode. Leave
`WA_AKG_SCHEDULER_ENABLED` unset or `false` until the attendance/dispatch race is
resolved; setting it to `true` explicitly opts in to the unsafe scheduler.
