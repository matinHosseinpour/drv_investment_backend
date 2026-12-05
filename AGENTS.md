# Chart software releases

- Routine deployment is now GitHub Actions on pushes to `main` in either repo.
  Read `docs/github-actions.md`. Prepare notes and run `npm run release:stage`
  locally before committing; include its PNGs/metadata only in the PRIVATE front
  repository. After capture, any source edit requires recapture. Push intended
  commits and verify the Actions run, live paired commits, HTTPS and auth checks.
- Never open Termius for routine updates when Actions is active. The server
  handles builds through verified Iranian mirrors. No backup system is enabled.
  Do not silently enable one. Respect deployment locks and paired-source fences.

- Every user-visible software update must update `releases/next.json` with a
  unique version, accurate Persian summaries, the prior paired release commits
  and every changed UI area. Data refreshes are not software releases.
- Use `tools/capture-release.mjs` for **mobile-only** screenshots of the changed
  areas. Register stable destinations and their minimum permissions in
  `engine/release-targets.json`. Review file coverage; do not silently omit an
  unmapped change. Do not capture production accounts or private conversations.
- Run preview capture and release/browser tests before committing. Preview
  bundles must never be published. After committing both repositories, prepare
  the clean, exact-commit bundle. Artifacts, credentials and databases stay out
  of Git and logs.
- When deployment is authorized, use `npm run deploy:release` (automatic capture)
  or pass the already prepared exact-commit `--bundle`. This integrates mobile
  screenshots, verified Pole mirrors, builds, live checks and atomic publication.
  Never publish release notes before health and deployed commits are verified.
- Preserve existing user access. `changes.read` is separately assignable;
  protected screenshots and navigation also require their destination grants.
  Never grant users new permissions to make a capture or deep link succeed.
- Follow `deploy/POLE.md` and `docs/software-releases.md`; retain TLS, signatures,
  host-key checks, production secrets, private port bindings and authentication.
- Distinguish tests, pushes, prepared bundles and actual deployment. A request to
  implement/push without deploying must stop before any production mutation.

## User standing delivery instruction

- The user re-enabled deployment on 2026-12-05 and explicitly requested the same native TradingView runtime used locally on Pole. Complete implementation, local validation, paired pushes and verified deployment. Package the pinned runtime and all lazy assets before building; verify actual plotted data after activation.
- Keep `CHART_DEPLOY_ENABLED=false` in both repositories until the restricted Actions identity is verified. Use the existing authenticated Termius session for this authorized release. Preserve SSH/TLS verification, production secrets and persistent data. Do not enable backups.
