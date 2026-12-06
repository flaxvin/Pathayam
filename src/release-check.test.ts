import { test } from "node:test";
import assert from "node:assert/strict";
// The check lives in tools/ because CI runs it outside the app; tested here so
// `npm test` covers it.
// @ts-ignore: plain JavaScript module without type declarations
import { check, isAppPath, unreleased, compareSemver } from "../tools/release-check.mjs";

type Side = Record<string, unknown>;

/** A fake repository: what package.json, the lock file and CHANGELOG say on each side. */
function repo(base: Side, head: Side) {
  const json = (side: Side) => (p: string) => (side[p] as object | undefined) ?? null;
  const text = (side: Side) => (p: string) => (side[p] as string | undefined) ?? null;
  return { base: json(base), head: json(head), baseText: text(base), headText: text(head) };
}

const log = (notes: string, top = "2.9.3") =>
  `# Changelog\n\n## Unreleased\n${notes}\n## ${top} · 05-12-2026\n\n- earlier\n`;
const pkg = (version: string, extra: object = {}) => ({ name: "pathayam", version, ...extra });

test("app paths: the app's code and build, not tests, docs, website or CI", () => {
  for (const p of ["src/app.ts", "src/web/budget.ts", "assets/app.css", "Dockerfile", "compose.yaml", ".env.example"]) {
    assert.equal(isAppPath(p), true, p);
  }
  for (const p of [
    "src/app.test.ts", "src/features-pairwise.test-data.ts", "src/version.ts", "README.md", "CHANGELOG.md",
    "docs/versions.md", "website/index.html", ".github/workflows/fly.yml", "tools/shoot.mjs", "fly.toml",
  ]) {
    assert.equal(isAppPath(p), false, p);
  }
});

test("Unreleased: text under the heading, comments dropped; null without one", () => {
  assert.equal(unreleased(log("\n<!-- add lines -->\n")), "");
  assert.equal(unreleased(log("\n- **Fix.** Thing\n")), "- **Fix.** Thing");
  assert.equal(unreleased("# Changelog\n\n## 2.9.3 · 05-12-2026\n"), null);
  assert.equal(unreleased("## Unreleased\n- last section in the file\n"), "- last section in the file");
});

test("semver comparison is numeric, not by text", () => {
  assert.equal(compareSemver("2.10.0", "2.9.3"), 1);
  assert.equal(compareSemver("2.9.3", "2.9.3"), 0);
  assert.equal(compareSemver("2.9.3", "3.0.0"), -1);
});

test("into dev: an app change with a changelog line and no bump passes", () => {
  const read = repo(
    { "package.json": pkg("2.9.3"), "CHANGELOG.md": log("\n") },
    { "package.json": pkg("2.9.3"), "CHANGELOG.md": log("\n- **Fix.** Thing\n") },
  );
  assert.deepEqual(check({ target: "dev", files: ["src/app.ts", "CHANGELOG.md"], read }).problems, []);
});

test("into dev: a version bump is refused", () => {
  const read = repo(
    { "package.json": pkg("2.9.3"), "CHANGELOG.md": log("\n") },
    { "package.json": pkg("2.9.4"), "CHANGELOG.md": log("\n- **Fix.** Thing\n") },
  );
  const { problems } = check({ target: "dev", files: ["src/app.ts", "package.json", "src/version.ts"], read });
  assert.match(problems.join(" "), /only when dev is released/);
});

test("into dev: an app change without a changelog line is refused", () => {
  const read = repo(
    { "package.json": pkg("2.9.3"), "CHANGELOG.md": log("\n") },
    { "package.json": pkg("2.9.3"), "CHANGELOG.md": log("\n") },
  );
  assert.match(check({ target: "dev", files: ["src/app.ts"], read }).problems.join(" "), /add a line under/);
});

test("into dev: docs, website and tests need no changelog line", () => {
  const read = repo(
    { "package.json": pkg("2.9.3"), "CHANGELOG.md": log("\n") },
    { "package.json": pkg("2.9.3"), "CHANGELOG.md": log("\n") },
  );
  const files = ["README.md", "docs/guide.md", "website/index.html", "src/app.test.ts", ".github/workflows/x.yml"];
  assert.deepEqual(check({ target: "dev", files, read }).problems, []);
});

test("into dev: a dependency change in package.json counts as the app", () => {
  const read = repo(
    { "package.json": pkg("2.9.3"), "CHANGELOG.md": log("\n") },
    { "package.json": pkg("2.9.3", { devDependencies: { typescript: "6.0.0" } }), "CHANGELOG.md": log("\n") },
  );
  assert.deepEqual(check({ target: "dev", files: ["package.json"], read }).app, ["package.json"]);
});

