# Chart on Pole (Iran)

Routine releases now use [GitHub Actions](../docs/github-actions.md). Prepare
mobile screenshots locally, commit/push the paired repositories and verify the
automatic run. The manual procedures below remain for initial setup/diagnosis.

Pole is the intended host. Start from an authenticated saved Termius session.
Mirror support does not fix SSH transport failures. This procedure alone is not
evidence that a pull, build, deployment or live verification has succeeded.

## Trust and credentials

Keep known-host verification for SSH, normal TLS hostname/certificate verification,
APT signatures/valid-until checks, committed npm SRI values and pip SHA-256 checks.
Do not add an insecure registry, disable npm strict SSL, add pip trusted-host,
accept unsigned APT packages, or use curl's insecure mode. Do not fetch a new SSH
host key and automatically trust it; verify it through an independent authorized
channel. Existing authorized keys remain in use.

Mirror operators publish these candidate endpoints:

- Arvan Docker: https://www.arvancloud.ir/fa/dev/docker
- Arvan Linux archives: https://www.arvancloud.ir/en/dev/linux-repository
- Runflare npm: https://docs.runflare.com/mirror/npm-mirror/
- Runflare PyPI: https://docs.runflare.com/mirror/pypi-mirror/

Some provider examples weaken verification. **Those flags are deliberately not
used here.** Candidates must pass tests from Pole. Image digests in
`image-digests.json` were obtained over verified HTTPS from the official Docker Hub
API; mirrors must return those exact digests. Pins require reviewed updates if an
artifact disappears; do not silently replace a failed pinned pull with a tag.
Docker content digests are not publisher signatures. Retain any existing image
signature/admission policy on Pole; do not disable it to make a pull pass.

No local `.env`, SQLite database, session, Vault file or bootstrap-password file is
shipped in either build context. **The weak local `mhp` password must never be
copied, tested against production, used as an environment variable or baked into
an image.** Initialize production separately with fresh random secrets. Preserve
any existing production volume and authorized users; never overwrite it with
local development storage.

## Select and verify mirrors on Pole

The supplied profile changes only this deployment's image/build inputs. It does
not overwrite `/etc/docker/daemon.json`, restart Docker, or affect other sites.

```sh
# In the backend checkout, with the frontend checked out beside it as ../front:
cp deploy/iran.env.example deploy/iran.env
# Save the verified architecture-specific digest after all checks pass:
python3 tools/verify-pole-mirrors.py --env-file deploy/iran.env --write-platform-env
# Add --edge only if the optional container Nginx/Certbot setup will be used.
```

This preflight rejects insecure/unknown mirror URLs and insecure Docker registry
settings, pulls the upstream-pinned Node image, checks RepoDigests, runs APT update
inside the Debian image with its original Signed-By keyring, and downloads npm and
Python artifacts against committed hashes. Each stage fails closed. It does not
alter running applications or deploy Chart. Python 3/pip and Docker must already
be installed through trusted OS/vendor sources. `--packages-only` explicitly
skips Docker/APT verification and **is not a full preflight**.

A platform is accepted only when its manifest belongs to the exact upstream-pinned
image index. This handles mirrors that cannot serve all OCI attestation manifests;
it does not disable any signature policy or replace a pin with an unverified tag.
Docker Buildx is required. The slim-image APT bootstrap uses Node's embedded Mozilla
CA roots until the signed OS CA package is installed, and treats every failed index
download as an error. Existing OS CA bundles and Debian Signed-By keys are preserved.

A successful check on a workstation is not evidence about reachability from Pole.
If a mirror fails, use a reachable HTTPS official source or another explicitly
reviewed provider and retain integrity checks; do not bypass verification.
The mirror profile is ignored by Git. It contains no credentials.

## Build and launch the expected commits

Only proceed after authorized SSH access and the target-side preflight succeed.
Fetch both repositories through verified SSH/TLS; preserve uncommitted server
work instead of resetting it. Verify the desired branch and commit in each clean
checkout first. Do not dump `.env`, container environments or private keys.

