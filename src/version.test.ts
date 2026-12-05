import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VERSION } from "./version.ts";

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), "utf8");

test("VERSION matches package.json", () => {
  const pkg = JSON.parse(read("../package.json")) as { version: string };
  assert.equal(VERSION, pkg.version);
});

/*
 * The version moves only when dev is released to main, and only when the app
 * itself changed (docs/versions.md). Between releases every place that names
 * the version keeps naming the released one; the README banner said v1.0.0
 * for six weeks of merges because nothing tied it to the constant, and these
 * do. tools/release-check.mjs decides, per pull request, whether a bump is due.
 */
test("the README banner names this version", () => {
  const banner = read("../README.md").split("\n").find((l) => /migrations\s+·/.test(l)) ?? "";
  assert.ok(banner.startsWith(`v${VERSION} `), `README banner is "${banner}", VERSION is ${VERSION}`);
});

/*
 * "## Unreleased" stays on top for good: changes merged into dev collect there,
 * and a release moves them into a new version's section just below it.
 */
test("CHANGELOG opens with Unreleased, then this version", () => {
  const headings = [...read("../CHANGELOG.md").matchAll(/^## (\S+)/gm)].map((m) => m[1]);
  assert.equal(headings[0], "Unreleased", 'keep a "## Unreleased" section at the top of CHANGELOG.md');
  assert.equal(headings[1], VERSION, "the newest version section must be this version");
});

test("the last row of docs/versions.md is this version", () => {
  const rows = read("../docs/versions.md").split("\n").filter((l) => /^\| \d+\.\d+\.\d+ \|/.test(l));
  const last = /^\| (\S+) \|/.exec(rows.at(-1) ?? "")?.[1];
  assert.equal(last, VERSION, "add a row for the new version to docs/versions.md");
});
