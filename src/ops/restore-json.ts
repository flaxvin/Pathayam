/**
 * OPS-40 · Restore a household JSON export into a fresh database.
 *
 * F15.2 promised the JSON export was "re-importable into this app", and for a
 * long time nothing imported it: restore.ts took only a SQLite backup. This is
 * the importer, behind `restore.ts --from-json <file>`.
 *
 * What it will and will not do:
 *
 * - Only a household export. A member's own download (/export.json) carries a
 *   `scope` and leaves out every other member's private accounts and budgets;
 *   restoring it as "the household" would lose them without a word. Refused.
 * - Only into an empty database. A JSON file is a whole household, not a patch,
 *   and merging two ledgers is not something a restore should guess at. A
 *   database with anything in it is refused; use the SQLite restore over it.
 * - The rows load under the schema they were written in (`schemaVersion`, the
 *   exporting database's user_version), then migrate forward the way a backup
 *   would. A file without one (exports before OPS-40) loads at this build's
 *   schema, and a column this build does not have is refused by name.
 * - Before anything is kept, the loaded rows are checked against the file's own
 *   control totals and for rows pointing at something the file does not hold.
 *   Any difference and nothing is written: the work happens in a scratch file
 *   beside the database, which only takes the database's place once it passes.
 */

import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrate, openDatabase, queryAll, queryValue, type DB } from "../db/db.ts";
import { MIGRATIONS } from "../db/schema.ts";
import { COUNTED_TABLES, CONTROL_SUMS, controlTotals, writeExport, type ControlTotals } from "./backup.ts";

type Row = Record<string, unknown>;
type SqlValue = string | number | bigint | null | Uint8Array;

export interface HouseholdExport {
  format: "pathayam-export";
  version: number;
  schemaVersion?: number;
  controlTotals: Partial<ControlTotals> & { counts: Record<string, number> };
  data: Record<string, Row[]>;
}

/** A restore that will not go ahead, with the reason in words for the operator. */
export class RestoreRefused extends Error {}

const SIDECARS = ["-wal", "-shm"];

function tablesOf(db: DB): string[] {
  return queryAll<{ name: string }>(db,
    `SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'`)
    .map((r) => r.name);
}

/** Reads and checks the outside of a file before any of it is loaded. */
export function parseHouseholdExport(text: string): HouseholdExport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new RestoreRefused(`The file is not JSON (${(error as Error).message}).`);
  }
  const file = parsed as Partial<HouseholdExport> & { scope?: { member?: string } };
  if (!file || typeof file !== "object" || file.format !== "pathayam-export") {
    throw new RestoreRefused(`The file is not a Pathayam export (its "format" is not "pathayam-export").`);
  }
  if (file.version !== 1) {
    throw new RestoreRefused(`The file is export format version ${String(file.version)}; this build reads version 1.`);
  }
  if (file.scope !== undefined) {
    throw new RestoreRefused(
      "The file is one member's export (/export.json), not the household's. It leaves out every other " +
      "member's private accounts and budgets, so restoring it as the household would lose them. Refused. " +
      "Restore the household from a SQLite backup or a household export instead.",
    );
  }
  if (!file.data || typeof file.data !== "object" || !file.controlTotals?.counts) {
    throw new RestoreRefused(`The file has no "data" or no "controlTotals", so it cannot be checked. Refused.`);
  }
  if (file.schemaVersion !== undefined &&
      (!Number.isInteger(file.schemaVersion) || file.schemaVersion < 1)) {
    throw new RestoreRefused(`The file's schemaVersion (${String(file.schemaVersion)}) is not a schema version.`);
  }
  if ((file.schemaVersion ?? 0) > MIGRATIONS.length) {
    throw new RestoreRefused(
      `The file was written at schema version ${file.schemaVersion}, and this build only knows ` +
      `${MIGRATIONS.length}. Update the app first, then restore.`,
    );
  }
  return file as HouseholdExport;
}

/**
 * Empties every table and loads the export's rows as they are. Foreign keys
 * must already be off (the pragma does nothing inside a transaction), and the
 * caller owns the transaction. Attachments' bytes come back from base64.
 *
 * Shared with src/ops/export-restore.test.ts, which loads member exports too.
 */
