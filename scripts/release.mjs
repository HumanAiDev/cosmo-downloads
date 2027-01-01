#!/usr/bin/env node
// Cosmo desktop download management. Two commands:
//
//   node scripts/release.mjs publish <release-tag> <bundle-dir> [--test]
//     Uploads a complete installer bundle as a GitHub Release of this repo.
//     Does NOT change what any environment serves.
//
//   node scripts/release.mjs channel <test|production> <release-tag> [--force]
//     Points an environment's channel at an existing release: writes
//     channels/<channel>/ from that release's manifests, then commits and pushes.
//     Rolling back is the same command with the previous tag.
//
// Requires: gh (authenticated, with write access to this repo), git, node 20+.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const REPO = "HumanAiDev/cosmo-downloads";
const ROOT = path.resolve(import.meta.dirname, "..");
const MANIFESTS = ["latest-desktop.json", "latest-mac.json", "latest-windows.json", "latest-mac.yml", "latest.yml"];
const CHANNELS = ["test", "production"];
const UPLOAD_ATTEMPTS = 5;

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...opts });
const gh = (args, opts) => run("gh", args, opts);
const api = (route, ...args) => JSON.parse(gh(["api", route, ...args]));
const fail = (message) => { console.error(`error: ${message}`); process.exit(1); };
const releaseBase = (tag) => `https://github.com/${REPO}/releases/download/${tag}/`;

function sha256(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(8 * 1024 * 1024);
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  fs.closeSync(fd);
  return hash.digest("hex");
}

// Every installer a catalog names, as { name, url, sha256, sizeBytes }.
function installers(catalog) {
  const out = [];
  for (const arch of ["arm64", "x64"]) {
    const f = catalog.mac?.[arch];
    if (f) out.push({ ...f, url: f.dmgUrl }, ...(f.zipUrl ? [{ url: f.zipUrl }] : []));
  }
  const w = catalog.windows?.x64;
  if (w) out.push({ ...w, url: w.installerUrl });
  return out.map((f) => ({ ...f, name: decodeURIComponent(new URL(f.url).pathname.split("/").pop()) }));
}

// Upload one file at a time: in parallel on a slow line GitHub drops the large
// ones ("408: Upload body timed out"). Files already there with the right
// SHA-256 are skipped, so a retry or a second run only sends what is missing.
function uploadAll(tag, releaseId, files) {
  const remote = () => new Map(api(`repos/${REPO}/releases/${releaseId}/assets?per_page=100`).map((a) => [a.name, a]));
  const names = new Set(files.map((f) => path.basename(f)));
  const extra = [...remote().keys()].filter((n) => !names.has(n));
  if (extra.length) fail(`draft ${tag} has files that are not in this bundle: ${extra.join(", ")}`);
  for (const file of files) {
    const name = path.basename(file);
    const digest = `sha256:${sha256(file)}`;
    const done = () => { const a = remote().get(name); return a?.state === "uploaded" && a.digest === digest; };
    for (let attempt = 1; !done(); attempt++) {
      if (attempt > UPLOAD_ATTEMPTS) fail(`${name} did not upload after ${UPLOAD_ATTEMPTS} attempts. Nothing is published; run the same command again to continue.`);
      console.log(`Uploading ${name}${attempt > 1 ? ` (attempt ${attempt})` : ""}`);
      try { gh(["release", "upload", tag, file, "--clobber", "--repo", REPO], { stdio: "inherit" }); } catch { /* checked by done() */ }
    }
  }
}

// Point every installer URL in a JSON manifest at this release.
function rebaseJson(text, tag) {
  return JSON.parse(text, (key, value) =>
    /Url$/.test(key) && typeof value === "string" ? releaseBase(tag) + value.split("/").pop() : value);
}

