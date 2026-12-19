/**
 * B105 · Migrations, run against a database that has something in it.
 *
 * Every other test in the suite starts from an empty database, which makes a
 * whole class of migration bug invisible: rebuilding a table behaves quite
 * differently when other tables hold rows pointing at it. Migration 0026 passed
 * the whole suite and then failed on the first real database it met.
 *
 * So this stops at the version before each rebuild, writes rows into the tables
 * that reference the table about to be rebuilt, and applies the rest.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "./db.ts";
import { MIGRATIONS } from "./schema.ts";

/** The migrations that rebuild a table, by the version they arrive at. */
const REBUILDS = MIGRATIONS
  .map((m, i) => ({ name: m.name, version: i + 1, rebuilds: Boolean(m.rebuildsTable) }))
  .filter((m) => m.rebuilds);

function open(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

describe("B105 · a rebuild survives a database with data in it", () => {
  test("at least one migration is marked as rebuilding a table", () => {
    // If this ever goes to zero the tests below are vacuous, and silently so.
    assert.ok(REBUILDS.length > 0, "expected at least one rebuildsTable migration");
  });

  for (const rebuild of REBUILDS) {
    test(`${rebuild.name} · applies over existing accounts and their children`, () => {
      const db = open();
      migrate(db, false, rebuild.version - 1);

      // An account, and a row in each table that points at one. These are the
      // rows whose foreign keys a DROP TABLE on the parent would fault.
      db.exec(`
        INSERT INTO members (id,email,name,created_at)
          VALUES ('m1','ravi@example.com','Ravi','2026-01-01T00:00:00+05:30');
        INSERT INTO accounts (id,name,kind,subtype,opening_balance,opening_date,created_at)
          VALUES ('a1','Joint current','budget','savings',5000000,'2026-01-01','2026-01-01T00:00:00+05:30');
        INSERT INTO accounts (id,name,kind,subtype,opening_balance,opening_date,created_at)
          VALUES ('a2','Card','credit','credit_card',-100000,'2026-01-01','2026-01-01T00:00:00+05:30');
        INSERT INTO category_groups (id,name,kind,sort,created_at)
          VALUES ('g1','Spending','normal',1,'2026-01-01T00:00:00+05:30');
        INSERT INTO categories (id,group_id,name,sort,created_at)
          VALUES ('c1','g1','Groceries',1,'2026-01-01T00:00:00+05:30');
        INSERT INTO transactions (id,account_id,date,amount,category_id,created_at,updated_at)
          VALUES ('t1','a1','2026-01-05',-250000,'c1',
                  '2026-01-05T00:00:00+05:30','2026-01-05T00:00:00+05:30');
        INSERT INTO transactions (id,account_id,date,amount,category_id,created_at,updated_at)
          VALUES ('t2','a2','2026-01-06',-150000,'c1',
                  '2026-01-06T00:00:00+05:30','2026-01-06T00:00:00+05:30');
      `);

      migrate(db, false);

      assert.equal(
        (db.prepare(`PRAGMA foreign_key_check`).all() as unknown[]).length, 0,
        "the rebuild left rows pointing at nothing",
      );
      // Enforcement must be back on afterwards, or every later write is unguarded.
      assert.equal(
        (db.prepare(`PRAGMA foreign_keys`).get() as { foreign_keys: number }).foreign_keys, 1,
      );
      // The data came through, and the children still resolve.
      assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM accounts`).get() as { n: number }).n, 2);
      assert.equal(
        (db.prepare(
          `SELECT COUNT(*) AS n FROM transactions t JOIN accounts a ON a.id = t.account_id`,
        ).get() as { n: number }).n,
        2,
      );
      db.close();
    });
  }

  test("the rollup triggers on accounts survive the rebuild", () => {
    // B74's ground: a rebuild drops the table's triggers with it, and without
    // them the month cache goes stale the moment an account changes.
    const db = open();
    migrate(db, false);
    const triggers = (db.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'accounts'`,
    ).all() as { name: string }[]).map((r) => r.name).sort();
    assert.deepEqual(triggers, ["trg_rollup_account_insert", "trg_rollup_account_update"]);
    db.close();
  });
});