export function loadExportRows(db: DB, exported: { data: Record<string, Row[]> }): void {
  const tables = tablesOf(db);
  for (const table of tables) db.exec(`DELETE FROM "${table}"`);
  for (const [table, rows] of Object.entries(exported.data)) {
    if (!tables.includes(table)) {
      throw new RestoreRefused(`The file has a table "${table}" this database does not. Refused.`);
    }
    if (!Array.isArray(rows)) throw new RestoreRefused(`The file's "${table}" is not a list of rows. Refused.`);
    const known = new Set(queryAll<{ name: string }>(db, `PRAGMA table_info("${table}")`).map((c) => c.name));
    for (const row of rows) {
      const columns = Object.keys(row);
      const unknown = columns.find((c) => !known.has(c));
      if (unknown) {
        throw new RestoreRefused(`The file's "${table}" rows have a column "${unknown}" this database does not. Refused.`);
      }
      const values = columns.map((c) =>
        table === "attachments" && c === "bytes" && typeof row[c] === "string"
          ? Buffer.from(row[c] as string, "base64")
          : row[c]) as SqlValue[];
      db.prepare(
        `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(",")})
         VALUES (${columns.map(() => "?").join(",")})`,
      ).run(...values);
    }
  }
}

/**
 * The file's control totals against what was loaded, at the file's schema:
 * every count and total the file states, over the tables that exist here.
 */
export function totalsDifferences(db: DB, expected: HouseholdExport["controlTotals"]): string[] {
  const tables = new Set(tablesOf(db));
  const out: string[] = [];
  for (const [table, count] of Object.entries(expected.counts)) {
    const actual = tables.has(table) ? queryValue<number>(db, `SELECT COUNT(*) FROM "${table}"`) ?? 0 : 0;
    if (actual !== count) out.push(`${table}: the file says ${count} rows, ${actual} loaded`);
  }
  const sums: [string, string, string][] = [
    ...Object.entries(CONTROL_SUMS).map(([key, [table, column]]) =>
      [key, table, `COALESCE(SUM(${column}),0)`] as [string, string, string]),
    ["eventCount", "events", "COUNT(*)"],
    ["maxEventSeq", "events", "COALESCE(MAX(seq),0)"],
  ];
  for (const [key, table, expression] of sums) {
    const want = (expected as Record<string, unknown>)[key];
    if (typeof want !== "number") continue;
    const actual = tables.has(table) ? queryValue<number>(db, `SELECT ${expression} FROM "${table}"`) ?? 0 : 0;
    if (actual !== want) out.push(`${key}: the file says ${want}, ${actual} loaded`);
  }
  return out;
}

function danglingReferences(db: DB): string[] {
  const out = new Map<string, number>();
  for (const v of queryAll<{ table: string; parent: string }>(db, "PRAGMA foreign_key_check")) {
    const key = `${v.table} -> ${v.parent}`;
    out.set(key, (out.get(key) ?? 0) + 1);
  }
  return [...out].map(([k, n]) => `${k} (${n} row${n === 1 ? "" : "s"})`);
}

/**
 * Anything a household put there: a row in any counted table, other than the
 * household budget every migrated database starts with. A database file that
 * does not exist, or was never migrated, is empty.
 */
export function databaseHasData(path: string): boolean {
  if (!existsSync(path)) return false;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = new Set(tablesOf(db));
    for (const table of COUNTED_TABLES) {
      if (!tables.has(table)) continue;
      const sql = table === "budgets"
        ? `SELECT COUNT(*) FROM budgets WHERE id <> 'budget-household'`
        : `SELECT COUNT(*) FROM "${table}"`;
      if ((queryValue<number>(db, sql) ?? 0) > 0) return true;
    }
    return false;
  } finally {
    db.close();
  }
}

export interface JsonRestoreResult {
  /** The schema version the rows were loaded under before migrating. */
  loadedAt: number;
  /** Where an empty database that stood at the path was moved, if one did. */
  replaced: string | null;
  totals: ControlTotals;
}

function removeWithSidecars(path: string): void {
  for (const suffix of ["", ...SIDECARS]) rmSync(`${path}${suffix}`, { force: true });
}

/**
 * Restore `exported` to `targetPath`, which must hold no household data. The
 * database at the path is untouched unless every check passes.
 */