test("into main: an app release must bump and empty Unreleased", () => {
  const files = ["src/app.ts", "package.json", "package-lock.json", "src/version.ts", "CHANGELOG.md"];
  const before = { "package.json": pkg("2.9.3"), "package-lock.json": { version: "2.9.3", packages: { "": { version: "2.9.3" } } }, "CHANGELOG.md": log("\n") };
  const good = repo(before, {
    "package.json": pkg("2.10.0"),
    "package-lock.json": { version: "2.10.0", packages: { "": { version: "2.10.0" } } },
    "CHANGELOG.md": `# Changelog\n\n## Unreleased\n\n## 2.10.0 · 06-12-2026\n\n- **Fix.** Thing\n\n## 2.9.3 · 05-12-2026\n`,
  });
  assert.deepEqual(check({ target: "main", files, read: good }).problems, []);
  // The version-only lock change is not counted as an app change of its own.
  assert.deepEqual(check({ target: "main", files, read: good }).app, ["src/app.ts"]);

  const noBump = repo(before, { ...before, "CHANGELOG.md": log("\n- **Fix.** Thing\n") });
  const p = check({ target: "main", files: ["src/app.ts", "CHANGELOG.md"], read: noBump }).problems.join(" ");
  assert.match(p, /must go up/);
  assert.match(p, /still has entries/);
});

test("into main: a docs-only release keeps the version", () => {
  const same = repo(
    { "package.json": pkg("2.9.3"), "CHANGELOG.md": log("\n") },
    { "package.json": pkg("2.9.3"), "CHANGELOG.md": log("\n") },
  );
  assert.deepEqual(check({ target: "main", files: ["docs/guide.md", "website/index.html"], read: same }).problems, []);

  const bumped = repo(
    { "package.json": pkg("2.9.3"), "CHANGELOG.md": log("\n") },
    { "package.json": pkg("2.9.4"), "CHANGELOG.md": log("\n", "2.9.4") },
  );
  const p = check({ target: "main", files: ["docs/guide.md", "package.json", "src/version.ts"], read: bumped }).problems;
  assert.match(p.join(" "), /version stays at 2\.9\.3/);
});

test("a missing Unreleased section is refused on either branch", () => {
  const read = repo(
    { "package.json": pkg("2.9.3"), "CHANGELOG.md": log("\n") },
    { "package.json": pkg("2.9.3"), "CHANGELOG.md": "# Changelog\n\n## 2.9.3 · 05-12-2026\n" },
  );
  assert.match(check({ target: "dev", files: ["CHANGELOG.md"], read }).problems.join(" "), /no "## Unreleased"/);
});

/*
 * OPS (td 06-12 b) · The command line, on a real repository: dev gains another
 * pull request's changelog line after a branch is cut. The branch changes the
 * app and adds no line of its own.
 */
test("into dev: another pull request's changelog line does not stand in for this one's", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, resolve } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "release-check-"));
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: dir, encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  }).trim();
  const commit = (message: string) => {
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message);
  };
  const run = (head: string) => {
    try {
      execFileSync(process.execPath, [
        resolve(import.meta.dirname, "../tools/release-check.mjs"),
        "--target", "dev", "--base", git("rev-parse", "dev"), "--head", git("rev-parse", head),
      ], { cwd: dir, encoding: "utf8" });
      return 0;
    } catch (err) {
      return (err as { status: number }).status;
    }
  };
  try {
    git("init", "-q", "-b", "dev");
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src/a.ts"), "export const a = 1;\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkg("2.9.3")));
    writeFileSync(join(dir, "CHANGELOG.md"), log("\n- first\n"));
    commit("start");

    git("checkout", "-q", "-b", "silent");
    writeFileSync(join(dir, "src/a.ts"), "export const a = 2;\n");
    commit("an app change with no changelog line");

    git("checkout", "-q", "-b", "noted", "dev");
    writeFileSync(join(dir, "src/a.ts"), "export const a = 3;\n");
    writeFileSync(join(dir, "CHANGELOG.md"), log("\n- first\n- mine\n"));
    commit("an app change with its line");

    git("checkout", "-q", "dev");
    writeFileSync(join(dir, "src/b.ts"), "export const b = 1;\n");
    writeFileSync(join(dir, "CHANGELOG.md"), log("\n- first\n- somebody else's\n"));
    commit("another pull request, merged meanwhile");

    assert.equal(run("silent"), 1, "the branch with no line of its own passed");
    assert.equal(run("noted"), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
