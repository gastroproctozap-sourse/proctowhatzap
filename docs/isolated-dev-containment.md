# Isolated development mode: blocked

`WA_AKG_ISOLATED_DEV_MODE=true` is a safety interlock, **not an
operational WhatsApp isolation mode**. It blocks WhatsApp session loading,
starting and restarting, including direct instance initialization, before
database or Baileys access. It also disables the scheduler even if
`WA_AKG_SCHEDULER_ENABLED=true`. Do not use it to run a real WhatsApp test.

Session registration and management do not start a socket. New sessions are
created stopped, and a session ID with existing authentication state is
rejected. If recipient configuration is missing or invalid, registration is
still allowed but AI and the bot start disabled with an empty allowlist.
Stopped sessions are also excluded from automatic loading outside this mode.

The connection interlock rejects production and requires distinct, valid
`WA_AKG_TF02_ACCOUNT_PHONE` and `WA_AKG_TF02_CONTACT_PHONE` values, supplied
in the local environment. Even with valid configuration it fails with
`ISOLATED_DEV_MODE_TRANSPORT_NOT_CONTAINED`. It does not create, delete or
modify sessions or credentials. With the flag unset or exactly `false`, normal
mode is unchanged. Any other value enables the interlock, including when
`WA_AKG_TEST_MODE=true`; TF-02's existing rules remain unchanged otherwise.
The interlock is intended to be set before the process starts: changing the
environment of an already running process does not close an existing socket.
Restricted startup skips automatic session loading, scheduler and heartbeat.

Application content and protocol traffic have different boundaries:

- In isolated mode, application-originated `sendMessage` calls are restricted
  to the configured account and exact contact PN, with text-only content.
  The isolated store rejects other incoming messages before persistence and AI
  processing. Commands, auto-reply and broadcast are disabled.
- Baileys can send protocol receipts and retry messages and synchronize data
  internally; the public `sendMessage` wrapper does not contain these paths.
  This mode does not promise to block such protocol traffic.
- The inbound guard rejects LID-addressed messages and PN messages with a
  different alternate LID, including potentially legitimate messages from the
  allowed contact. It does not independently establish a PN/LID association.
- Baileys stores PN/LID mappings before application message listeners and
  uses mappings and device information during encryption and sending. The
  application has not verified that these internal mappings and device
  results always resolve to the authorized recipient. A PN check at the public
  send boundary alone does not establish that property.

The interlock remains closed until the content recipient and inbound identity
boundaries are independently verified, including alternate identities and
Baileys' internal recipient resolution. The user's acceptance of protocol
traffic does not by itself establish these content guarantees. No live
connection or database test is implied by the offline tests.