/**
 * True when `<path>-wal` is there and not empty: the app most likely has the
 * database open, or was killed mid-write. A weak check, since it only sees the
 * sidecar, but the one the SQLite restore makes.
 */
export function walInUse(path: string): boolean {
  return existsSync(`${path}-wal`) && statSync(`${path}-wal`).size > 0;
}

export function restoreFromJson(
  exported: HouseholdExport, targetPath: string, now = new Date(), opts: { force?: boolean } = {},
): JsonRestoreResult {
  /*
   * PRIV-62 (weekly 16-12) · The database at the path is renamed aside below.
   * With the app running it keeps writing to the renamed file until it is
   * restarted, and everything entered meanwhile is in neither. The SQLite
   * restore refuses a non-empty -wal unless --force; this now does too.
   */
  if (walInUse(targetPath) && !opts.force) {
    throw new RestoreRefused(
      `${targetPath}-wal is not empty, which usually means the app is still running or was killed ` +
      "mid-write. Refusing to restore over a database that may still be open, so nothing was changed. " +
      "Stop the app first, then run this again, or use --force to override.",
    );
  }
  if (databaseHasData(targetPath)) {
    throw new RestoreRefused(
      `${targetPath} already holds a household. Restoring from JSON only fills an empty database, ` +
      "so nothing was changed. Point DATABASE_PATH at a new file, or move this one aside first.",
    );
  }
  const loadedAt = exported.schemaVersion ?? MIGRATIONS.length;
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const scratch = `${targetPath}.from-json-${stamp}`;
  removeWithSidecars(scratch);
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });

  try {
    // openDatabase would migrate to the latest schema at once; this stops at
    // the file's, so its rows go in under the columns they were written for.
    const db = new DatabaseSync(scratch);
    chmodSync(scratch, 0o600); // WEB-4 · the household's alone, as openDatabase makes it
    try {
      db.exec("PRAGMA journal_mode = WAL");
      migrate(db, false, loadedAt);
      db.exec("PRAGMA foreign_keys = OFF");
      db.exec("BEGIN");
      try {
        loadExportRows(db, exported);
        const dangling = danglingReferences(db);
        if (dangling.length > 0) {
          throw new RestoreRefused(`Rows in the file point at records it does not hold: ${dangling.join("; ")}. Refused.`);
        }
        const differences = totalsDifferences(db, exported.controlTotals);
        if (differences.length > 0) {
          throw new RestoreRefused(
            `What loaded does not match the file's control totals, so nothing was restored:\n  ` +
            differences.join("\n  "),
          );
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      db.exec("PRAGMA foreign_keys = ON");
      migrate(db, false);
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
  } catch (error) {
    removeWithSidecars(scratch);
    throw error;
  }

  // An empty database at the path (one the app created on a first start) is
  // kept beside it, as the SQLite restore keeps what it replaces.
  let replaced: string | null = null;
  if (existsSync(targetPath)) {
    replaced = `${targetPath}.replaced-${stamp}`;
    renameSync(targetPath, replaced);
    for (const suffix of SIDECARS) {
      if (existsSync(`${targetPath}${suffix}`)) renameSync(`${targetPath}${suffix}`, `${replaced}${suffix}`);
    }
  }
  for (const suffix of SIDECARS) rmSync(`${scratch}${suffix}`, { force: true });
  renameSync(scratch, targetPath);

  const db = openDatabase({ path: targetPath, verbose: false });
  try {
    return { loadedAt, replaced, totals: controlTotals(db) };
  } finally {
    db.close();
  }
}

/**
 * OPS-41 · `restore.ts --to-json <file>`: the whole household as a JSON export
 * that `--from-json` takes back. The member download (/export.json) is one
 * member's view and is refused by the restore, so this is how an operator
 * makes the file. It never overwrites an existing file.
 */
export function exportHouseholdJson(databasePath: string, file: string): { path: string; bytes: number } {
  if (existsSync(file)) throw new RestoreRefused(`${file} already exists; choose a new file name.`);
  if (!existsSync(databasePath)) throw new RestoreRefused(`No database at ${databasePath}.`);
  const db = openDatabase({ path: databasePath, verbose: false });
  try {
    return writeExport(db, file);
  } finally {
    db.close();
  }
}
