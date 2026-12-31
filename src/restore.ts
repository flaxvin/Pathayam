/**
 * R40 · Restore a backup, on the day it matters.
 *
 * The app has taken backups and proved nightly that it *could* restore them
 * since early on. It never said how to actually do it — and the obvious way is
 * a trap.
 *
 * SQLite in WAL mode keeps two sidecar files next to the database. Copying a
 * backup over `pathayam.sqlite` while a stale `-wal` and `-shm` remain leaves
 * SQLite holding a fresh database and one crashed instance's journal, and the
 * first query answers:
 *
 *     database disk image is malformed
 *
 * Which is what a household would meet at the worst possible moment, having
 * done the sensible thing. After a crash — the case where a restore is actually
 * needed — those files are always present.
 *
 *   node --experimental-strip-types src/restore.ts --list
 *   node --experimental-strip-types src/restore.ts --latest
 *   node --experimental-strip-types src/restore.ts backups/budget-2026-09-11....sqlite
 *   node --experimental-strip-types src/restore.ts --to-json household-export.json
 *   node --experimental-strip-types src/restore.ts --from-json household-export.json
 *
 * OPS-40 · `--from-json` loads a household JSON export into an empty database
 * instead (src/ops/restore-json.ts): checked against the file's control totals
 * before anything is kept, and refused for a member's own export or a database
 * that already holds a household.
 *
 * It refuses to run against a database something else has open, keeps what it
 * replaced, and reads the restored copy back before reporting success.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db/db.ts";
import { listBackups, controlTotals } from "./ops/backup.ts";
import { reapplyErasures } from "./privacy/erasure.ts";
import { formatPaise } from "./core/money.ts";
import { exportHouseholdJson, parseHouseholdExport, restoreFromJson, RestoreRefused } from "./ops/restore-json.ts";

const SIDECARS = ["-wal", "-shm"];

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

function describe(path: string): string {
  const { size, mtime } = statSync(path);
  return `${path.split("/").pop()}  ${(size / 1024).toFixed(0)} KB  ${mtime.toISOString().slice(0, 16).replace("T", " ")}`;
}

function main(): void {
  const config = loadConfig();
  const args = process.argv.slice(2);
  const backups = listBackups(config.backupDir);

  if (args.includes("--help") || args.length === 0) {
    console.log(
      `\nRestore a backup over the live database.\n\n` +
      `  --list            show what is available\n` +
      `  --latest          restore the most recent backup\n` +
      `  <path>            restore a specific file\n` +
      `  --to-json <file>   write the whole household as a JSON export (the app may run)\n` +
      `  --from-json <file> load a household JSON export into an empty database\n\n` +
      `The live database is kept as <database>.replaced-<timestamp> either way.\n` +
      `Stop the app first.\n`,
    );
    return;
  }

  if (args.includes("--to-json")) {
    const file = args[args.indexOf("--to-json") + 1];
    if (!file || file.startsWith("--")) fail("Pass the file to write: --to-json <file>.");
    try {
      const out = exportHouseholdJson(config.databasePath, file);
      console.log(`\n  wrote ${out.path} (${(out.bytes / 1024).toFixed(0)} KB): the whole household, for --from-json\n`);
    } catch (error) {
      if (error instanceof RestoreRefused) fail(error.message);
      throw error;
    }
    return;
  }

  if (args.includes("--from-json")) {
    restoreJson(config.databasePath, args[args.indexOf("--from-json") + 1], args.includes("--force"));
    return;
  }

  if (args.includes("--list")) {
    if (backups.length === 0) fail(`No backups in ${config.backupDir}.`);
    console.log(`\n${backups.length} backup(s) in ${config.backupDir}:\n`);
    for (const b of backups) console.log(`  ${describe(b.path)}`);
    console.log();
    return;
  }

  const chosen = args.includes("--latest") ? backups[0]?.path : args.find((a) => !a.startsWith("--"));
  if (!chosen) fail("Nothing to restore. Pass --latest or a path, or --list to see what there is.");
  if (!existsSync(chosen)) fail(`No such file: ${chosen}`);

  /*
   * A running instance holds the WAL open, and replacing the file underneath it
   * is how one bad afternoon becomes two. This is a weak check — it only sees
   * the sidecars — but it catches the common mistake, and the cost of being
   * wrong here is the whole ledger.
   */
  const live = config.databasePath;
  if (existsSync(`${live}-wal`) && statSync(`${live}-wal`).size > 0) {
    console.warn(
      `\n⚠  ${live}-wal is not empty, which usually means the app is still running\n` +
      `   or was killed mid-write. Stop it first, then run this again.\n`,
    );
    if (!args.includes("--force")) {
      fail("Refusing to restore over a database that may still be open. Use --force to override.");
    }
  }

  /*
   * Keep what is being replaced. It may be the only copy of the last few hours.
   *
   * SECURITY-OPS-22 · After a crash those last few hours are not in the main
   * file at all: they are in the -wal, committed but not yet checkpointed. This
   * used to rename the main file and then delete the sidecars, which kept a
   * bare file that could not even be opened ("no such table") and threw away
   * exactly the writes the comment above promises to keep. So the sidecars now
   * move with it, under the names SQLite itself looks for (<kept>-wal), and the
   * kept copy is opened once so SQLite replays the journal into it and the
   * .replaced file stands on its own. If that open fails, nothing is lost — the
   * journal is still beside it — and the message says so.
   */
  let replaced: string | null = null;
  if (existsSync(live)) {
    const kept = `${live}.replaced-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    renameSync(live, kept);
    for (const suffix of SIDECARS) {
      if (existsSync(`${live}${suffix}`)) renameSync(`${live}${suffix}`, `${kept}${suffix}`);
    }
    try {
      const old = new DatabaseSync(kept);
      old.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      old.close();
      for (const suffix of SIDECARS) rmSync(`${kept}${suffix}`, { force: true });
    } catch (error) {
      console.warn(
        `  could not fold the journal into the kept copy (${(error as Error).message});\n` +
        `  its -wal and -shm are kept beside it — do not separate them.`,
      );
    }
    console.log(`  kept the current database as ${kept.split("/").pop()}`);
    replaced = kept;
  }
  // The whole point: a stale journal against a fresh database reads as corruption.
  // Any sidecar still here has no main file to belong to (the database was
  // already missing), so there is nothing of value in it to keep.
  for (const suffix of SIDECARS) rmSync(`${live}${suffix}`, { force: true });

  /*
   * WEB-71 (weekly 23-12) · On a new machine the data folder is not there yet,
   * and the copy failed with a bare ENOENT and a stack trace: the one moment a
   * restore must work. --from-json already made the folder; this now does too.
   */
  mkdirSync(dirname(live), { recursive: true, mode: 0o700 });
  copyFileSync(chosen, live);
  console.log(`  restored ${chosen.split("/").pop()}`);

  // Read it back rather than trusting the copy. R40.2's whole argument is that
  // a backup nobody has opened is a hope, not a backup.
  const db = openDatabase({ path: live, verbose: false });
  /*
   * DPDP · A backup from before somebody was erased must not bring them back.
   * Every erasure request, and the security log, come across from the
   * database just replaced, and each completed erasure runs again.
   */
  if (replaced) {
    const { carried, reapplied } = reapplyErasures(db, replaced);
    if (carried > 0) console.log(`  carried ${carried} erasure request(s) across; ran ${reapplied} again`);
  }
  const totals = controlTotals(db);
  db.close();

  console.log(
    `\n  ${totals.counts.transactions} transactions · ${totals.counts.accounts} accounts · ` +
    `${totals.counts.events} events\n` +
    `  transactions sum to ${formatPaise(totals.transactionTotal)}\n\n` +
    `  Start the app and check the health page.\n`,
  );
}

/** OPS-40 · `--from-json <file>`: a household export into an empty database. */
function restoreJson(live: string, file: string | undefined, force: boolean): void {
  if (!file || file.startsWith("--")) fail("Pass the export file: --from-json <file>.");
  if (!existsSync(file)) fail(`No such file: ${file}`);
  try {
    const exported = parseHouseholdExport(readFileSync(file, "utf8"));
    const result = restoreFromJson(exported, live, new Date(), { force });
    if (result.replaced) console.log(`  kept the empty database that was there as ${result.replaced.split("/").pop()}`);
    console.log(
      `  restored ${file.split("/").pop()} (loaded at schema version ${result.loadedAt}, then migrated)\n\n` +
      `  ${result.totals.counts.transactions} transactions · ${result.totals.counts.accounts} accounts · ` +
      `${result.totals.counts.events} events\n` +
      `  transactions sum to ${formatPaise(result.totals.transactionTotal)}\n\n` +
      `  Passwords, sessions and tokens are never in an export: each member needs a\n` +
      `  password link (or SSO) to sign in again. See "Password links" in docs/operations.md.\n` +
      `  Start the app and check the health page.\n`,
    );
  } catch (error) {
    if (error instanceof RestoreRefused) fail(error.message);
    throw error;
  }
}

main();
