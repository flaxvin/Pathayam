/**
 * DEC-T31-11 (top-down 31-12-2026) · Reconcile and Add for a foreign tracking
 * account use the account's currency, as UI-90 did on its register.
 *
 * Reconcile read "The app currently shows ₹42,017.04 cleared" for SGD
 * 42,017.04 and asked "What does the bank say?" with no currency; Add had a
 * bare "Amount". Both already read what is typed in the account's currency.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction } from "../domain/transactions.ts";
import { recordFxRate } from "../domain/assets.ts";
import type { Paise } from "../core/money.ts";

const ravi = { memberId: "m-ravi", source: "ui" as const };
const text = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

async function household() {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  recordFxRate(db, { base: "SGD", quote: "INR", rate: 70, asOf: "2026-01-01", source: "t" });
  const abroad = createAccount(db, ravi, {
    name: "Fictional Singapore savings", kind: "tracking", subtype: "savings", currency: "SGD",
    openingBalance: 42_000_00, openingDate: "2026-01-01",
  });
  createTransaction(db, ravi, {
    accountId: abroad.id, amount: 17_04 as Paise, date: "2026-01-26", payeeName: "Fictional bank", memo: "Interest", cleared: true,
  });
  const home = createAccount(db, ravi, {
    name: "Fictional rupee bank", kind: "budget", subtype: "savings", openingBalance: 9_000_00, openingDate: "2026-01-01",
  });
  const app = await startTestApp(db, { memberId: "m-ravi" });
  return { app, abroad, home };
}

describe("DEC-T31-11 · a foreign tracking account on Reconcile and Add", () => {
  test("Reconcile writes the cleared figure, asks, and answers in the account's currency", async () => {
    const { app, abroad, home } = await household();
    try {
      const start = text(await (await app.get(`/accounts/${abroad.id}/reconcile`)).text());
      assert.match(start, /currently shows SGD 42,017\.04 cleared/);
      assert.doesNotMatch(start, /₹42,017\.04/);
      assert.match(start, /What does the bank say, in SGD\?/);

      const diff = text(await (await app.post(`/accounts/${abroad.id}/reconcile`, { bank_balance: "42,020.04", as_of: "2026-02-01" })).text());
      assert.match(diff, /SGD 3(\.00)?\b/, "the difference is in SGD");
      assert.doesNotMatch(diff, /₹\d/);

      const done = text(await (await app.post(`/accounts/${abroad.id}/reconcile`, { bank_balance: "42,017.04", as_of: "2026-02-01" })).text());
      assert.match(done, /SGD 42,017\.04/);
      assert.doesNotMatch(done, /₹42,017\.04/);

      const rupee = text(await (await app.get(`/accounts/${home.id}/reconcile`)).text());
      assert.match(rupee, /currently shows ₹9,000(\.00)? cleared/);
      assert.match(rupee, /What does the bank say\?/);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test("Add names the currency on the account and under Amount", async () => {
    const { app, abroad, home } = await household();
    try {
      const page = await (await app.get(`/add?account=${abroad.id}`)).text();
      assert.ok(page.includes(`data-currency="SGD"`));
      assert.match(text(page), /Fictional Singapore savings \(SGD\)/);
      assert.match(text(page), /This account is kept in SGD: type the amount in SGD/);
      const other = await (await app.get(`/add?account=${home.id}`)).text();
      assert.doesNotMatch(text(other), /This account is kept in/);
      assert.match(other, /data-amount-currency\s+hidden/);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });
});
