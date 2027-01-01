/**
 * DEC-T31-3 (top-down 31-12-2026) · A loan instalment older than thirty days
 * had no way forward: editing its bank line is refused (ENGINE-70), deleting
 * it is refused (MONEY-CORE-8), and both said "undo it in Activity", which
 * stops offering an undo after thirty days. The loan's page now removes one
 * recorded payment at any age, and the two refusals link there.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { rupees } from "../core/money.ts";
import { todayIST } from "../core/dates.ts";
import { execute, queryOne } from "../db/db.ts";
import { createAccount } from "../domain/accounts.ts";
import { createLoan, recordInstalment, outstandingPrincipal, listPayments } from "../domain/loans.ts";
import { accountBalances } from "../engine/repository.ts";
import { freshHousehold, PRIYA } from "../engine/identity.test-data.ts";
import { startTestApp } from "./harness.test-data.ts";

const priya: Actor = { memberId: PRIYA, source: "ui" };

function oldInstalment() {
  const db = freshHousehold();
  const bank = createAccount(db, priya, {
    name: "Joint Bank", kind: "budget", subtype: "savings", openingDate: todayIST(), openingBalance: rupees(5_00_000),
  });
  const loan = createLoan(db, priya, {
    lender: "ZZ Bank", loanType: "personal", sanctioned: rupees(10_00_000), sanctionDate: todayIST(),
    interestModel: "reducing", annualRatePct: 12, tenureMonths: 60,
    repaymentAccountId: bank.id, disbursementDestination: "third-party",
  });
  const payment = recordInstalment(db, priya, {
    loanId: loan.id, date: todayIST(), amount: rupees(20_000),
    principal: rupees(15_000), interest: rupees(5_000), fromAccountId: bank.id,
  });
  // Recorded two months ago, as far as the log knows: outside Activity's window.
  execute(db, `UPDATE events SET at = '2020-01-01T10:00:00+05:30' WHERE entity = 'loan' AND action = 'instalment'`);
  const balance = (id: string) => accountBalances(db).get(id)?.working ?? 0;
  return { db, bank, loan, payment, balance };
}

describe("DEC-T31-3 · one recorded loan payment is removed on the loan's page at any age", () => {
  test("an old instalment: Activity refuses, the loan page removes it and its money", async () => {
    const { db, bank, loan, payment, balance } = oldInstalment();
    const app = await startTestApp(db, { memberId: PRIYA });
    try {
      const event = queryOne<{ id: string }>(db, `SELECT id FROM events WHERE entity = 'loan' AND action = 'instalment'`)!;
      const late = await app.post(`/activity/${event.id}/undo`, {});
      assert.equal(late.status, 422, "Activity's window has passed");
      assert.equal(balance(bank.id), rupees(4_80_000));

      const page = await (await app.get(`/loans/${loan.id}`)).text();
      assert.ok(page.includes(`action="/loans/${loan.id}/payments/${payment.id}/remove"`), "the page offers Remove");
      assert.ok(page.includes("however old"));

      const res = await app.post(`/loans/${loan.id}/payments/${payment.id}/remove`, {});
      assert.equal(res.status, 303);
      assert.equal(listPayments(db, loan.id).length, 0);
      assert.equal(balance(bank.id), rupees(5_00_000), "the bank has its money back");
      assert.equal(outstandingPrincipal(db, loan.id), rupees(10_00_000));
      assert.equal(-balance(loan.account_id), rupees(10_00_000), "the loan account reads what is owed");

      // Not twice, and not for another loan's id.
      assert.equal((await app.post(`/loans/${loan.id}/payments/${payment.id}/remove`, {})).status, 422);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test("the refused edit and the refused delete name the loan's page and link to it", async () => {
    const { db, loan, payment } = oldInstalment();
    const app = await startTestApp(db, { memberId: PRIYA });
    try {
      const json = { headers: { accept: "application/json" } };
      const edit = await app.post(`/transaction/${payment.transaction_id}`, { amount: "2,000" }, json);
      assert.equal(edit.status, 422);
      const edited = await edit.json() as { error: string; link?: { href: string; label: string } };
      assert.match(edited.error, /on the loan's page/);
      assert.equal(edited.link?.href, `/loans/${loan.id}#payments`);

      const del = await app.post(`/transaction/${payment.transaction_id}/delete`, {});
      assert.equal(del.status, 422);
      const html = await del.text();
      assert.ok(html.includes(`href="/loans/${loan.id}#payments"`), "the refusal page links to the loan");
      assert.ok(html.includes("however old it is"));
      assert.equal(listPayments(db, loan.id).length, 1, "nothing was removed by the refusals");
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });
});
