/**
 * UI-90 · A savings account abroad, kept as a tracking account in its own
 * currency and worth what its register adds up to, is written in that
 * currency on Accounts and on its own page.
 *
 * SGD 42,000 opening and SGD 17.04 of interest read "₹42,017.04" on Accounts
 * (spoken as rupees) and "₹17.04" in the register, while net worth counted the
 * account at ₹29,41,192.80 (70 to the dollar). UI-40 gave a foreign figure to
 * hand-valued assets and deposits with terms only.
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

async function household(withRate: boolean) {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  if (withRate) recordFxRate(db, { base: "SGD", quote: "INR", rate: 70, asOf: "2026-01-01", source: "t" });
  const abroad = createAccount(db, ravi, {
    name: "Fictional Singapore savings", kind: "tracking", subtype: "savings", currency: "SGD",
    openingBalance: 42_000_00, openingDate: "2026-01-01",
  });
  createTransaction(db, ravi, {
    accountId: abroad.id, amount: 17_04 as Paise, date: "2026-01-26", payeeName: "Fictional bank", memo: "Interest", cleared: true,
  });
  const home = createAccount(db, ravi, {
    name: "Fictional rupee deposit", kind: "tracking", subtype: "savings", openingBalance: 9_000_00, openingDate: "2026-01-01",
  });
  const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
  return { app, abroad, home };
}

describe("UI-90 · a foreign tracking account worth its register", () => {
  test("Accounts shows its balance in its own currency with rupees beside", async () => {
    const { app } = await household(true);
    try {
      const page = text(await (await app.get("/accounts")).text());
      assert.match(page, /Fictional Singapore savings .*SGD 42,017\.04 .*\(₹29,41,192\.80\)/);
      assert.doesNotMatch(page, /₹42,017\.04/, "the dollar balance never carries the rupee sign");
      assert.match(page, /₹9,000/, "a rupee tracking account is unchanged");
    } finally { await app.close(); }
  });

  test("its own page writes balances and register rows in its currency", async () => {
    const { app, abroad, home } = await household(true);
    try {
      const page = text(await (await app.get(`/accounts/${abroad.id}`)).text());
      assert.doesNotMatch(page, /₹42,017\.04|₹17\.04|₹42,000/);
      assert.match(page, /SGD 42,017\.04/);
      assert.match(page, /SGD 17\.04/);
      assert.match(page, /Kept in SGD\. Net worth counts it as ₹29,41,192\.80/);
      const rupee = text(await (await app.get(`/accounts/${home.id}`)).text());
      assert.match(rupee, /₹9,000/);
      assert.doesNotMatch(rupee, /Kept in /);
    } finally { await app.close(); }
  });

  test("with no rate stored it still reads in its own currency, and says so", async () => {
    const { app, abroad } = await household(false);
    try {
      const list = text(await (await app.get("/accounts")).text());
      assert.match(list, /SGD 42,017\.04 .*\(no SGD to INR rate stored\)/);
      const page = text(await (await app.get(`/accounts/${abroad.id}`)).text());
      assert.match(page, /No SGD to INR rate is stored for it/);
    } finally { await app.close(); }
  });
});
