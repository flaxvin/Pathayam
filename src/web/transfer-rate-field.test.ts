/**
 * CUR-2 · A transfer between two accounts that are both in another currency
 * than the budget (dinars to yen in a rupee budget), on a date with no stored
 * rate, was refused with "Type the rate (INR for one JPY), or the INR amount",
 * and the transfer form had no such field: a dead end. The form now carries
 * the same two fields as Add, as plain inputs, and the refusal shows its date
 * as dd-mm-yyyy.
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp, type TestApp } from "./harness.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { HOUSEHOLD_BUDGET_ID } from "../domain/budgets.ts";
import { identityProblems } from "../engine/identity.test-data.ts";
import { queryAll, type DB } from "../db/db.ts";
import { rateInWords } from "../core/currency.ts";

const actor = { memberId: "m-ravi", source: "ui" as const };

describe("CUR-2 · a transfer between two foreign-currency accounts with no stored rate", () => {
  let app: TestApp;
  let db: DB;
  let kwd: string;
  let jpy: string;
  let inr: string;
  const legs = (accountId: string) => queryAll<{ amount: number; native_amount: number | null; fx_rate: number | null }>(
    db, `SELECT amount, native_amount, fx_rate FROM transactions WHERE account_id = ? AND deleted_at IS NULL ORDER BY created_at, id`, accountId,
  );
  before(async () => {
    db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    const group = createGroup(db, actor, "Living", "normal", HOUSEHOLD_BUDGET_ID);
    createCategory(db, actor, { groupId: group.id, name: "Food" });
    inr = createAccount(db, actor, { name: "Fictional savings", kind: "budget", subtype: "savings", openingDate: "2026-11-01" }).id;
    kwd = createAccount(db, actor, { name: "Fictional dinar account", kind: "budget", subtype: "savings", currency: "KWD", openingDate: "2026-11-01" }).id;
    jpy = createAccount(db, actor, { name: "Fictional yen account", kind: "budget", subtype: "savings", currency: "JPY", openingDate: "2026-11-01" }).id;
    app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
  });
  after(async () => { await app.close(); });

  test("the form has the rate and budget-figure fields, as plain inputs", async () => {
    const page = await (await app.get("/transfer")).text();
    assert.match(page, /<input id="fx_rate" name="fx_rate"/);
    assert.match(page, /<input id="budget_amount" name="budget_amount"/);
    assert.match(page, /KWD → INR/);
  });

  test("without a rate it is refused, with the date as dd-mm-yyyy", async () => {
    const res = await app.post("/transfer", {
      from_account_id: kwd, to_account_id: jpy, from_amount: "10.000", amount: "5,000", date: "2026-12-06",
    });
    assert.equal(res.status, 422);
    const text = await res.text();
    assert.match(text, /no JPY to INR rate stored for 06-12-2026/);
    assert.match(text, /Type the rate \(INR for one JPY\), or the INR amount/);
    assert.equal(legs(kwd).length, 0);
  });

  test("with the rate typed it is recorded, one budget figure on both sides", async () => {
    const res = await app.post("/transfer", {
      from_account_id: kwd, to_account_id: jpy, from_amount: "10.000", amount: "5,000", date: "2026-12-06", fx_rate: "0.55",
    });
    assert.equal(res.status, 303, await res.text());
    assert.deepEqual(legs(jpy).map((l) => [l.amount, l.native_amount]), [[2_750_00, 5_000]]);
    assert.deepEqual(legs(kwd).map((l) => [l.amount, l.native_amount]), [[-2_750_00, -10_000]]);
    assert.deepEqual(identityProblems(db, "2026-12"), []);
  });

  test("or with the budget's figure typed", async () => {
    const res = await app.post("/transfer", {
      from_account_id: jpy, to_account_id: kwd, from_amount: "1,000", amount: "2.000", date: "2026-12-06", budget_amount: "545.50",
    });
    assert.equal(res.status, 303, await res.text());
    assert.deepEqual({ ...legs(kwd).at(-1) }, { amount: 545_50, native_amount: 2_000, fx_rate: 272.75 });
    assert.equal(legs(jpy).at(-1)!.amount, -545_50);
    assert.deepEqual(identityProblems(db, "2026-12"), []);
  });

  test("editing one side of it says to record it again, and never asks for a rate the form lacks", async () => {
    const leg = queryAll<{ id: string }>(
      db, `SELECT id FROM transactions WHERE account_id = ? AND deleted_at IS NULL ORDER BY created_at, id`, jpy,
    )[0]!.id;
    assert.equal((await app.get(`/transaction/${leg}`)).status, 200);
    const moved = await app.post(`/transaction/${leg}`, { date: "2026-12-04" });
    assert.equal(moved.status, 422);
    assert.match(await moved.text(), /delete the transfer and record it again/);
  });

  test("two accounts in one foreign currency: the typed rate is kept with both sides", async () => {
    const one = createAccount(db, actor, { name: "Fictional dollar one", kind: "budget", subtype: "savings", currency: "USD", openingDate: "2026-11-01" }).id;
    const two = createAccount(db, actor, { name: "Fictional dollar two", kind: "budget", subtype: "savings", currency: "USD", openingDate: "2026-11-01" }).id;
    const refused = await app.post("/transfer", { from_account_id: one, to_account_id: two, amount: "100", date: "2026-12-06" });
    assert.equal(refused.status, 422);
    const res = await app.post("/transfer", { from_account_id: one, to_account_id: two, amount: "100", date: "2026-12-06", fx_rate: "84.5" });
    assert.equal(res.status, 303, await res.text());
    assert.deepEqual({ ...legs(two)[0] }, { amount: 8_450_00, native_amount: 100_00, fx_rate: 84.5 });
    const leg = queryAll<{ id: string }>(db, `SELECT id FROM transactions WHERE account_id = ?`, two)[0]!.id;
    // Its budget figure was fixed when it was recorded, so an edit is answered
    // with a way out (record it again), never with a request for a rate.
    const edited = await app.post(`/transaction/${leg}`, { amount: "200", date: "2026-12-04" });
    assert.equal(edited.status, 422);
    assert.match(await edited.text(), /delete the transfer and record it again/);
    assert.deepEqual(identityProblems(db, "2026-12"), []);
  });

  test("CUR-7 · the notice states the rate the way round a person says it", async () => {
    const res = await app.post("/transfer", {
      from_account_id: inr, to_account_id: jpy, from_amount: "550", amount: "1,000", date: "2026-12-06",
    });
    assert.equal(res.status, 303, await res.text());
    const notice = decodeURIComponent(res.headers.get("location") ?? "");
    const page = notice + (await (await app.get(res.headers.get("location")!)).text());
    assert.match(page, /Transfer recorded: ₹550 for ¥1,000 \(1 JPY = 0\.55 INR\)/);
    assert.doesNotMatch(page, /to the INR|to the JPY/);
  });

  test("a rate typed on a transfer that needs none is refused, not dropped", async () => {
    const res = await app.post("/transfer", {
      from_account_id: inr, to_account_id: jpy, from_amount: "550", amount: "1,000", date: "2026-12-06", fx_rate: "0.60",
    });
    assert.equal(res.status, 422);
    assert.match(await res.text(), /needs no rate/);
  });

  test("a rate that is not a number is a sentence", async () => {
    const res = await app.post("/transfer", {
      from_account_id: kwd, to_account_id: jpy, from_amount: "10.000", amount: "5,000", fx_rate: "abc",
    });
    assert.equal(res.status, 422);
    assert.match(await res.text(), /Type the rate as a number above zero/);
  });
});

test("CUR-2 · with the module off the form has no rate field and a posted one is refused", async () => {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  const a = createAccount(db, actor, { name: "Fictional savings", kind: "budget", subtype: "savings", openingDate: "2026-11-01" }).id;
  const b = createAccount(db, actor, { name: "Fictional second", kind: "budget", subtype: "savings", openingDate: "2026-11-01" }).id;
  const app = await startTestApp(db, { memberId: "m-ravi" });
  try {
    assert.doesNotMatch(await (await app.get("/transfer")).text(), /name="fx_rate"/);
    const res = await app.post("/transfer", { from_account_id: a, to_account_id: b, amount: "100", fx_rate: "84" });
    assert.equal(res.status, 400);
  } finally {
    await app.close();
  }
});

test("CUR-7 · rateInWords: one unit of the foreign currency in the budget's, at a readable precision", () => {
  // The case from the walkthrough: ₹8,450 for $100 read "0.01183431953 USD to the INR".
  assert.equal(rateInWords(8_450_00, "INR", 100_00, "USD", "INR"), "1 USD = 84.5 INR");
  assert.equal(rateInWords(100_00, "USD", 8_450_00, "INR", "INR"), "1 USD = 84.5 INR");
  assert.equal(rateInWords(10_000, "KWD", 2_750_25, "INR", "INR"), "1 KWD = 275.02 INR");
  assert.equal(rateInWords(1_000, "JPY", 550_00, "INR", "INR"), "1 JPY = 0.55 INR");
  // Neither is the budget's: one unit of the dearer.
  assert.equal(rateInWords(10_000, "KWD", 5_000, "JPY", "INR"), "1 KWD = 500.00 JPY");
  assert.equal(rateInWords(1_000_00, "USD", 921_37, "EUR"), "1 EUR = 1.0853 USD");
});
