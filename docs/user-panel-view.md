# Delegated user panel access

`users.panels.read` allows viewing another active account from Users → Show panel.
`users.panels.write` additionally allows selecting read/write mode. Write implies
read, and read implies users.read. Both permissions require explicit assignment,
including for platform administrators. No existing role preset is expanded.
Assign them through a custom role or the user's permission overrides. The primary
administrator's user access editor exposes these explicit opt-in grants as well.
Existing access changes revoke affected sessions and require signing in again.

The panel uses the target account's identity, full effective permissions, saved
board, chart factors and saved native layouts. It does not duplicate their data.
Read-only sessions retain the target's read access while rejecting business
mutations at the global server guard. The UI also disables editing. Navigation,
exports, television keepalive, and transient forecast calculations are allowed;
the latter reproduce saved custom factor combinations without updating personal
forecast history, including after server restarts. These jobs are marked
`display_only` in the gold job store. Native layout autosave and chat read receipts
are disabled in read-only mode. Shared source/display caches may still warm.

A separate session references the original session with a cascading foreign key;
the target's real sessions remain independent. The original credential is kept
only in a HttpOnly, SameSite=Lax cookie (`__Host-` and Secure in production).
Every request rechecks the original session and its current panel permissions.
Revoked panel sessions cannot revive. Stopping the view restores the same original
session, even if the target session was revoked. Nested views are forbidden.
Logout signs out the original session and its children. The original session's
expiry bounds delegated sessions; their lifetime is initially at most one hour.

The current browser session changes across tabs. A persistent banner identifies
the target, observer and mode and offers Return to my panel. Cross-tab broadcasts
reload other tabs. Mutations also require an exact `X-Panel-Context` session ID,
preventing stale tabs from editing the wrong account during either transition.
This ID is not a credential. The original Origin/CSRF checks remain required.

Start/stop and delegated mutation requests are audited under the original actor,
with the target, mode, route and response status. Existing domain audit events also
retain this attribution. Request bodies and credentials are not included.

Validation: `npm run build`, `node --test test/panel-view.test.mjs`, and
`node test/panel-view-browser.mjs`. The browser test uses an isolated temporary
database, random accounts and Chromium/WebKit at desktop/mobile sizes. Release
captures seed the same isolated fixtures and never grant access to live accounts.
