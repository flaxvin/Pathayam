/**
 * LIVE-1 · When the demo boots, it seeds again if its baked copy is from an
 * earlier IST month, and it never touches anything but the demo's database.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { demoBootPlan, seedPathFor, seedMonthPathFor } from "./demo-boot.ts";

const base = {
  demoMode: true,
  databasePath: "/app/demo.sqlite",
  seedPath: "/app/demo.seed.sqlite",
  seedExists: true,
  seedMonth: "2026-12\n",
  currentMonth: "2026-12",
};

describe("LIVE-1 · the demo's boot plan", () => {
  test("a seed from this month is copied as it is", () => {
    assert.deepEqual(demoBootPlan(base), { action: "copy" });
  });

  test("a seed from an earlier month is made again", () => {
    const plan = demoBootPlan({ ...base, seedMonth: "2026-11" });
    assert.equal(plan.action, "reseed");
    assert.match((plan as { reason: string }).reason, /2026-11.*2026-12/);
  });

  test("a seed that does not say its month is made again", () => {
    assert.equal(demoBootPlan({ ...base, seedMonth: null }).action, "reseed");
    assert.equal(demoBootPlan({ ...base, seedMonth: "garbage" }).action, "reseed");
  });

  test("anything not plainly the demo is refused, whatever the month", () => {
    for (const over of [
      { demoMode: false },
      { databasePath: undefined },
      { databasePath: "/data/pathayam.sqlite" },
      { seedPath: "/app/demo.sqlite" },
      { seedExists: false },
    ]) {
      for (const seedMonth of ["2026-12", "2026-11"]) {
        assert.equal(demoBootPlan({ ...base, ...over, seedMonth }).action, "refuse", JSON.stringify(over));
      }
    }
  });

  test("the seed's path is the database's own, with .seed before .sqlite", () => {
    assert.equal(seedPathFor("/app/demo.sqlite"), "/app/demo.seed.sqlite");
    assert.equal(seedMonthPathFor("/app/demo.seed.sqlite"), "/app/demo.seed.sqlite.month");
  });
});

describe("LIVE-1 · run against files", () => {
  const script = new URL("./demo-boot.ts", import.meta.url).pathname;
  const run = (env: Record<string, string>) => {
    try {
      execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script], {
        env: { PATH: process.env.PATH ?? "", ...env }, stdio: "pipe",
      });
      return 0;
    } catch (err) {
      return (err as { status: number }).status;
    }
  };

  test("a database with no demo seed beside it is left exactly as it was", () => {
    const dir = mkdtempSync(join(tmpdir(), "demo-boot-"));
    const own = join(dir, "pathayam.sqlite");
    const db = new DatabaseSync(own);
    db.exec("CREATE TABLE t (x TEXT); INSERT INTO t VALUES ('the household''s own')");
    db.close();
    const before = readFileSync(own);
    assert.notEqual(run({ DATABASE_PATH: own, DEMO_MODE: "1" }), 0);
    assert.notEqual(run({ DATABASE_PATH: own }), 0);
    assert.deepEqual(readFileSync(own), before);
    assert.ok(!existsSync(join(dir, "pathayam.seed.sqlite")));
  });

  test("this month's seed is copied over the working database", () => {
    const dir = mkdtempSync(join(tmpdir(), "demo-boot-"));
    const working = join(dir, "demo.sqlite");
    const seed = join(dir, "demo.seed.sqlite");
    const db = new DatabaseSync(seed);
    db.exec("CREATE TABLE t (x TEXT); INSERT INTO t VALUES ('pristine')");
    db.close();
    writeFileSync(working, "a visitor's typing");
    const now = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 7);
    writeFileSync(seedMonthPathFor(seed), now);
    assert.equal(run({ DATABASE_PATH: working, DEMO_MODE: "1" }), 0);
    assert.deepEqual(readFileSync(working), readFileSync(seed));
  });
});
