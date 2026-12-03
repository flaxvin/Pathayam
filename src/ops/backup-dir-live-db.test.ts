/**
 * OPS-1 · BACKUP_DIR pointed at the data folder (weekly 02-12 web #2).
 *
 * listBackups took every *.sqlite in BACKUP_DIR. With BACKUP_DIR=$DATA_DIR the
 * live pathayam.sqlite was the newest "backup": "Back up now" was refused
 * forever, and `restore.ts --latest` picked the live file, renamed it away and
 * then failed to copy it, leaving no database. Two guards: the config refuses
 * that layout at startup, and the backup list only ever holds the names
 * createBackup writes.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, utimesSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, InvalidConfiguration } from "../config.ts";
import { listBackups, manualBackupTooSoon, pruneBackups, pruneBackupsByAge } from "./backup.ts";

describe("OPS-1 · BACKUP_DIR may not hold the live database", () => {
  test("refuses to start when BACKUP_DIR is the data folder", () => {
    assert.throws(
      () => loadConfig({ DATA_DIR: "/tmp/pathayam-ops1", BACKUP_DIR: "/tmp/pathayam-ops1" }),
      (err: unknown) => err instanceof InvalidConfiguration && /BACKUP_DIR/.test(err.message) &&
        /live database/.test(err.message),
    );
  });

  test("refuses when the paths differ only in spelling", () => {
    assert.throws(
      () => loadConfig({ DATA_DIR: "/tmp/pathayam-ops1", BACKUP_DIR: "/tmp/pathayam-ops1/./" }),
      InvalidConfiguration,
    );
  });

  test("refuses when DATABASE_PATH sits inside BACKUP_DIR, however deep", () => {
    assert.throws(
      () => loadConfig({ DATA_DIR: "/tmp/x", DATABASE_PATH: "/srv/backups/live/pathayam.sqlite", BACKUP_DIR: "/srv/backups" }),
      InvalidConfiguration,
    );
  });

  test("the default layout and a sibling folder start", () => {
    assert.equal(loadConfig({ DATA_DIR: "/tmp/pathayam-ops1" }).backupDir, "/tmp/pathayam-ops1/backups");
    assert.equal(loadConfig({ DATA_DIR: "/tmp/pathayam-ops1", BACKUP_DIR: "/mnt/nas/pathayam" }).backupDir,
      "/mnt/nas/pathayam");
  });
});

describe("OPS-1 · only the app's own backup names count as backups", () => {
  test("the live database, a replaced copy and stray files are never listed, pruned or picked", () => {
    const dir = mkdtempSync(join(tmpdir(), "pathayam-ops1-"));
    try {
      const now = new Date("2026-12-02T12:00:00Z");
      const old = new Date(now.getTime() - 40 * 24 * 3600 * 1000);
      const backup = join(dir, "budget-2026-10-23T17-30-00-000IST.sqlite");
      writeFileSync(backup, "b");
      utimesSync(backup, old, old);
      for (const name of ["pathayam.sqlite", "budget.sqlite", "pathayam.sqlite.replaced-2026-12-01.sqlite", "notes.sqlite"]) {
        writeFileSync(join(dir, name), "x");
      }
      mkdirSync(join(dir, "budget-folder.sqlite"));

      assert.deepEqual(listBackups(dir).map((b) => b.path), [backup]);
      // The live file is minutes old; that must not hold "Back up now" off.
      assert.equal(manualBackupTooSoon(dir, now), null);
      assert.equal(pruneBackups(dir, 1), 0, "the one real backup is kept and nothing else is touched");
      assert.equal(pruneBackupsByAge(dir, 1, now), 0);
      assert.deepEqual(listBackups(dir).map((b) => b.path), [backup]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
