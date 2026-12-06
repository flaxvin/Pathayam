/**
 * td 06-12 · An import preview keeps the statement's minor units. A KWD
 * statement is read in fils ("-12.345" is -12,345), but the preview stored
 * only the records, and its count and its "Import these rows" ran them as
 * hundredths: every row of a KWD, BHD or OMR file was staged ten times over
 * (KWD 12.345 became KWD 123.450).
 *
 * Fictional rows throughout.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { queryAll } from "../db/db.ts";
import { createAccount } from "../domain/accounts.ts";
import { recordFxRate } from "../domain/assets.ts";
import { startTestApp, seedMember, freshDb } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

test("td 06-12 · a KWD CSV confirmed from its preview is staged in fils, not ten times over", async () => {
  const db = freshDb();
  seedMember(db);
  recordFxRate(db, { base: "KWD", quote: "INR", rate: 273.4567, asOf: "2026-11-01", source: "t" });
  const kwd = createAccount(db, actor, {
    name: "ZZ Dinar", kind: "budget", subtype: "savings", currency: "KWD", openingDate: "2026-11-01",
  }).id;
  const app = await startTestApp(db);
  try {
    const csv = "Date,Narration,Amount\n15-11-2026,ZZ GROCER,-12.345\n16-11-2026,ZZ SALARY,250.5";
    const res = await app.post("/import", { account_id: kwd, csv, file_name: "zz.csv", preview: "1" });
    assert.equal(res.status, 303);
    const where = res.headers.get("location")!.split("?")[0]!;
    assert.match(where, /^\/import\/preview\//);
    const done = await app.post(`${where}/confirm`);
    assert.equal(done.status, 303);
    const amounts = queryAll<{ amount: number }>(db, `SELECT amount FROM staged_transactions ORDER BY amount`)
      .map((r) => r.amount);
    assert.deepEqual(amounts, [-12345, 250500]);
  } finally {
    await app.close();
  }
});
