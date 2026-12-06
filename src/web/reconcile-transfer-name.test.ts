/**
 * td 06-12 (UI-6) · Reconcile names a transfer by the account on its other
 * side. A transfer has no payee, so the list of what has not cleared called
 * each one "Unknown payee".
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import type { DB } from "../db/db.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction, createTransfer } from "../domain/transactions.ts";
import { startTestApp, seedMember, freshDb, type TestApp } from "./harness.test-data.ts";

describe("the uncleared list on Reconcile", () => {
  let db: DB;
  let ravi: TestApp;
  let priya: TestApp;
  let joint: string;
  let card: string;

  before(async () => {
    db = freshDb();
    seedMember(db, "r", "Ravi");
    seedMember(db, "p", "Priya");
    const asRavi: Actor = { memberId: "r", source: "ui" };
    const asPriya: Actor = { memberId: "p", source: "ui" };
    joint = createAccount(db, asRavi, { name: "Joint savings", kind: "budget", subtype: "savings", openingDate: "2026-08-01", openingBalance: 5_000_000 }).id;
    const tracking = createAccount(db, asRavi, { name: "SBI Tracking", kind: "tracking", subtype: "savings", openingDate: "2026-08-01" }).id;
    card = createAccount(db, asRavi, { name: "HDFC Card", kind: "credit", subtype: "credit-card", openingDate: "2026-08-01" }).id;
    const hers = createAccount(db, asPriya, {
      name: "Priya deposit", kind: "tracking", subtype: "savings", openingDate: "2026-08-01",
      visibility: "private", holderMemberId: "p",
    }).id;
    createTransfer(db, asRavi, { fromAccountId: joint, toAccountId: tracking, amount: 100_000, date: "2026-09-02" });
    createTransfer(db, asRavi, { fromAccountId: tracking, toAccountId: joint, amount: 20_000, date: "2026-09-03" });
    createTransfer(db, asRavi, { fromAccountId: joint, toAccountId: card, amount: 30_000, date: "2026-09-04" });
    createTransfer(db, asPriya, { fromAccountId: joint, toAccountId: hers, amount: 40_000, date: "2026-09-05" });
    createTransfer(db, asRavi, { fromAccountId: joint, toAccountId: tracking, amount: 50_000, date: "2026-09-06", memo: "For the school trip" });
    createTransaction(db, asRavi, { accountId: joint, amount: -7_000, date: "2026-09-07", memo: "cash, no payee" });
    ravi = await startTestApp(db, { memberId: "r" });
    priya = await startTestApp(db, { memberId: "p" });
  });
  after(async () => {
    await ravi.close();
    await priya.close();
  });

  const rows = async (app: TestApp, account: string) => {
    const res = await app.post(`/accounts/${account}/reconcile`, { as_of: "30-09-2026", bank_balance: "1" });
    const page = await res.text();
    return [...page.matchAll(/<span style="flex:1">([\s\S]*?)<\/span>\s*<span class="amount/g)]
      .map((m) => m[1]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
  };

  test("a transfer is named by its direction and the other account, once", async () => {
    const list = await rows(ravi, joint);
    assert.deepEqual(list, [
      "Unknown payee · 07-09-2026 · cash, no payee",
      "Transfer to SBI Tracking · 06-09-2026 · For the school trip",
      "Transfer to a private account · 05-09-2026",
      "Card payment to HDFC Card · 04-09-2026",
      "Transfer from SBI Tracking · 03-09-2026",
      "Transfer to SBI Tracking · 02-09-2026",
    ]);
  });

  test("the holder of the private account is told its name; nobody else is", async () => {
    const hers = await rows(priya, joint);
    assert.ok(hers.includes("Transfer to Priya deposit · 05-09-2026"), hers.join(" | "));
    assert.ok(!(await rows(ravi, joint)).join(" ").includes("Priya deposit"));
  });

  test("on the card, the same money is a card payment from the account", async () => {
    assert.deepEqual(await rows(ravi, card), ["Card payment from Joint savings · 04-09-2026"]);
  });
});
