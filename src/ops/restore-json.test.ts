/**
 * OPS-40 · `restore.ts --from-json`: a household export back into a database.
 *
 * The 36-month scenario household is exported, written to a file, read back
 * and restored to a new database file; every row of every table the export
 * carries must come back as it was. And the refusals: a member's own export, a
 * database that already holds a household, and a file whose rows do not add up
 * to its own control totals, each of which must leave the target as it was.
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, ensureHousehold, queryAll, queryValue, type DB } from "../db/db.ts";
import { MIGRATIONS } from "../db/schema.ts";
import { simulateHousehold } from "../sim/scenario.ts";
import { writeExport, NEVER_EXPORTED, EPHEMERAL, controlTotals } from "./backup.ts";
import { exportForMember } from "./member-export.ts";
import { exportHouseholdJson, parseHouseholdExport, restoreFromJson, RestoreRefused, type HouseholdExport } from "./restore-json.ts";

type Row = Record<string, unknown>;

function tablesOf(db: DB): string[] {
  return queryAll<{ name: string }>(db,
    `SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'`)
    .map((r) => r.name);
}

function sortedRows(db: DB, table: string): string[] {
  return queryAll<Row>(db, `SELECT * FROM "${table}"`)
    .map((r) => JSON.stringify(Object.entries(r).map(([k, v]) =>
      [k, v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v, typeof v])))
    .sort();
}

describe("restore --from-json", () => {
  let live: DB;
  let dir: string;
  let exportText: string;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), "pathayam-json-restore-"));
    live = openDatabase({ path: ":memory:", verbose: false });
    ensureHousehold(live);
    simulateHousehold(live);
    const file = join(dir, "household.json");
    writeExport(live, file);
    exportText = readFileSync(file, "utf8");
  });
  after(() => {
    live.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("a household export restores every row of every table it carries, unchanged", () => {
    const target = join(dir, "restored.sqlite");
    const exported = parseHouseholdExport(exportText);
    assert.equal(exported.schemaVersion, MIGRATIONS.length);
    const result = restoreFromJson(exported, target);
    assert.equal(result.replaced, null);

    const restored = openDatabase({ path: target, verbose: false });
    try {
      assert.equal(queryValue<number>(restored, "PRAGMA user_version"), MIGRATIONS.length);
      for (const table of tablesOf(live)) {
        if (!(table in exported.data)) {
          assert.ok(NEVER_EXPORTED.includes(table) || EPHEMERAL.includes(table),
            `${table} is neither exported nor deliberately left out`);
          continue;
        }
        assert.deepEqual(sortedRows(restored, table), sortedRows(live, table), `${table} differs after restore`);
      }
      assert.deepEqual(controlTotals(restored), controlTotals(live));
      assert.deepEqual(queryAll(restored, "PRAGMA foreign_key_check"), []);
    } finally {
      restored.close();
    }
    // Nothing left over beside it but the database and its journal.
    assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("restored.sqlite.")), []);
  });

  test("an empty database the app created is filled, and kept aside as it was", () => {
    const target = join(dir, "first-start.sqlite");
    openDatabase({ path: target, verbose: false }).close();
    const result = restoreFromJson(parseHouseholdExport(exportText), target);
    assert.ok(result.replaced && existsSync(result.replaced));
    assert.equal(result.totals.counts.transactions, controlTotals(live).counts.transactions);
  });

  test("PRIV-62 · an empty database the running app has open is refused, as the SQLite restore refuses it", () => {
    const target = join(dir, "running.sqlite");
    const running = openDatabase({ path: target, verbose: false });
    try {
      assert.ok(existsSync(`${target}-wal`), "the open database has a write-ahead log");
      const before = readFileSync(target);
      assert.throws(() => restoreFromJson(parseHouseholdExport(exportText), target), (e: unknown) =>
        e instanceof RestoreRefused && /still running/.test(e.message) && /--force/.test(e.message));
      assert.deepEqual(readFileSync(target), before, "nothing was renamed or written");
      assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("running.sqlite.")), []);
    } finally {
      running.close();
    }
    // Stopped, the same file is filled.
    assert.ok(restoreFromJson(parseHouseholdExport(exportText), target).replaced);
  });

  test("a member's own export is refused", () => {
    const [member] = queryAll<{ id: string }>(live, `SELECT id FROM members LIMIT 1`);
    const text = JSON.stringify(exportForMember(live, member!.id));
    assert.throws(() => parseHouseholdExport(text), (e: unknown) =>
      e instanceof RestoreRefused && /one member's export/.test(e.message));
  });

  test("a database that already holds a household is refused and left as it was", () => {
    const target = join(dir, "busy.sqlite");
    restoreFromJson(parseHouseholdExport(exportText), target);
    const before = readFileSync(target);
    assert.throws(() => restoreFromJson(parseHouseholdExport(exportText), target), (e: unknown) =>
      e instanceof RestoreRefused && /already holds a household/.test(e.message));
    assert.deepEqual(readFileSync(target), before);
  });

  test("a file whose rows do not match its control totals is refused, and nothing is written", () => {
    const tampered = JSON.parse(exportText) as HouseholdExport;
    tampered.data.transactions = tampered.data.transactions!.slice(1);
    const target = join(dir, "tampered.sqlite");
    assert.throws(() => restoreFromJson(tampered, target), (e: unknown) =>
      e instanceof RestoreRefused && /control totals/.test(e.message) && /transactions/.test(e.message));
    assert.equal(existsSync(target), false);
    assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("tampered.sqlite")), []);
  });

  test("a file from a newer schema, or not an export at all, is refused", () => {
    const newer = JSON.parse(exportText) as HouseholdExport;
    newer.schemaVersion = MIGRATIONS.length + 1;
    assert.throws(() => parseHouseholdExport(JSON.stringify(newer)), /Update the app first/);
    assert.throws(() => parseHouseholdExport(`{"format":"something-else"}`), RestoreRefused);
    writeFileSync(join(dir, "junk.json"), "not json");
    assert.throws(() => parseHouseholdExport(readFileSync(join(dir, "junk.json"), "utf8")), RestoreRefused);
  });

  test("OPS-41 · --to-json writes, from a database file, an export that --from-json takes back", () => {
    const source = join(dir, "to-json-source.sqlite");
    const db = openDatabase({ path: source, verbose: false });
    ensureHousehold(db);
    db.close();
    const file = join(dir, "to-json.json");
    const out = exportHouseholdJson(source, file);
    assert.ok(out.bytes > 0 && existsSync(file));
    const target = join(dir, "to-json-restored.sqlite");
    restoreFromJson(parseHouseholdExport(readFileSync(file, "utf8")), target);
    assert.ok(existsSync(target));
    assert.throws(() => exportHouseholdJson(source, file), (e: unknown) =>
      e instanceof RestoreRefused && /already exists/.test((e as Error).message), "an existing file is never overwritten");
  });
});
