# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Public repo of Cosmo desktop installers. It holds no source code; never add any,
and never add anything private (hostnames, IPs, credentials). README.md has the full procedure.

- **Releases hold files.** One GitHub Release per build: `vX.Y.Z` (production
  build) or `vX.Y.Z-test.N` (test build, prerelease). A published release is never
  edited, re-uploaded or deleted; tags are protected by a ruleset.
- **Channels decide what is live.** `channels/test/` and `channels/production/`
  hold the manifests of the release each environment serves, and `RELEASE` names
  its tag. Change them **only** with `node scripts/release.mjs channel <test|production> <tag>`.
  It verifies the assets and commits and pushes to `main`. Don't hand-edit them.
- **Separate series:** the test channel only takes test releases, the production channel
  only final ones (each build talks to its own account server).
- **Order:** `publish` (not live anywhere) → `channel test` → test on
  test.humanai.dev → `channel production`. Production refuses unless test serves
  the same version. Use `--force` only with the owner's approval, and say why.
- **Rollback:** `channel production <previous tag>`.
- `main` cannot be force-pushed or deleted (ruleset). Commits to `main` come from
  `release.mjs`; other changes (README, scripts) go through a PR.
- The full cross-repo runbook is `DEPLOYMENTS.md` in the private Cosmo repo.
