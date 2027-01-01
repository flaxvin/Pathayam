/**
 * A purchase "paid from" an account and dated before that account's opening
 * date is asked about first: the opening balance already reflects money that
 * left before the account starts here. Recorded as a payment without a word, a
 * share bought on 10-11-2024 took ₹75,020 off a bank balance whose opening
 * figure was typed this month. Every figure is invented.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryOne } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { rupees } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import { createAssetAccount } from "../domain/assets.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function household() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const bank = createAccount(db, actor, {
    name: "Fictional Bank", kind: "budget", subtype: "savings",
    openingDate: "2026-12-01", openingBalance: rupees(3_03_575),
  }).id;
  const demat = createAssetAccount(db, actor, { name: "Fictional Demat", subtype: "investment", openingDate: "2026-12-01" }).id;
  const purchase = (over: Record<string, string>) => ({
    name: "Fictional Industries", kind: "equity", account_id: demat,
    unit_price: "1500", units: "50", fees: "20", from_account_id: bank, ...over,
  });
  const bankRows = () => queryOne<{ n: number; total: number }>(
    db, `SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total FROM transactions WHERE account_id = ? AND deleted_at IS NULL`, bank,
  )!;
  const lots = () => queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM lots`)!.n;
  return { db, bank, purchase, bankRows, lots };
}

/** The hidden fields of the form whose button carries this label. */
function formWith(page: string, label: string): Record<string, string> {
  const form = page.split("<form").find((f) => f.includes(label));
  assert.ok(form, `a form with "${label}"`);
  const fields: Record<string, string> = {};
  for (const m of form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) fields[m[1]!] = m[2]!;
  return fields;
}

describe("a purchase dated before the paying account's opening date", () => {
  test("is asked about, and nothing is written until it is answered", async () => {
    const { db, purchase, bankRows, lots } = household();
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const asked = await app.post("/portfolio/add", purchase({ trade_date: "10-11-2024" }));
      assert.equal(asked.status, 200);
      const page = await asked.text();
      assert.match(page, /Already in Fictional Bank's opening balance\?/);
      assert.match(page, /10-11-2024/);
      assert.match(page, /01-12-2026/);
      assert.equal(lots(), 0);
      assert.equal(bankRows().n, 0);

      // The default answer: the holding is added, and the bank is left alone.
      const fields = formWith(page, "Don't record a payment");
      assert.equal(fields.from_account_id, "");
      const added = await app.post("/portfolio/add", fields);
      assert.equal(added.status, 303);
      assert.equal(lots(), 1);
      assert.deepEqual({ ...bankRows() }, { n: 0, total: 0 }, "not ₹75,020 off a balance that already reflects it");
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("can still be recorded as a payment, by saying so", async () => {
    const { db, purchase, bankRows, lots } = household();
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const page = await (await app.post("/portfolio/add", purchase({ trade_date: "2024-11-10" }))).text();
      const fields = formWith(page, "Record the payment from Fictional Bank");
      assert.equal(fields.paid_before_opening, "record");
      assert.equal((await app.post("/portfolio/add", fields)).status, 303);
      assert.equal(lots(), 1);
      assert.deepEqual({ ...bankRows() }, { n: 1, total: -rupees(75_020) });
    } finally {
      await app.close();
    }
  });

  test("is not asked on or after the opening date, or with no paying account", async () => {
    const { db, purchase, bankRows, lots } = household();
    const app = await startTestApp(db, { memberId: "m" });
    try {
      assert.equal((await app.post("/portfolio/add", purchase({ trade_date: "2026-12-01" }))).status, 303);
      assert.equal(bankRows().n, 1);
      assert.equal((await app.post("/portfolio/add", purchase({ trade_date: "2024-11-10", from_account_id: "" }))).status, 303);
      assert.equal(lots(), 2);
      assert.equal(bankRows().n, 1);
    } finally {
      await app.close();
    }
  });
});
