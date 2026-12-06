/**
 * UI-11 · ₹99,99,99,99,99,999 (ten lakh crore) was taken as a grocery spend,
 * and Groceries reported itself over by as much. One transaction above ₹100
 * crore is refused now, on Add, on the edit form and on a transfer, and
 * nothing is saved. ₹100 crore itself still goes through.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { queryOne } from "../db/db.ts";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { createTransaction, getTransaction } from "../domain/transactions.ts";

const RAVI = "m-ravi";
const ravi: Actor = { memberId: RAVI, source: "ui" };

test("one transaction above ₹100 crore is refused as a slip", async () => {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  const bank = createAccount(db, ravi, { name: "SBI", kind: "budget", subtype: "savings", openingBalance: rupees(10_000) }).id;
  const rd = createAccount(db, ravi, { name: "SBI RD", kind: "budget", subtype: "savings" }).id;
  const group = createGroup(db, ravi, "Everyday").id;
  const groceries = createCategory(db, ravi, { groupId: group, name: "Groceries" }).id;
  const count = () => queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM transactions`)!.n;
  const existing = createTransaction(db, ravi, { accountId: bank, amount: rupees(-450), categoryId: groceries });
  const before = count();

  const app = await startTestApp(db, { memberId: RAVI });
  try {
    for (const amount of ["99,99,99,99,99,999", "1000000001", "1,00,00,00,000.01"]) {
      const res = await app.post("/add", {
        amount, direction: "out", account_id: bank, split_category_0: groceries,
      });
      assert.equal(res.status, 422, amount);
      assert.match(await res.text(), /more than ₹100 crore/);
    }
    const edit = await app.post(`/transaction/${existing.id}`, { amount: "99,99,99,99,99,999" });
    assert.equal(edit.status, 422);
    assert.equal(getTransaction(db, existing.id)!.amount, rupees(-450));

    const transfer = await app.post("/transfer", {
      from_account_id: bank, to_account_id: rd, amount: "2000000000",
    });
    assert.equal(transfer.status, 422);
    assert.equal(count(), before);

    const ok = await app.post("/add", {
      amount: "1,00,00,00,000", direction: "in", account_id: bank, split_category_0: "",
    });
    assert.ok(ok.status < 400, `₹100 crore itself is taken (${ok.status})`);
    assert.equal(count(), before + 1);
  } finally {
    await app.close();
  }
});

/**
 * CUR-4 · With the multi-currency module on, Transfer and a foreign-account
 * Add read their amounts by another reader, which had no ceiling: ₹2,000 crore
 * moved between two rupee accounts, and a dollar spend worth ₹8,400 crore, were
 * both taken. The ceiling is now on what each came to in the budget's currency.
 */
test("CUR-4 · with multi-currency on, a transfer and a foreign-account entry keep the ₹100 crore ceiling", async () => {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  const bank = createAccount(db, ravi, { name: "Fictional bank", kind: "budget", subtype: "savings", openingBalance: rupees(10_000) }).id;
  const rd = createAccount(db, ravi, { name: "Fictional second", kind: "budget", subtype: "savings" }).id;
  const usd = createAccount(db, ravi, { name: "Fictional US checking", kind: "budget", subtype: "savings", currency: "USD" }).id;
  const group = createGroup(db, ravi, "Everyday").id;
  const groceries = createCategory(db, ravi, { groupId: group, name: "Groceries" }).id;
  const count = () => queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM transactions`)!.n;

  const app = await startTestApp(db, { memberId: RAVI, config: { features: { multiCurrency: true } } });
  try {
    const transfer = await app.post("/transfer", { from_account_id: bank, to_account_id: rd, amount: "2000000000" });
    assert.equal(transfer.status, 422);
    assert.match(await transfer.text(), /more than ₹100 crore/);

    // $10 crore at 84 is ₹840 crore: under the ceiling as a number of dollars, over it in the budget.
    const spend = await app.post("/add", {
      amount: "100000000", direction: "out", account_id: usd, split_category_0: groceries, fx_rate: "84",
    });
    assert.equal(spend.status, 422);
    assert.match(await spend.text(), /more than ₹100 crore/);

    const across = await app.post("/transfer", {
      from_account_id: bank, to_account_id: usd, from_amount: "2000000000", amount: "23000000",
    });
    assert.equal(across.status, 422);
    assert.equal(count(), 0, "nothing was kept");

    const ok = await app.post("/transfer", { from_account_id: bank, to_account_id: rd, amount: "1,00,00,00,000" });
    assert.ok(ok.status < 400, `₹100 crore itself is taken (${ok.status})`);
    const fine = await app.post("/add", {
      amount: "1,000", direction: "out", account_id: usd, split_category_0: groceries, fx_rate: "84",
    });
    assert.ok(fine.status < 400, `an ordinary dollar spend is taken (${fine.status})`);
    assert.equal(count(), 3);
  } finally {
    await app.close();
  }
});
