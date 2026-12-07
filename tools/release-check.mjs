#!/usr/bin/env node
/**
 * Release check for pull requests. Run by .github/workflows/pr-checks.yml.
 *
 *   node tools/release-check.mjs --target dev|main --base <sha> --head <sha>
 *
 * Pull requests merge into `dev`; `dev` merges into `main` as a release. Only a
 * change to the app itself is a new version: docs, the README, the website,
 * workflows, tooling and tests never are (the owner, 05-12-2026). So:
 *
 *   into dev:  the version must not change. A change to the app adds a line
 *              under "## Unreleased" in CHANGELOG.md, so the release has it.
 *   into main: if the app changed, the version goes up and "## Unreleased" is
 *              emptied into the new version's section. If only non-app files
 *              changed, the version must stay as it is.
 *
 * src/version.test.ts checks that package.json, src/version.ts, the README
 * banner, the CHANGELOG and docs/versions.md agree; this checks the bump.
 * Read-only: it runs `git diff` and `git show`, and changes nothing.
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** Files outside src/ that are part of the app: they build or configure it. */
const APP_FILES = new Set([
  "Dockerfile",
  "compose.yaml",
  ".env.example",
  "tsconfig.json",
  "package.json",
  "package-lock.json",
]);

/**
 * Whether a changed path is part of the app. Tests and test data under src/
 * are not, and neither is src/version.ts, which only carries the number.
 * package.json and package-lock.json are judged by content in appChanges().
 */
export function isAppPath(path) {
  if (path === "src/version.ts") return false;
  if (path.startsWith("src/")) return !/\.test\.ts$|\.test-data\.ts$/.test(path);
  if (path.startsWith("assets/")) return true;
  return APP_FILES.has(path);
}

/** package.json or its lock file with every version field of this package removed. */
export function withoutOwnVersion(json) {
  const copy = JSON.parse(JSON.stringify(json ?? {}));
  delete copy.version;
  if (copy.packages?.[""]) delete copy.packages[""].version;
  return JSON.stringify(copy);
}

/** The text under "## Unreleased", up to the next "## " heading; null if absent. */
export function unreleased(changelog) {
  const m = /^## Unreleased[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(changelog ?? "");
  if (!m) return null;
  // HTML comments are guidance for whoever edits the file, not entries.
  let text = m[1];
  // Repeat until nothing changes, so a comment rebuilt by the removal is removed too.
  for (let prev = ""; prev !== text; ) {
    prev = text;
    text = text.replace(/<!--[\s\S]*?-->/g, "");
  }
  return text.trim();
}

/** -1, 0 or 1 as semver a is below, equal to or above b (plain x.y.z only). */
export function compareSemver(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

/**
 * The app files a pull request changes. package.json and package-lock.json
 * count only when something other than the version moved.
 */
export function appChanges(files, read) {
  return files.filter((f) => {
    if (!isAppPath(f)) return false;
    if (f === "package.json" || f === "package-lock.json") {
      return withoutOwnVersion(read.base(f)) !== withoutOwnVersion(read.head(f));
    }
    return true;
  });
}

/**
 * The verdict for one pull request. Returns the problems found (empty when it
 * passes) and the app files, so the log can show why a bump was or was not due.
 */
export function check({ target, files, read }) {
  const problems = [];
  const app = appChanges(files, read);
  const baseVersion = read.base("package.json")?.version;
  const headVersion = read.head("package.json")?.version;
  const baseNotes = unreleased(read.baseText("CHANGELOG.md"));
  const headNotes = unreleased(read.headText("CHANGELOG.md"));

  if (headNotes === null) {
    problems.push('CHANGELOG.md has no "## Unreleased" section at the top. Keep it there, empty if need be.');
  }

  if (target === "dev") {
    if (headVersion !== baseVersion) {
      problems.push(`The version moved from ${baseVersion} to ${headVersion}. Versions change only when dev is released to main.`);
    }
    if (app.length > 0 && headNotes !== null && headNotes === baseNotes) {
      problems.push('This changes the app, so add a line under "## Unreleased" in CHANGELOG.md saying what a user will notice.');
    }
  } else if (target === "main") {
    if (app.length > 0) {
      if (!headVersion || !baseVersion || compareSemver(headVersion, baseVersion) <= 0) {
        problems.push(`The app changed, so the version must go up from ${baseVersion} (it is ${headVersion}). Bump it as docs/versions.md describes.`);
      }
      if (headNotes) {
        problems.push('"## Unreleased" still has entries. Move them into the new version\'s section.');
      }
    } else if (headVersion !== baseVersion) {
      problems.push(`Only docs, website, workflow, tooling or test files changed, so the version stays at ${baseVersion} (it is ${headVersion}).`);
    }
  } else {
    problems.push(`Unknown target branch "${target}".`);
  }
  return { problems, app, baseVersion, headVersion };
}

/* ---------- command line ---------- */

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function showText(sha, path) {
  try {
    return git("show", `${sha}:${path}`);
  } catch {
    return null; // the file does not exist on that side
  }
}

function showJson(sha, path) {
  const text = showText(sha, path);
  return text === null ? null : JSON.parse(text);
}

function main() {
  const target = arg("target");
  const base = arg("base");
  const head = arg("head");
  if (!target || !base || !head) {
    console.error("usage: node tools/release-check.mjs --target dev|main --base <sha> --head <sha>");
    process.exit(2);
  }
  // Three dots: what the pull request adds since it left the target branch.
  const files = git("diff", "--name-only", `${base}...${head}`).split("\n").filter(Boolean);
  /*
   * Into dev, "before" is where the branch left dev, as for the file list
   * above, not dev's tip. Against the tip, a branch that added no line under
   * "## Unreleased" passed whenever another pull request had added one since:
   * the two texts differed, which was read as this branch's entry.
   */
  const before = target === "dev" ? git("merge-base", base, head).trim() : base;
  const read = {
    base: (p) => showJson(before, p),
    head: (p) => showJson(head, p),
    baseText: (p) => showText(before, p),
    headText: (p) => showText(head, p),
  };
  const { problems, app, baseVersion, headVersion } = check({ target, files, read });

  console.log(`Into ${target}: ${files.length} file(s) changed, ${app.length} of them app file(s).`);
  for (const f of app) console.log(`  app: ${f}`);
  console.log(`Version: ${baseVersion} -> ${headVersion}`);
  if (problems.length === 0) {
    console.log("Release check passed.");
    return;
  }
  for (const p of problems) console.log(`::error::${p}`);
  process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
