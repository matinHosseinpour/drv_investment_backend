# Permission-controlled visual software releases

Routine pushes now use [GitHub Actions](github-actions.md) and locally staged
mobile pictures (`npm run release:stage`). The clean-bundle/manual deployment
commands below remain diagnostic tools, not the normal update procedure.

`changes.read` enables **More → Software changes** (`/changes`). It is a new,
independent permission: existing custom roles, analyst roles and users are not
silently upgraded. Assign it through an existing role or a per-user allow/deny
override in user administration. Existing revision checks and session revocation
apply. Administrators have it by default. Software releases are separate from
the administrative audit trail and from source-data/model refreshes.

The authenticated JSON and PNG routes enforce this permission on every request.
Each change also requires the permissions of its destination. For example,
administrative screenshots require both user and role reading, while factor
screenshots require factor reading. Hidden destinations do not leak through PNG
URLs. A release with no visible changes is omitted for that reader. Screenshots
are private SQLite blobs in the persistent data volume, not public frontend
assets or a shared image CDN. No browser cookies or production accounts are
included in release artifacts.

## The release pipeline

1. Update `releases/next.json` with a unique version, Persian title, concise
   user-facing summaries and the previous front/backend release commits.
   `engine/release-targets.json` is the fixed destination/permission/selector
   catalogue. Register a new area here when introducing a new screen. Do not
   place arbitrary URLs, selectors or private information in release notes.
2. The capture tool compares both checkouts with those base commits. The coverage
   engine maps changed files to affected screens. Unmapped product code blocks
   preparation; notes and a mobile screenshot are required for every affected
   area. A reviewed `coverageOverrides` entry may narrow a shared component's
   mapping when, for example, only its navigation changed. Include each exact
   repo/path and target; never use an empty mapping to suppress coverage.
3. Before committing, run `npm run release:prepare -- --preview`. This captures
   the working tree for QA, but labels the bundle as a preview. Neither publish
   nor deploy accepts preview bundles. Capture uses an isolated temporary SQLite
   store, the repository's real, visibly archived seed dataset, disabled
   collectors and a random test account held only in memory. It never uses the
   developer's or production users' database. Mobile screenshots are 390×844 CSS
   pixels; desktop/full-page screenshots are not release screenshots. The tool
   waits for screen readiness, fonts, selected areas and plotted chart data.
4. Validate and push the intended files in **both** repositories. From clean
   checkouts at the exact intended commits, run:

   ```sh
   npm run release:prepare -- --out artifacts/release.json
   ```

   The ignored bundle contains both exact commits, base commits, file-to-area
   coverage, notes, mobile PNG dimensions and SHA-256 integrity values. Output is
   written atomically with mode 0600. Rebuilds must leave both checkouts clean.
   Node, installed dependencies, the Python environment and Chromium must be
   available; `BROWSER_EXECUTABLE_PATH` can select an installed trusted browser.
   The preview binds only loopback ports 3315/3415 and stops its child processes
   and removes the temporary database even after capture failures. Busy ports
   are errors, never a reason to attach to an unrelated service.
5. On **Pole**, through the saved authorized Termius session, fetch/check out
   these commits in the existing sibling `front` / `backend` directories. Retain
   private production configuration, storage and users. Transfer only the
   prepared release bundle to a private ignored path, then run:

   ```sh
   npm run deploy:release -- --bundle /private/path/release.json
   ```

   Alternatively, with the capture prerequisites installed on the deployment
   machine, `npm run deploy:release` prepares mobile screenshots itself first.
   It never uses a dirty checkout or a preview artifact.

The deployment command verifies both HEADs against `origin/main`, the committed
notes and file coverage, then runs the existing Iranian mirror preflight without
weakening TLS, signatures, npm integrity, pip hashes or SSH host-key verification.
It builds the revision-labelled images, starts the two services, and runs the
HTTPS/live-health/image/unauthenticated-access verifier. It does not create
backups, expose new ports, reset accounts or change Nginx.

Only after those checks pass does it stream the prepared bundle over private
standard input into `publish-release.cjs`, running as the existing non-root
container user. It never writes a root-owned temporary bundle or puts image
contents in command arguments or logs. The publisher independently checks the running backend
health revision and frontend `/version.json` commit against the bundle before
inserting the release and all images in one transaction. Repeating the identical
bundle is harmless; changing an already published version fails. Failed builds,
failed health checks, mismatched commits, missing coverage, preview bundles and
invalid images never create a release. No temporary container bundle is created.

There is deliberately no web endpoint for uploading or publishing releases.
Published history survives container replacement and rollback; a rollback does
not invent a new release. Authenticated production login/RBAC verification still
uses separately authorized strong production test credentials as described in
`deploy/POLE.md`; the automated unauthenticated verifier does not claim that
scope. Never copy a weak local password or log credentials to obtain it.

## Checks

```sh
npm run build
npm run test:releases
npm run release:prepare -- --preview --out artifacts/changelog-preview.json
npm run test:releases:browser
```

Browser QA uses another isolated database. It covers the actual generated mobile
images, 320/390 px layouts, light/dark themes, WebKit, the More menu for scoped
and full workspaces, enlarged images, exact destination scrolling, denial states
and direct private-image requests. Generated QA screenshots stay in ignored
`artifacts/`. Their entries are test-only and never enter production history.

Application update versions use strict `MAJOR.MINOR.PATCH`, beginning with `1.1.0`.
Bump `front/src/lib/app-version.json` and `backend/releases/next.json` together.
The staging tool verifies this pair. Existing date-based historical versions stay
readable. `/app-version.json` exposes only the application version; `/version.json`
remains the deployment commit contract. The service worker imports its version
from `/pwa-version.js`, so a new application version changes the worker lifecycle.
The application shows an in-app update notice, never requests push permission,
and reloads only when the user presses Update. Capture simulates the next patch's
public version metadata in an isolated anonymous browser to document that notice.
