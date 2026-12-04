/**
 * TD3-1 · An on-demand instance is woken every hour so its scheduled work
 * runs. The housekeeping tick runs a minute after every start, and it used to
 * back up every time: twenty-four copies a day, each kept for the plan's
 * whole retention. A start within six hours of a verified backup skips it.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openDatabase } from "../db/db.ts";
import { nowIST } from "../core/dates.ts";
import { backupDue, recordJobRun } from "./backup.ts";

function at(db: ReturnType<typeof openDatabase>, job: string, status: string, when: Date): void {
  db.prepare(`INSERT INTO job_runs (job, started_at, finished_at, status, detail) VALUES (?,?,?,?,?)`)
    .run(job, nowIST(when), nowIST(when), status, "");
}

describe("TD3-1 · the backup on a start is skipped when a verified one is recent", () => {
  const now = new Date("2026-12-04T10:00:00Z");
  const hours = (h: number) => new Date(now.getTime() - h * 3600_000);

  test("never backed up: due", () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    assert.equal(backupDue(db, now), true);
  });

  test("verified an hour ago: not due, so an hourly wake writes no copy", () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    at(db, "restore-verification", "ok", hours(1));
    assert.equal(backupDue(db, now), false);
  });

  test("verified six hours ago: due again", () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    at(db, "restore-verification", "ok", hours(6));
    assert.equal(backupDue(db, now), true);
  });

  test("the six-hourly interval is not skipped for starting a minute before the leading tick", () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    at(db, "restore-verification", "ok", new Date(now.getTime() - (6 * 3600_000 - 90_000)));
    assert.equal(backupDue(db, now), true);
  });

  test("a failed verification since the last good one does not hold it back: retried at once", () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    at(db, "restore-verification", "ok", hours(8));
    at(db, "restore-verification", "failed", hours(1));
    assert.equal(backupDue(db, now), true);
  });

  test("a stamp in the future (clock went back) does not stop backups", () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    at(db, "restore-verification", "ok", new Date(now.getTime() + 3600_000));
    assert.equal(backupDue(db, now), true);
  });

  test("recordJobRun's own stamp is read", () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    recordJobRun(db, "restore-verification", "ok", "fine");
    assert.equal(backupDue(db), false);
  });

  test("the housekeeping tick asks before backing up", () => {
    const main = readFileSync("src/main.ts", "utf8");
    assert.match(main, /if \(backupDue\(db\)\) void runBackupJob\(db,/);
  });
});