// electron-updater resolves relative `url:` entries against the feed URL. Make
// them absolute so the feed address and the file host can differ.
function absolutizeYml(text, tag) {
  return text.replace(/^(\s*-?\s*url:\s*)(\S+)\s*$/gm, (line, prefix, url) =>
    /^https?:\/\//.test(url) ? line : `${prefix}${releaseBase(tag)}${url}`);
}

function publish(tag, dir, test) {
  if (!tag || !dir) fail("usage: publish <release-tag> <bundle-dir> [--test]");
  if (test ? !/^(test-[A-Za-z0-9.-]+|v\d+\.\d+\.\d+-test\.\d+)$/.test(tag) : !/^v\d+\.\d+\.\d+$/.test(tag)) {
    fail(test ? "test release tags look like v1.2.3-test.1" : "production release tags look like v1.2.3 (add --test for a test build)");
  }
  dir = path.resolve(dir);
  for (const m of MANIFESTS) if (!fs.existsSync(path.join(dir, m))) fail(`bundle is missing ${m}`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cosmo-release-"));
  const catalog = rebaseJson(fs.readFileSync(path.join(dir, "latest-desktop.json"), "utf8"), tag);
  if (!catalog.mac?.arm64 || !catalog.mac?.x64 || !catalog.windows?.x64) fail("bundle must contain Mac arm64, Mac x64 and Windows x64");
  for (const f of installers(catalog)) {
    const file = path.join(dir, f.name);
    if (!fs.existsSync(file)) fail(`bundle is missing ${f.name}`);
    if (f.sizeBytes && fs.statSync(file).size !== f.sizeBytes) fail(`${f.name}: size does not match the catalog`);
    if (f.sha256 && sha256(file) !== f.sha256) fail(`${f.name}: SHA-256 does not match the catalog`);
  }
  for (const m of MANIFESTS) {
    const text = fs.readFileSync(path.join(dir, m), "utf8");
    fs.writeFileSync(path.join(work, m), m.endsWith(".json") ? JSON.stringify(rebaseJson(text, tag), null, 2) + "\n" : absolutizeYml(text, tag));
  }
  const files = fs.readdirSync(dir)
    .filter((n) => !MANIFESTS.includes(n) && fs.statSync(path.join(dir, n)).isFile())
    .map((n) => path.join(dir, n))
    .concat(MANIFESTS.map((m) => path.join(work, m)));
  if (files.some((f) => fs.statSync(f).size >= 2 * 1024 ** 3)) fail("an asset exceeds GitHub's 2 GiB limit");

  // Draft first so nobody sees a half-uploaded release; an existing tag fails
  // instead of replacing published binaries. A draft left by an interrupted
  // run is continued.
  const notes = `Cosmo ${catalog.version}${test ? " test build (test account server)" : ""}.\n\n` +
    "Includes macOS Apple Silicon, macOS Intel (signed and notarized) and Windows x64" +
    (catalog.windows.x64.signed === true ? "" : " (unsigned: Windows shows an unknown publisher warning)") + ".\n\n" +
    "Publishing a release does not make it live. Live versions are set by channels/ in this repo.\n";
  const draft = api(`repos/${REPO}/releases?per_page=100`).find((r) => r.draft && r.tag_name === tag);
  if (draft) console.log(`Continuing the unfinished draft of ${tag}`);
  const release = draft ?? api(`repos/${REPO}/releases`, "-X", "POST", "-f", `tag_name=${tag}`, "-f", "target_commitish=main",
    "-f", `name=Cosmo ${catalog.version}${test ? ` test (${tag})` : ""}`, "-f", `body=${notes}`,
    "-F", "draft=true", "-F", `prerelease=${test}`);
  uploadAll(tag, release.id, files);
  api(`repos/${REPO}/releases/${release.id}`, "-X", "PATCH", "-F", "draft=false", "-f", `make_latest=${test ? "false" : "true"}`);
  console.log(`Published https://github.com/${REPO}/releases/tag/${tag}`);
  console.log(`Not live anywhere yet. Next: node scripts/release.mjs channel test ${tag}`);
}

function channel(name, tag, force) {
  if (!CHANNELS.includes(name) || !tag) fail("usage: channel <test|production> <release-tag> [--force]");
  const release = api(`repos/${REPO}/releases/tags/${tag}`);
  if (release.draft) fail(`${tag} is still a draft`);
  // Separate series: test builds (talking to the test account server) only on
  // test, final builds only on production.
  const isTest = release.prerelease || /test/.test(tag);
  if (name === "production" && isTest) fail("production only takes final (non-test) releases");
  if (name === "test" && !isTest) fail("test only takes test releases (vX.Y.Z-test.N); production builds talk to the production server");

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cosmo-channel-"));
  gh(["release", "download", tag, "--repo", REPO, "--dir", work, ...MANIFESTS.flatMap((m) => ["--pattern", m])]);
  for (const m of MANIFESTS) if (!fs.existsSync(path.join(work, m))) fail(`${tag} has no ${m}; it cannot be a channel target`);
  const catalog = JSON.parse(fs.readFileSync(path.join(work, "latest-desktop.json"), "utf8"));

  // Every file the manifests name must be an uploaded asset of this release
  // with the advertised size and hash.
  const assets = new Map(release.assets.map((a) => [a.name, a]));
  for (const f of installers(catalog)) {
    if (!f.url.startsWith(releaseBase(tag))) fail(`${f.name} is not hosted by release ${tag}: ${f.url}`);
    const a = assets.get(f.name);
    if (!a || a.state !== "uploaded") fail(`${tag} is missing ${f.name}`);
    if (f.sizeBytes && a.size !== f.sizeBytes) fail(`${f.name}: size differs from the catalog`);
    if (f.sha256 && a.digest && a.digest !== `sha256:${f.sha256}`) fail(`${f.name}: SHA-256 differs from the catalog`);
  }

  if (name === "production" && !force) {
    const testFile = path.join(ROOT, "channels", "test", "RELEASE");
    const testTag = fs.existsSync(testFile) ? fs.readFileSync(testFile, "utf8").trim() : "";
    const testVersion = testTag ? JSON.parse(fs.readFileSync(path.join(ROOT, "channels", "test", "latest-desktop.json"), "utf8")).version : "";
    if (testVersion !== catalog.version) {
      fail(`test is on ${testTag || "nothing"} (version ${testVersion || "-"}); put a ${catalog.version} build on test first, or pass --force`);
    }
  }

  if (run("git", ["-C", ROOT, "status", "--porcelain"]).trim()) fail("working tree has uncommitted changes");
  run("git", ["-C", ROOT, "pull", "--ff-only", "--quiet"]);
  const out = path.join(ROOT, "channels", name);
  fs.mkdirSync(out, { recursive: true });
  for (const m of MANIFESTS) {
    const text = fs.readFileSync(path.join(work, m), "utf8");
    fs.writeFileSync(path.join(out, m), m.endsWith(".yml") ? absolutizeYml(text, tag) : text);
  }
  fs.writeFileSync(path.join(out, "RELEASE"), `${tag}\n`);
  updateReadme();
  run("git", ["-C", ROOT, "add", "channels", "README.md"]);
  run("git", ["-C", ROOT, "commit", "--quiet", "-m", `${name}: serve ${tag} (Cosmo ${catalog.version})${force ? " [forced]" : ""}`]);
  run("git", ["-C", ROOT, "push", "--quiet", "origin", "HEAD:main"], { stdio: "inherit" });
  console.log(`${name} now serves ${tag} (Cosmo ${catalog.version}). Clients see it within about 5 minutes.`);
}

function updateReadme() {
  const rows = CHANNELS.map((c) => {
    const file = path.join(ROOT, "channels", c, "RELEASE");
    if (!fs.existsSync(file)) return `| ${c} | — | — |`;
    const tag = fs.readFileSync(file, "utf8").trim();
    const version = JSON.parse(fs.readFileSync(path.join(ROOT, "channels", c, "latest-desktop.json"), "utf8")).version;
    return `| ${c} | ${version} | [${tag}](https://github.com/${REPO}/releases/tag/${tag}) |`;
  });
  const table = ["<!-- channels:start -->", "| Channel | Version | Release |", "|---|---|---|", ...rows, "<!-- channels:end -->"].join("\n");
  const readme = path.join(ROOT, "README.md");
  fs.writeFileSync(readme, fs.readFileSync(readme, "utf8").replace(/<!-- channels:start -->[\s\S]*<!-- channels:end -->/, table));
}

const [command, ...rest] = process.argv.slice(2);
const flags = new Set(rest.filter((a) => a.startsWith("--")));
const args = rest.filter((a) => !a.startsWith("--"));
if (command === "publish") publish(args[0], args[1], flags.has("--test"));
else if (command === "channel") channel(args[0], args[1], flags.has("--force"));
else fail("usage: release.mjs publish <tag> <bundle-dir> [--test] | channel <test|production> <tag> [--force]");
