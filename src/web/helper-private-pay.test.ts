/**
 * PRIV-60 (weekly 16-12) · Pay brought into a household helper's ledger from a
 * payment in a member's private account is private to that member, as a gift
 * linked to one already is. The other member saw its amount and date on the
 * helper's page, and in the balance.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import { ensurePersonalBudget } from "../domain/budgets.ts";
import { createTransaction } from "../domain/transactions.ts";
import { createHelper, helperBalance, helperEntries, getHelper } from "../domain/helpers.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { startTestApp } from "./harness.test-data.ts";
import { queryOne } from "../db/db.ts";

const priya: Actor = { memberId: PRIYA, source: "ui" };

function household() {
  const db = freshHousehold();
  const joint = createAccount(db, priya, {
    name: "Joint Bank", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: 1_000_000,
  }).id;
  const hers = ensurePersonalBudget(db, PRIYA, "Priya");
  const secret = createAccount(db, priya, {
    name: "Priya Own", kind: "budget", subtype: "savings", openingDate: "2026-01-01",
    openingBalance: 5_000_000, visibility: "private", holderMemberId: PRIYA, budgetId: hers.id,
  }).id;
  const paid = createTransaction(db, priya, {
    accountId: secret, amount: -rupees(8_123) as Paise, date: "2026-11-07", payeeName: "Asha",
  });
  const shared = createTransaction(db, priya, {
    accountId: joint, amount: -rupees(1_111) as Paise, date: "2026-10-07", payeeName: "Asha",
  });
  const helper = createHelper(db, priya, {
    name: "Asha", startedOn: "2026-10-01", payDay: 7, monthlyPay: rupees(9_000) as Paise,
    payeeId: paid.payee_id,
  });
  return { db, helper: helper.id, paid: paid.id, shared: shared.id };
}

describe("PRIV-60 · help pay brought in from a private account", () => {
  test("is private to the member who brought it in", async () => {
    const { db, helper, paid, shared } = household();
    const asPriya = await startTestApp(db, { memberId: PRIYA });
    try {
      const res = await asPriya.post(`/ledgers/help/${helper}/bring-in`, { transaction_id: paid });
      assert.equal(res.status, 303);
      assert.equal((await asPriya.post(`/ledgers/help/${helper}/bring-in`, { transaction_id: shared })).status, 303);
      const page = await (await asPriya.get(`/ledgers/help/${helper}`)).text();
      assert.ok(page.includes("8,123"), "Priya sees her own payment");
      assert.ok(page.includes("private to you"), "and is told it is hers alone");
      assert.deepEqual(asPriya.failures, []);
    } finally { await asPriya.close(); }

    const h = getHelper(db, helper)!;
    assert.equal(helperBalance(db, h, "2026-12-01", PRIYA).paid, rupees(9_234));
    assert.equal(helperBalance(db, h, "2026-12-01", RAVI).paid, rupees(1_111));
    assert.equal(helperBalance(db, h, "2026-12-01").paid, rupees(9_234), "the whole ledger, inside the domain");

    const asRavi = await startTestApp(db, { memberId: RAVI });
    try {
      for (const path of [`/ledgers/help/${helper}`, "/ledgers/help"]) {
        const res = await asRavi.get(path);
        assert.equal(res.status, 200, path);
        const text = await res.text();
        assert.ok(!text.includes("8,123"), `${path} shows the private payment's amount`);
        assert.ok(!text.includes("9,234"), `${path} counts the private payment in the balance`);
      }
      const page = await (await asRavi.get(`/ledgers/help/${helper}`)).text();
      assert.ok(page.includes("1,111"), "the payment from the joint account is still the household's");
      assert.ok(page.includes("private to that member"), "and Ravi is told some pay is not counted");
      // Not his to remove either.
      const entry = helperEntries(db, helper).find((e) => e.transaction_id === paid)!;
      assert.equal((await asRavi.post(`/ledgers/help/${helper}/entry/${entry.id}/delete`, {})).status, 404);
      assert.ok(helperEntries(db, helper).some((e) => e.id === entry.id), "the entry is still there");
      assert.deepEqual(asRavi.failures, []);
    } finally { await asRavi.close(); }
  });

  test("WEB-70 · Activity does not spell it out as a later change under an undo", async () => {
    const { db, helper, paid, shared } = household();
    const asPriya = await startTestApp(db, { memberId: PRIYA });
    try {
      for (const id of [paid, shared]) {
        assert.equal((await asPriya.post(`/ledgers/help/${helper}/bring-in`, { transaction_id: id })).status, 303);
      }
      const own = await (await asPriya.get("/activity")).text();
      assert.ok(own.includes("8,123"), "Priya's own Activity still names her payment");
    } finally { await asPriya.close(); }

    const asRavi = await startTestApp(db, { memberId: RAVI });
    try {
      const res = await asRavi.get("/activity");
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.ok(text.includes("to domestic help"), "the helper being added is the household's to see");
      assert.ok(text.includes("1,111"), "and so is the pay from the joint account");
      assert.ok(!text.includes("8,123"), "the private payment's amount is listed under Undo as a later change");
      assert.ok(!text.includes("07-11-2026"), "and so is its date");
      assert.ok(text.includes("private to another member"), "it is said to exist, and not described");
      assert.deepEqual(asRavi.failures, []);
    } finally { await asRavi.close(); }
  });

  test("an undo that would discard it is refused to the other member, forced or not", async () => {
    const { db, helper, paid } = household();
    const added = queryOne<{ id: string }>(
      db, `SELECT id FROM events WHERE entity = 'helper' AND entity_id = ? ORDER BY seq ASC LIMIT 1`, helper,
    )!.id;
    const asPriya = await startTestApp(db, { memberId: PRIYA });
    try {
      assert.equal((await asPriya.post(`/ledgers/help/${helper}/bring-in`, { transaction_id: paid })).status, 303);
    } finally { await asPriya.close(); }
    const before = helperEntries(db, helper, PRIYA).length;
    assert.ok(before > 0);

    const asRavi = await startTestApp(db, { memberId: RAVI });
    try {
      const page = await (await asRavi.get("/activity")).text();
      assert.ok(!page.includes(`action="/activity/${added}/undo"`), "Activity offers no Undo it would refuse");
      assert.ok(page.includes("Ask them to undo theirs first"));
      for (const body of [{ force: "1" }, {}] as Record<string, string>[]) {
        const res = await asRavi.post(`/activity/${added}/undo`, body);
        assert.equal(res.status, 422);
        assert.match(await res.text(), /private to another member/);
      }
    } finally { await asRavi.close(); }
    assert.ok(getHelper(db, helper), "the helper is still there");
    assert.equal(helperEntries(db, helper, PRIYA).length, before, "and so is her pay record");

    // The member whose change it is sees it, and may still undo over it.
    const again = await startTestApp(db, { memberId: PRIYA });
    try {
      assert.equal((await again.post(`/activity/${added}/undo`, { force: "1" })).status, 303);
    } finally { await again.close(); }
  });
});
