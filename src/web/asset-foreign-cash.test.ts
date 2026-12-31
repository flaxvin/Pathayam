/**
 * ENGINE-92 (top-down 31-12-2026) · A hand-valued asset bought, added to or
 * sold with a cash account kept in another currency. What was paid and the
 * proceeds are typed in the screen's currency and a transaction takes its
 * amount in its account's own: a ₹10,00,000 plot paid from a dollar account
 * left it as $10,00,000 (₹8.5 crore in the budget at 85), ₹50,000 added to it
 * left as $50,000, and ₹12,00,000 of proceeds arrived as $12,00,000. Refused
 * now, naming the account; a rupee account works as before.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { recordFxRate, createAssetAccount, recordValuation } from "../domain/assets.ts";
import { queryAll, type DB } from "../db/db.ts";

const ravi = { memberId: "m-ravi", source: "ui" as const };

function household() {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2026-01-01", source: "t" });
  const usd = createAccount(db, ravi, {
    name: "ZZ Dollar Account", kind: "budget", subtype: "savings", currency: "USD", openingBalance: 0, openingDate: "2026-01-01",
  });
  const inr = createAccount(db, ravi, {
    name: "ZZ Rupee Account", kind: "budget", subtype: "savings", openingBalance: 50_00_000_00, openingDate: "2026-01-01",
  });
  const plot = createAssetAccount(db, ravi, { name: "ZZ Plot", subtype: "physical" });
  recordValuation(db, ravi, { accountId: plot.id, value: 10_00_000_00, asOf: "2026-01-02" });
  return { db, usd, inr, plot };
}
const amounts = (db: DB, accountId: string) =>
  queryAll<{ amount: number }>(db, `SELECT amount FROM transactions WHERE account_id = ? AND deleted_at IS NULL ORDER BY created_at, rowid`, accountId)
    .map((r) => r.amount);
const said = async (r: Response) => (await r.text()).replace(/\s+/g, " ");

describe("ENGINE-92 · a hand-valued asset and a cash account in another currency", () => {
  test("buying one from a dollar account is refused and no asset is made", async () => {
    const { db, usd, inr } = household();
    const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
    try {
      const body = { name: "ZZ Second Plot", subtype: "physical", value: "10,00,000", as_of: "2026-03-01" };
      const refused = await app.post("/portfolio/asset/new", { ...body, paid_from: usd.id });
      assert.equal(refused.status, 422);
      assert.ok((await said(refused)).includes("ZZ Dollar Account keeps USD, and what you paid is in INR"));
      assert.deepEqual(amounts(db, usd.id), []);
      assert.equal(queryAll(db, `SELECT id FROM accounts WHERE name = 'ZZ Second Plot'`).length, 0);

      assert.equal((await app.post("/portfolio/asset/new", { ...body, paid_from: inr.id })).status, 303);
      assert.deepEqual(amounts(db, inr.id), [-10_00_000_00]);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test("adding to one and selling it are refused on the dollar account, and work on the rupee one", async () => {
    const { db, usd, inr, plot } = household();
    const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
    try {
      const add = await app.post(`/portfolio/asset/${plot.id}/add`, { spent: "50,000", on: "2026-04-01", paid_from: usd.id });
      assert.equal(add.status, 422);
      assert.ok((await said(add)).includes("ZZ Dollar Account keeps USD, and what you paid is in INR"));
      const sold = await app.post(`/portfolio/asset/${plot.id}/dispose`, { proceeds: "12,00,000", on: "2026-05-01", into_account: usd.id });
      assert.equal(sold.status, 422);
      assert.ok((await said(sold)).includes("ZZ Dollar Account keeps USD, and what it sold for is in INR"));
      assert.ok((await app.get(`/accounts/${plot.id}`)).status === 200, "the asset is still there");
      assert.deepEqual(amounts(db, usd.id), []);

      assert.equal((await app.post(`/portfolio/asset/${plot.id}/add`, { spent: "50,000", on: "2026-04-01", paid_from: inr.id })).status, 303);
      assert.equal((await app.post(`/portfolio/asset/${plot.id}/dispose`, { proceeds: "12,00,000", on: "2026-05-01", into_account: inr.id })).status, 303);
      assert.deepEqual(amounts(db, inr.id), [-50_000_00, 12_00_000_00]);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });
});
