/**
 * Export -> restore, end to end, on the 36-month scenario household.
 *
 * The backup tests prove the SQLite copy restores. This proves the JSON file
 * is a complete record too: every row of every household table, loaded into an
 * empty database of the same schema, comes back identical. And a member's own
 * download (/export.json) loads without a row naming something the file does
 * not hold, while keeping every record that member sees on screen.
 */

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, queryAll, type DB } from "../db/db.ts";
import { simulateHousehold } from "../sim/scenario.ts";
import { exportEverything, NEVER_EXPORTED, EPHEMERAL } from "./backup.ts";
import { exportForMember } from "./member-export.ts";
import { memberScope } from "../domain/member-scope.ts";

type Row = Record<string, unknown>;

function tablesOf(db: DB): string[] {
  return queryAll<{ name: string }>(db,
    `SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'`)
    .map((r) => r.name);
}

/** Loads an export's rows into a freshly migrated, emptied database. */
function restoreJson(exported: { data: Record<string, Row[]> }): DB {
  const db = openDatabase({ path: ":memory:", verbose: false });
  db.exec("PRAGMA foreign_keys = OFF");
  for (const table of tablesOf(db)) db.exec(`DELETE FROM "${table}"`);
  for (const [table, rows] of Object.entries(exported.data)) {
    for (const row of rows) {
      const columns = Object.keys(row);
      const values = columns.map((c) =>
        table === "attachments" && c === "bytes" && typeof row[c] === "string"
          ? Buffer.from(row[c] as string, "base64")
          : row[c]) as (string | number | null | Uint8Array)[];
      db.prepare(
        `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(",")})
         VALUES (${columns.map(() => "?").join(",")})`,
      ).run(...values);
    }
  }
  return db;
}

function sortedRows(db: DB, table: string): string[] {
  return queryAll<Row>(db, `SELECT * FROM "${table}"`)
    .map((r) => JSON.stringify(Object.entries(r).map(([k, v]) =>
      [k, v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v, typeof v])))
    .sort();
}

function danglingReferences(db: DB): string[] {
  const out = new Map<string, number>();
  for (const v of queryAll<{ table: string; parent: string; fkid: number }>(db, "PRAGMA foreign_key_check")) {
    const column = queryAll<{ id: number; from: string }>(db, `PRAGMA foreign_key_list("${v.table}")`)
      .filter((f) => f.id === v.fkid).map((f) => f.from).join("+");
    const key = `${v.table}.${column} -> ${v.parent}`;
    out.set(key, (out.get(key) ?? 0) + 1);
  }
  return [...out].map(([k, n]) => `${k} (${n})`);
}

describe("export -> restore, end to end", () => {
  let db: DB;
  before(() => {
    db = openDatabase({ path: ":memory:", verbose: false });
    ensureHousehold(db);
    simulateHousehold(db);
  });

  test("the household export restores every row of every table it carries, unchanged", () => {
    const exported = JSON.parse(JSON.stringify(exportEverything(db))) as { data: Record<string, Row[]> };
    const restored = restoreJson(exported);
    for (const table of tablesOf(db)) {
      if (!(table in exported.data)) {
        assert.ok(NEVER_EXPORTED.includes(table) || EPHEMERAL.includes(table),
          `${table} is neither exported nor deliberately left out`);
        continue;
      }
      assert.deepEqual(sortedRows(restored, table), sortedRows(db, table), `${table} differs after restore`);
    }
    assert.deepEqual(danglingReferences(restored), []);
    restored.close();
  });

  test("each member's export restores with nothing pointing outside the file, and keeps what they see", () => {
    const members = queryAll<{ id: string; name: string }>(db, `SELECT id, name FROM members`);
    assert.ok(members.length >= 4);
    for (const member of members) {
      const exported = JSON.parse(JSON.stringify(exportForMember(db, member.id))) as { data: Record<string, Row[]> };
      const restored = restoreJson(exported);
      assert.deepEqual(danglingReferences(restored), [], `${member.name}'s export`);

      const scope = memberScope(db, member.id);
      const sets: [keyof typeof scope, string][] = [
        ["budgets", "budgets"], ["accounts", "accounts"], ["groups", "category_groups"],
        ["categories", "categories"], ["transactions", "transactions"], ["cards", "cards"],
        ["schedules", "schedules"], ["goals", "goals"], ["holdings", "holdings"], ["lots", "lots"],
        ["loans", "loans"], ["familyLoans", "family_loans"], ["policies", "insurance_policies"],
      ];
      for (const [set, table] of sets) {
        const hidden = scope[set] as Set<string>;
        const held = new Set(exported.data[table]!.map((r) => String(r.id)));
        const missing = queryAll<{ id: string }>(db, `SELECT id FROM ${table}`)
          .filter((r) => !hidden.has(r.id) && !held.has(r.id)).length;
        assert.equal(missing, 0, `${member.name} sees ${missing} ${table} on screen that are not in the export`);
      }
      // A loan's page lists every payment against it (listPayments).
      const payments = new Set(exported.data.loan_payments!.map((r) => String(r.id)));
      const unpaid = queryAll<{ id: string; loan_id: string }>(db, `SELECT id, loan_id FROM loan_payments`)
        .filter((p) => !scope.loans.has(p.loan_id) && !payments.has(p.id)).length;
      assert.equal(unpaid, 0, `${member.name} sees ${unpaid} loan payments on a loan's page that are not in the export`);
      restored.close();
    }
  });
});
