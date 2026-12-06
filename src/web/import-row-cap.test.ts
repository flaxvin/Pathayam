/**
 * IMPORT-2 · The import routes refuse a file over the row limit, in words,
 * before anything is staged: 20,000 rows on a household's own instance and
 * 2,000 on the public demo.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { queryOne, type DB } from "../db/db.ts";
import { createAccount } from "../domain/accounts.ts";
import { startTestApp, seedMember, freshDb } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup(): { db: DB; bank: string } {
  const db = freshDb();
  seedMember(db);
  const bank = createAccount(db, actor, {
    name: "HDFC", kind: "budget", subtype: "savings", openingDate: "2026-01-01",
  }).id;
  return { db, bank };
}

function csv(rows: number): string {
  const lines = ["Date,Narration,Amount"];
  for (let i = 0; i < rows; i++) lines.push(`02-09-2026,SHOP ${i},-${100 + i}.00`);
  return lines.join("\n");
}

const batches = (db: DB) => queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM import_batches`)!.n;
const staged = (db: DB) => queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM staged_transactions`)!.n;

test("on the demo, a CSV of 2,001 rows is refused with the limit and what to do", async () => {
  const { db, bank } = setup();
  const app = await startTestApp(db, { config: { demoMode: true } });
  try {
    const res = await app.post("/import", { account_id: bank, csv: csv(2_001) });
    assert.equal(res.status, 422);
    const page = await res.text();
    assert.match(page, /2,001 rows/);
    assert.match(page, /at most 2,000 rows/);
    assert.match(page, /date range/);
    assert.equal(batches(db), 0);
    assert.equal(staged(db), 0);
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
  }
});

test("the same file imports on a household's own instance", async () => {
  const { db, bank } = setup();
  const app = await startTestApp(db);
  try {
    const res = await app.post("/import", { account_id: bank, csv: csv(2_001) });
    assert.equal(res.status, 303);
    assert.equal(staged(db), 2_001);
  } finally {
    await app.close();
  }
});

test("a household's own instance refuses a CSV over 20,000 rows", async () => {
  const { db, bank } = setup();
  const app = await startTestApp(db);
  try {
    const res = await app.post("/import", { account_id: bank, csv: csv(20_001) });
    assert.equal(res.status, 422);
    assert.match(await res.text(), /at most 20,000 rows/);
    assert.equal(batches(db), 0);
  } finally {
    await app.close();
  }
});

test("the column-mapping step is held to the same limit", async () => {
  const { db, bank } = setup();
  const app = await startTestApp(db, { config: { demoMode: true } });
  try {
    const res = await app.post("/import/map", {
      account_id: bank, csv: csv(2_001), profile_name: "x",
      header_row: "0", date: "0", narration: "1", amount: "2", date_format: "dd-mm-yyyy",
    });
    assert.equal(res.status, 422);
    assert.match(await res.text(), /at most 2,000 rows/);
    assert.equal(batches(db), 0);
  } finally {
    await app.close();
  }
});

test("the import page says the limit before a file is chosen", async () => {
  const { db } = setup();
  const demo = await startTestApp(db, { config: { demoMode: true } });
  try {
    assert.match(await (await demo.get("/import")).text(), /up to 2,000 rows/);
  } finally {
    await demo.close();
  }
  const own = await startTestApp(db);
  try {
    assert.match(await (await own.get("/import")).text(), /up to 20,000 rows/);
  } finally {
    await own.close();
  }
});

/*
 * td 06-12 (UI-9) · The refusal is shown on the Import form. It stood on the
 * "Something went wrong" page, whose only exit is "Back to the budget".
 */
test("a file over the limit is refused on the Import form, not the error page", async () => {
  const { db, bank } = setup();
  const other = createAccount(db, actor, {
    name: "Other savings", kind: "budget", subtype: "savings", openingDate: "2026-01-01",
  }).id;
  const app = await startTestApp(db, { config: { demoMode: true } });
  try {
    for (const preview of ["1", ""]) {
      const res = await app.post("/import", { account_id: other, csv: csv(2_001), preview, file_name: "five-years.csv" });
      assert.equal(res.status, 422);
      const page = await res.text();
      assert.match(page, /<h1>Import a statement<\/h1>/);
      assert.doesNotMatch(page, /Something went wrong/);
      assert.match(page, /role="alert"[^>]*>That file has 2,001 rows, and one import takes at most 2,000 rows/);
      // The form is there to try again on, with the account still chosen.
      assert.match(page, /<form method="post" action="\/import" /);
      assert.match(page, new RegExp(`<option value="${other}" selected>`));
      assert.match(page, /name="file_name"[^>]*value="five-years\.csv"/);
    }
    const mapped = await app.post("/import/map", {
      account_id: bank, csv: csv(2_001), profile_name: "x", preview: "1",
      header_row: "0", date: "0", narration: "1", amount: "2", date_format: "dd-mm-yyyy",
    });
    assert.equal(mapped.status, 422);
    assert.match(await mapped.text(), /<h1>Import a statement<\/h1>/);
    assert.equal(batches(db), 0);
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
  }
});

test("a script that asked for JSON still gets the refusal as an error", async () => {
  const { db, bank } = setup();
  const app = await startTestApp(db, { config: { demoMode: true } });
  try {
    const res = await app.post("/import", { account_id: bank, csv: csv(2_001) }, { headers: { Accept: "application/json" } });
    assert.equal(res.status, 422);
    assert.match((await res.json() as { error: string }).error, /at most 2,000 rows/);
  } finally {
    await app.close();
  }
});
