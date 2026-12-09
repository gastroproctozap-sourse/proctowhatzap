# Controlled WhatsApp test mode

TF-02 runs with `WA_AKG_TEST_MODE=true`; do not disable the global test-mode guard. To enable the isolated WhatsApp path for a single non-production process, also provide:

- `WA_AKG_TF02_WHATSAPP_ENABLED=true`
- `WA_AKG_TF02_ACCOUNT_PHONE` with the approved clinic account number
- `WA_AKG_TF02_CONTACT_PHONE` with the approved synthetic patient number

Phone values are normalized to digits and must be 10–15 digits. Supply them through the local process environment, not source control. The feature is unavailable when `NODE_ENV=production` or either number is missing or invalid.

The path is limited to the fixed session IDs `demo-ai-tf02-whatsapp`, `demo-ai-tf02-whatsapp-fresh`, and `demo-ai-tf02-whatsapp-fresh-2`, and one direct contact JID. The authenticated session-creation route preserves existing sessions and creates or reuses only the next unused fresh allowlisted ID; arbitrary IDs remain blocked. Each session has a separate AuthState, and creation refuses an ID with orphaned AuthState rather than reusing or clearing it. In controlled mode, only `demo-ai-tf02-whatsapp-fresh-2` may be started; stop remains available for all three allowlisted test sessions. The path accepts and sends text only, verifies the connected account before marking the session connected, skips history/contact/group synchronization and webhooks, and blocks broadcast, pairing-code, restart, logout, and session-setting operations. Scheduler, heartbeat, and automatic session loading remain disabled by global controlled mode.

With the WhatsApp flag disabled, an authenticated SUPERADMIN can read persisted chats only for `demo-ai-tf02-whatsapp-fresh-2` and the configured contact, after the database, owner, and approved staff-access checks. This read-only view does not start WhatsApp or permit sending, attendance changes, or chat-label changes. A blocked runtime is displayed as `UNKNOWN`, not as a live connection.

Create the session as the authenticated SUPERADMIN, then grant handling access only to the two approved STAFF accounts through the session-access API. Pair only by scanning the displayed QR with the approved clinic account. Stop the session from its controls after the test; do not log out or delete it.
