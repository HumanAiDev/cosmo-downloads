# Cosmo downloads

Public installers for the Cosmo desktop app (macOS Apple Silicon, macOS Intel,
Windows x64). Source code lives in a separate private repository; this repo holds
only release binaries and the record of which release each environment serves.

## What is live

<!-- channels:start -->
| Channel | Version | Release |
|---|---|---|
| test | 1.0.0 | [test-20261118-ab2d25a](https://github.com/HumanAiDev/cosmo-downloads/releases/tag/test-20261118-ab2d25a) |
| production | 1.3.0 | [v1.3.0](https://github.com/HumanAiDev/cosmo-downloads/releases/tag/v1.3.0) |
<!-- channels:end -->

This table is rewritten by `scripts/release.mjs channel`. The git history of
`channels/` is the history of what each environment served, and when.

## How it fits together

- **Releases hold the files.** Each build is a GitHub Release of this repo:
  `v1.2.3` for production builds, `v1.2.3-test.N` (older: `test-YYYYMMDD-commit`)
  for test builds. Releases are never edited or replaced once published.
- **Channels pick the release.** `channels/<test|production>/` holds the manifests
  of the release that environment serves, with `RELEASE` naming its tag:

  | File | Read by |
  |---|---|
  | `latest-desktop.json`, `latest-mac.json`, `latest-windows.json` | the website's Download menu |
  | `latest-mac.yml`, `latest.yml` | installed apps checking for updates (electron-updater) |

- **Stable addresses.** Consumers read the channel files from
  `https://raw.githubusercontent.com/HumanAiDev/cosmo-downloads/main/channels/<channel>/<file>`.
  `https://cosmo.humanai.dev/downloads/` (production) and
  `https://cosmo.humanai.dev/downloads/test/` (test) redirect there; installed apps use
  those as their update feed, so the feed address never changes. Installer
  links go straight to the release assets on GitHub.
- Test and production installers come from the **same source tag**. They differ only
  in which account server the app talks to (test: `cosmo-dev.humanai.dev`,
  production: `cosmo-api.humanai.dev`), so each environment gets its own build.

## Releasing a new version

Prerequisites: `gh` authenticated with write access here, `git`, Node 20+.

1. **Build** from the Cosmo source tag `vX.Y.Z` (on `main`):
   - production build: pushing the tag runs `release-mac.yml`, which produces the
     artifact `cosmo-public-release-vX.Y.Z`
   - test build: run `build-mac-test.yml` and `build-windows-test.yml` at the same tag
     (these use the test account server)
2. **Publish** each bundle as a release. Publishing does not change any channel.
   ```sh
   gh run download <run-id> --repo HumanAiDev/Cosmo --name cosmo-public-release-vX.Y.Z --dir /tmp/vX.Y.Z
   node scripts/release.mjs publish vX.Y.Z /tmp/vX.Y.Z
   ```
   Publish a test bundle the same way, with `--test` and a tag such as `vX.Y.Z-test.1`.
3. **Put the test build on test** (the test channel only accepts test releases) and check it on https://test.humanai.dev:
   ```sh
   node scripts/release.mjs channel test vX.Y.Z-test.1
   ```
4. **Promote to production** once test passes. This refuses unless test
   serves the same version (`--force` overrides; say why in the commit):
   ```sh
   node scripts/release.mjs channel production vX.Y.Z
   ```
5. **Roll back** by pointing the channel at the previous release:
   `node scripts/release.mjs channel production v1.2.2`.

`publish` uploads one file at a time, retries, and skips files already uploaded. If it
stops, the release stays a draft: run the same command again to continue.

`channel` verifies that every installer named by the manifests is an uploaded asset
of that release with the advertised size and SHA-256 before it commits.
Clients pick up a channel change within about five minutes (GitHub's raw-file cache).

## Install notes

Mac installers are signed and notarized. The Windows installer is unsigned: Windows
SmartScreen shows an unknown publisher warning; choose More info → Run anyway.