```sh
npm run init  # creates fresh server-local configuration; never copy local .env
export BACKEND_COMMIT="$(git rev-parse HEAD)"
export FRONTEND_COMMIT="$(git -C ../front rev-parse HEAD)"
docker compose --env-file .env --env-file deploy/iran.env config --quiet
docker compose --env-file .env --env-file deploy/iran.env build --pull backend front
docker compose --env-file .env --env-file deploy/iran.env up -d backend front
```

Backend SQLite builds from source using the Node image's bundled headers; it does
not require GitHub binary/header downloads. Chromium is installed from Debian's
signed repositories, with a non-root browser startup check during image build.
Python wheels are pinned and required to match the committed hash. `npm ci` keeps
the committed versions/integrities with strict SSL enabled. No registry setting
changes are applied globally. Both images record their source commit as an OCI
revision label. The public backend health response and frontend `/version.json`
identify the actual built revisions without exposing configuration or secrets.

Review the server's existing Nginx/Certbot before applying this site's configs.
Use `host-gold-http.conf` as an ACME-only/HTTPS-redirect bootstrap gate on an existing host Nginx. Issue the certificate with the webroot method, then install `host-gold-https.conf` for this site and test/reload Nginx. Use the optional edge profile
only if ports 80/443 are free. The owner manages DNS. HTTPS health is not verified
until the certificate matches `gold.darvishipioneers.com` and the domain actually
routes to this release. Never accept a certificate warning as a health check.

## Ports and administrator setup

- Nest has **no published host port**; port 3401 stays on the Compose network.
- Next binds only `127.0.0.1:3100` on the host. Do not expose ports 3000/3100 publicly.
- Only Nginx HTTP/HTTPS (80/443) should be public for Chart. SSH access remains
  subject to the host's existing authorized administrative network policy.
- Both application containers run as `node`, with all capabilities dropped and
  `no-new-privileges`. Source data/storage permissions and the volume are retained.
- Production cookies are Secure/HttpOnly/SameSite with the host-only prefix. The
  HTTPS origin check, backend AuthGuard, administrator RBAC, rate limits, audit
  trail and session-revocation checks remain enabled.

On an empty production database, explicitly provision a fresh strong administrator:

```sh
docker compose exec -e ADMIN_USERNAME=mhp backend npm run setup:generated
```

The command generates a random 35-character password in the container, saves it
privately in the production data volume with mode 0600 and prints only its path.
It refuses to overwrite an existing account or credentials file. Retrieve/use it
only through an authorized private channel; never paste it into command arguments,
URLs, Git, screenshots or logs. If a production administrator already exists,
preserve it and use authorized credentials; do not silently reset it.

## Verify after deployment

For software updates, use the integrated visual release pipeline in
[`docs/software-releases.md`](../docs/software-releases.md). From a clean checkout,
`npm run deploy:release -- --bundle /private/path/release.json` runs the mirror,
build, health and commit checks below and publishes the permission-controlled
mobile changelog only after they pass. Without `--bundle` it automatically runs
isolated mobile capture first. It creates no backups and preserves existing data.

```sh
git fetch origin main
git -C ../front fetch origin main
python3 tools/verify-live-deployment.py --url https://gold.darvishipioneers.com
```

The verifier checks clean source commits against fetched `origin/main`, running
image IDs/revision labels, non-root/privilege restrictions, private port bindings,
verified public HTTPS health, public frontend/backend revisions, and HTTP 401 on
private APIs without a session. It refuses redirects/certificate bypasses.
This scope does not claim authenticated RBAC has been exercised.

Additionally, use strong authorized **production** test credentials to confirm:
admin login and management work; an ordinary user's admin requests receive 403;
private data require authentication; revoking a display session prevents renewal
and exits the TV display; logout makes the prior token unusable. Keep credentials
and cookies in memory/private storage, never in command arguments or logs. Do not
reuse the weak local account for these checks.

Report separately: repository pushes and exact SHAs; verified target-side pulls
and build; running image/revision evidence; HTTPS health and access-control tests;
any remaining unavailable/stale upstream data. An artifact, local test, Compose
parse or SSH connection alone is not deployment proof.
