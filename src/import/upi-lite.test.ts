/**
 * CARDS-REG-3 · A UPI Lite top-up on a bank statement is money moved into the
 * Lite wallet, not spending.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryAll } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "../domain/accounts.ts";
import { ensurePersonalBudget } from "../domain/budgets.ts";
import { listStaged } from "./pipeline.ts";
import { isUpiLiteNarration, upiLiteWallet } from "./upi-lite.ts";
import { freshDb, seedMember, startTestApp } from "../web/harness.test-data.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

describe("isUpiLiteNarration", () => {
  test("reads the ways banks write it", () => {
    for (const n of [
      "UPI LITE TOPUP", "UPILITE/ADD MONEY/431202847592", "UPI-LITE-LOAD", "upi_lite top up",
      "UPI/LITE/431202847592", "Upi Lite Add Money",
    ]) assert.equal(isUpiLiteNarration(n), true, n);
  });

  test("leaves ordinary UPI payments and a merchant called Litebite alone", () => {
    for (const n of ["UPI/431202847592/SWIGGY", "UPI/LITEBITE FOODS/123", "LITE UPI", "", null]) {
      assert.equal(isUpiLiteNarration(n), false, String(n));
    }
  });
});

function setup() {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  seedMember(db, "m-priya", "Priya");
  const bank = createAccount(db, actor, {
    name: "ZZ Savings", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: 10_000_000,
  }).id;
  return { db, bank };
}

describe("upiLiteWallet", () => {
  test("the one wallet that says Lite; none, or two, is left to the person", () => {
    const { db, bank } = setup();
    assert.equal(upiLiteWallet(db, bank, "m-ravi"), null);
    createAccount(db, actor, { name: "Paytm wallet", kind: "budget", subtype: "wallet", openingDate: "2026-01-01" });
    assert.equal(upiLiteWallet(db, bank, "m-ravi"), null, "a wallet that is not Lite is not guessed at");
    const lite = createAccount(db, actor, {
      name: "UPI Lite", kind: "budget", subtype: "wallet", openingDate: "2026-01-01",
    }).id;
    assert.equal(upiLiteWallet(db, bank, "m-ravi"), lite);
    createAccount(db, actor, { name: "Lite (old phone)", kind: "budget", subtype: "wallet", openingDate: "2026-01-01" });
    assert.equal(upiLiteWallet(db, bank, "m-ravi"), null);
  });
});

describe("importing a top-up", () => {
  test("with a Lite wallet, it is proposed as a transfer to it and approves as one", async () => {
    const { db, bank } = setup();
    const lite = createAccount(db, actor, {
      name: "UPI Lite", kind: "budget", subtype: "wallet", openingDate: "2026-01-01",
    }).id;
    const app = await startTestApp(db, { memberId: "m-ravi" });
    try {
      await app.post("/import", {
        account_id: bank, file_name: "bank.csv",
        csv: "Date,Narration,Amount\n10-09-2026,UPI LITE TOPUP 431202847592,-2000.00",
      });
      const row = listStaged(db).find((r) => r.account_id === bank)!;
      assert.equal(row.transfer_account_id, lite);
      const page = await (await app.get("/review")).text();
      assert.match(page, /a UPI Lite top-up: a transfer to your Lite wallet/);
      assert.match(page, new RegExp(`value="transfer:${lite}" selected`));

      const res = await app.post("/review/approve", { staged_id: row.id, category_id: `transfer:${lite}` });
      assert.equal(res.status, 303);
      const legs = queryAll<{ account_id: string; amount: number; category_id: string | null }>(db,
        `SELECT account_id, amount, category_id FROM transactions
          WHERE deleted_at IS NULL AND transfer_pair_id IS NOT NULL ORDER BY amount`);
      assert.deepEqual(legs.map((l) => [l.account_id, l.amount, l.category_id]), [
        [bank, -200_000, null], [lite, 200_000, null],
      ]);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("without one, Review says what it is and suggests adding a wallet", async () => {
    const { db, bank } = setup();
    const app = await startTestApp(db, { memberId: "m-ravi" });
    try {
      await app.post("/import", {
        account_id: bank, file_name: "bank.csv",
        csv: "Date,Narration,Amount\n10-09-2026,UPILITE/ADD MONEY,-1000.00",
      });
      assert.equal(listStaged(db)[0]!.transfer_account_id, null);
      const page = await (await app.get("/review")).text();
      assert.match(page, /data-upi-lite/);
      assert.match(page, /looks like a UPI Lite top-up/);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("somebody else's private Lite wallet is not proposed", () => {
    const { db, bank } = setup();
    const priya: Actor = { memberId: "m-priya", source: "ui" };
    const hers = createAccount(db, priya, {
      name: "UPI Lite", kind: "budget", subtype: "wallet", openingDate: "2026-01-01",
      budgetId: ensurePersonalBudget(db, "m-priya", "Priya").id,
      visibility: "private", holderMemberId: "m-priya",
    }).id;
    assert.equal(upiLiteWallet(db, bank, "m-ravi"), null);
    assert.equal(upiLiteWallet(db, bank, "m-priya"), hers);
  });
});
