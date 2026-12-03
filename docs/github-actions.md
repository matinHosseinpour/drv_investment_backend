# Automatic Chart deployments from both GitHub repositories

Every push to `main` runs CI. After validation, the GitHub-hosted deployment job
connects to Pole with a dedicated forced-command SSH identity. Both repositories
use the same protocol; a server-side lock serializes them across repositories.
No self-hosted GitHub runner, public webhook, new listening port, backup service,
production password, cross-repository PAT, or personal SSH key is required.

## Normal updates

1. Implement and test the intended changes in the sibling repositories. Update
   `backend/releases/next.json` with the new unique version, prior paired source
   commits, accurate Persian notes and all affected areas.
2. From `backend`, run `npm run release:stage`. It captures the actual mobile UI
   in an isolated temporary database. It writes the PNGs and `current.json` to
   **the private frontend repository**, under `releases/mobile/`.
3. Review the pictures and notes, then commit and push the intended files in both
   repositories. No manual SSH/Termius deployment is needed for routine releases.

The source fingerprint includes source paths, executable bits and file contents,
including new/deleted intended files, while excluding the mobile release assets
themselves. Thus it can be prepared before committing without a commit-hash cycle.
The server checks fingerprints against both final clean Git checkouts. A source
edit after capture requires recapture. Artifact files are never accepted as code
or credentials. Screenshot paths cannot escape their private source directory.
The final release bundle receives the actual deployed commit pair on Pole.

When changes touch both repositories, push them together. The first job waits
briefly for the matching counterpart. A stale/missing photo package blocks the
release before restart; it never silently publishes screenshots from other code.
A superseded job exits without deploying an obsolete commit. Identical completed
deployments are idempotent and recheck live health.

## What happens automatically

- GitHub Actions uses pinned official actions, a read-only `GITHUB_TOKEN`, main-only
  push/manual events, CI prerequisites, encrypted repository secrets and a
  deployment enable flag. There are no PR-triggered production jobs.
- The SSH client retains normal TLS/SSH verification and requires the previously
  authenticated Pole Ed25519 host key. It never uses `ssh-keyscan` as trust,
  `StrictHostKeyChecking=no`, `accept-new`, a public runner with a private-network
  bypass, or a token in a URL. Key files exist only in the runner's private
  temporary directory, with mode 0600, and are deleted on exit.
- The locked server gateway accepts only `chart-deploy front|backend SHA RUN_ID`
  or the read-only `chart-status` command. It fetches both known main branches,
  refuses dirty/diverged checkouts, and uses the existing authorized repository
  credentials without printing them. If Pole lacks access to the private frontend,
  provision a dedicated read-only GitHub deploy key on Pole, registered only for
  that repository. Pin GitHub host keys from its official HTTPS metadata and
  retain strict host-key checking. Never copy a personal PAT to the server.
- Pole runs the verified Iranian mirror preflight, Docker builds and both test
  suites. Node/npm are not needed on the host. Existing configuration, users,
  persistent volumes, Nginx, TLS, auth/RBAC and private bindings are preserved.
- Before restart it validates staged mobile pictures, hashes, destinations,
  coverage, notes and the exact code pair in the newly built backend image.
- After restart it verifies public HTTPS, health, both running image revisions,
  unauthorized requests, plus actual HTTPS login, restricted-user denials and
  logout/revocation. The authentication probe creates and removes a random,
  short-lived viewer account; its credentials and cookies stay in memory.
- Only a healthy verified release is published to the changelog. On activation
  failure, the gateway attempts to restart the prior existing images. This uses
  their current local IDs; it creates no data or image backups. A failed release
  remains failed in Actions and is not recorded as successful.

Build output and credential-bearing subprocess errors are not reflected into
GitHub logs. The gateway reports sanitized stage/error identifiers and commit
IDs. `/var/lib/chart-actions/state.json` contains the last successful pair, not a
backup or a secret. SSH transport failure is reported separately from mirror,
build, verification and publication failure.

## One-time bootstrap

The administrator reviews and installs `deploy/install_actions.py` from the saved,
authenticated Pole shell. It provisions the locked `chart-deploy` system account,
a restricted authorized key, root-owned gateway/configuration, and one narrowly
specified sudo command. It does not modify existing authorized keys, open ports,
disable protections, create backups, or change other applications.

The GitHub repository secrets in **each** repository are:

```
CHART_SSH_HOST
CHART_SSH_PORT
CHART_SSH_USER              # chart-deploy
CHART_SSH_KEY               # dedicated forced-command key, never a personal key
CHART_SSH_KNOWN_HOSTS        # pinned through the authenticated saved Pole session
```

Set repository variable `CHART_DEPLOY_ENABLED=true` only after a successful
`chart-status` probe of the restricted identity. Use the `production` environment
restricted to `main` when the repository plan supports environments; main-only
workflow and server gates remain mandatory. Never paste secrets into chat or
commit them. The initial workflow dispatch is verified in GitHub and on the live
site; pushing YAML by itself is not evidence that automatic deployment works.

Root defaults: `/opt/chart/{front,backend}`, existing Compose project **chart**,
existing private `.env` and `backend/deploy/iran.env`, public origin
`https://gold.darvishipioneers.com`. Preserve the existing Compose project name so
the production data volume cannot accidentally be replaced by an empty one.

The installed root gateway is an operational trust boundary. Changes to that
gateway's protocol require its reviewed one-time upgrade; ordinary application,
model, UI and release-note updates use push-only deployment.