describe("H2.2 · rescuing an account private to nobody", () => {
  /**
   * Found in a live database, not imagined: an account set private with no holder
   * is filtered out for every member, so its balance, its transactions and any
   * schedule paying from it all disappear — and it cannot be put right through
   * the app, because fixing it would require seeing it.
   */
  test("the migration makes it visible again rather than leaving it lost", () => {
    const db = open();
    migrate(db, false, 33);

    db.exec(`
      INSERT INTO members (id,email,name,created_at)
        VALUES ('m1','a@example.com','A','2026-01-01T00:00:00+05:30');
      INSERT INTO budgets (id,kind,member_id,name,created_at)
        VALUES ('b-mine','personal','m1','A','2026-01-01T00:00:00+05:30');
      INSERT INTO accounts (id,name,kind,subtype,opening_balance,opening_date,created_at,visibility,budget_id)
        VALUES ('lost','HDFC Savings','budget','savings',5000000,'2026-01-01',
                '2026-01-01T00:00:00+05:30','private','b-mine');
      INSERT INTO accounts (id,name,kind,subtype,opening_balance,opening_date,created_at,visibility,holder_member_id)
        VALUES ('kept','Her gold','tracking','asset',100000,'2026-01-01',
                '2026-01-01T00:00:00+05:30','private','m1');
    `);

    migrate(db, false);

    const rows = db.prepare(
      `SELECT id, visibility FROM accounts ORDER BY id`,
    ).all() as { id: string; visibility: string }[];
    const byId = new Map(rows.map((r) => [r.id, r.visibility]));

    assert.equal(byId.get("lost"), "household", "private to nobody is made visible");
    assert.equal(byId.get("kept"), "private", "and one with a holder is left alone");
    db.close();
  });
});

describe("TAX-65 · 0097 rebuilds instruments for business-trust units", () => {
  test("every column and the rows pointing at it come through; the new kind is accepted, a made-up one is not", () => {
    const db = open();
    const at = MIGRATIONS.findIndex((m) => m.name === "0097-business-trust-units");
    assert.ok(at > 0);
    migrate(db, false, at);
    db.exec(`
      INSERT INTO accounts (id,name,kind,subtype,opening_balance,opening_date,created_at)
        VALUES ('a1','Demat','tracking','investment',0,'2026-01-01','2026-01-01T00:00:00+05:30');
      INSERT INTO instruments (id,name,kind,symbol,isin,currency,provider,manual_only,refresh,created_at,
                               asset_class,region,listed,gf_price,gf_price_date)
        VALUES ('i1','Fictional Industries','equity','FICT','INE000A01010','INR','manual',1,'weekly',
                '2026-01-01T00:00:00+05:30','equity','domestic',1,123450000,'2018-01-31');
      INSERT INTO holdings (id,account_id,instrument_id,created_at)
        VALUES ('h1','a1','i1','2026-01-01T00:00:00+05:30');
      INSERT INTO prices (instrument_id,as_of,price,source,fetched_at)
        VALUES ('i1','2026-01-02',150000000,'manual','2026-01-02T00:00:00+05:30');
    `);
    const before = db.prepare(`SELECT * FROM instruments WHERE id = 'i1'`).get();
    migrate(db, false);
    assert.deepEqual(db.prepare(`SELECT * FROM instruments WHERE id = 'i1'`).get(), before);
    assert.equal((db.prepare(`PRAGMA foreign_key_check`).all() as unknown[]).length, 0);
    assert.equal(
      (db.prepare(`SELECT COUNT(*) AS n FROM holdings h JOIN instruments i ON i.id = h.instrument_id`).get() as { n: number }).n, 1,
    );
    db.exec(`INSERT INTO instruments (id,name,kind,created_at)
               VALUES ('i2','Fictional REIT','business-trust','2026-01-01T00:00:00+05:30')`);
    assert.throws(() => db.exec(`INSERT INTO instruments (id,name,kind,created_at)
               VALUES ('i3','Nonsense','reit','2026-01-01T00:00:00+05:30')`), /CHECK/);
    assert.ok((db.prepare(`SELECT 1 AS x FROM sqlite_master WHERE name = 'idx_instruments_isin'`).get()));
    db.close();
  });
});
