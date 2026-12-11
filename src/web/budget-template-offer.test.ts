/**
 * UI-45 · "Start from a template" stays on the budget page until a template
 * (or a blank start) has actually been chosen.
 *
 * Adding a credit card first creates the system "Credit Card Payments" group.
 * That used to count as "the budget has groups", which hid the empty state and
 * its template button, leaving a new household with no way back to /setup
 * from the page they land on.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "../domain/accounts.ts";
import { applyStartingTemplate, startBlank } from "../domain/starting-budget.ts";
import { rupees } from "../core/money.ts";

const RAVI = "m-ravi";
const ravi: Actor = { memberId: RAVI, source: "ui" };

async function budgetPage(db: ReturnType<typeof freshDb>): Promise<string> {
  const app = await startTestApp(db, { memberId: RAVI });
  try {
    const res = await app.get("/");
    assert.equal(res.status, 200);
    assert.deepEqual(app.failures, []);
    return await res.text();
  } finally {
    await app.close();
  }
}

describe("the template offer on the budget page", () => {
  test("a card added before any template keeps the offer", async () => {
    const db = freshDb();
    seedMember(db, RAVI, "Ravi");
    createAccount(db, ravi, { name: "Card", kind: "credit", subtype: "credit-card", statementDay: 5, dueDay: 25 });
    const page = await budgetPage(db);
    assert.match(page, /Credit Card Payments/);
    assert.match(page, /href="\/setup"[^>]*>Start from a template/);
  });

  test("an empty budget still offers it", async () => {
    const db = freshDb();
    seedMember(db, RAVI, "Ravi");
    assert.match(await budgetPage(db), /Start from a template/);
  });

  test("once a template has run, the offer goes", async () => {
    const db = freshDb();
    seedMember(db, RAVI, "Ravi");
    createAccount(db, ravi, { name: "Card", kind: "credit", subtype: "credit-card", statementDay: 5, dueDay: 25 });
    applyStartingTemplate(db, ravi, {
      monthlyIncome: rupees(80_000), hasEmis: false, hasSchoolFees: false, hasDomesticHelp: false,
    });
    assert.doesNotMatch(await budgetPage(db), /Start from a template/);
  });

  test("a blank start counts as a choice too", async () => {
    const db = freshDb();
    seedMember(db, RAVI, "Ravi");
    createAccount(db, ravi, { name: "Card", kind: "credit", subtype: "credit-card", statementDay: 5, dueDay: 25 });
    startBlank(db, ravi);
    assert.doesNotMatch(await budgetPage(db), /Start from a template/);
  });
});
