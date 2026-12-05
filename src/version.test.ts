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
 * Every merge bumps the version (semver.org). The README banner said v1.0.0
 * for six weeks of merges because nothing tied it to the constant; these do.
 */
test("the README banner names this version", () => {
  const banner = read("../README.md").split("\n").find((l) => /migrations\s+·/.test(l)) ?? "";
  assert.ok(banner.startsWith(`v${VERSION} `), `README banner is "${banner}", VERSION is ${VERSION}`);
});

/*
 * Merges to dev collect under "## Unreleased"; the version is bumped only when
 * dev is merged to main, so the newest numbered section must be this version.
 */
test("the newest CHANGELOG version section is this version", () => {
  const top = /^## (?!Unreleased\b)(\S+)/m.exec(read("../CHANGELOG.md"))?.[1];
  assert.equal(top, VERSION, "add a CHANGELOG section for the new version");
});

test("the last row of docs/versions.md is this version", () => {
  const rows = read("../docs/versions.md").split("\n").filter((l) => /^\| \d+\.\d+\.\d+ \|/.test(l));
  const last = /^\| (\S+) \|/.exec(rows.at(-1) ?? "")?.[1];
  assert.equal(last, VERSION, "add a row for the new version to docs/versions.md");
});
