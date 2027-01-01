/**
 * PRIV-63 (weekly 16-12) · A chit's win is its own side-ledger. After "Save
 * the win" net worth fell by the instalments still to pay, with no asset for
 * the prize, and nothing said that the prize and the payments must also be
 * recorded in the bank. The page now says so and offers "Record the prize" as
 * money in to an account. The dividend example read "₹0 each" on a ₹5L chit.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { queryAll } from "../db/db.ts";
import { createAccount } from "../domain/accounts.ts";
import { createChit } from "../domain/chits.ts";
import { ensurePersonalBudget } from "../domain/budgets.ts";
import { recordFxRate } from "../domain/assets.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { startTestApp } from "./harness.test-data.ts";

const priya: Actor = { memberId: PRIYA, source: "ui" };

describe("PRIV-63 · recording a chit's prize", () => {
  test("the page says the bank needs it too, and records the prize once", async () => {
    const db = freshHousehold();
    const bank = createAccount(db, priya, {
      name: "Joint Bank", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: rupees(1_00_000),
    });
    const chit = createChit(db, priya, {
      name: "Sree Valli 14", chitValue: rupees(5_00_000) as Paise, membersCount: 25, startMonth: "2026-01", commissionBp: 500,
    });
    const app = await startTestApp(db, { memberId: PRIYA });
    try {
      let page = await (await app.get(`/ledgers/chits/${chit.id}`)).text();
      assert.ok(!page.includes("₹0 each"), "the dividend example leaves a dividend");
      // Commission ₹25,000 plus a tenth of ₹5,00,000: (₹75,000 − ₹25,000) / 25.
      assert.ok(page.includes("₹75,000 discount gives ₹2,000 each"));
      assert.ok(page.includes("Record each payment itself in the account it left from"));
      assert.ok(!page.includes(">Record the prize</h2>"), "nothing to record before a win");

      await app.post(`/ledgers/chits/${chit.id}/win`, { month_no: "7", bid_discount: "1,01,500", prize_date: "2026-07-06" });
      page = await (await app.get(`/ledgers/chits/${chit.id}`)).text();
      assert.ok(page.includes(">Record the prize</h2>"));
      assert.ok(/id="prize-amount"[^>]*value="3,?98,?500/.test(page), "the prize is filled in");
      assert.ok(page.includes("also need recording in the bank account"));

      const res = await app.post(`/ledgers/chits/${chit.id}/prize`, { account_id: bank.id, amount: "3,98,500", date: "2026-07-06" });
      assert.equal(res.status, 303);
      const rows = () => queryAll<{ amount: number; date: string; memo: string }>(
        db, `SELECT amount, date, memo FROM transactions WHERE account_id = ? AND deleted_at IS NULL`, bank.id,
      ).map((r) => ({ ...r }));
      assert.deepEqual(rows(), [{
        amount: rupees(3_98_500), date: "2026-07-06", memo: `Chit prize: Sree Valli 14, month 7 (ref ${chit.id.slice(0, 6)})`,
      }]);
      page = await (await app.get(`/ledgers/chits/${chit.id}`)).text();
      assert.ok(page.includes("The prize is recorded in Joint Bank"));

      // Not twice.
      assert.notEqual((await app.post(`/ledgers/chits/${chit.id}/prize`, { account_id: bank.id, amount: "3,98,500" })).status, 303);
      assert.equal(rows().length, 1);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test("a private chit's name is not written into the memo, nor into another member's account", async () => {
    const db = freshHousehold();
    const hers = ensurePersonalBudget(db, PRIYA, "Priya");
    const own = createAccount(db, priya, {
      name: "Priya Own", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: 0,
      visibility: "private", holderMemberId: PRIYA, budgetId: hers.id,
    });
    const ravi: Actor = { memberId: RAVI, source: "ui" };
    const his = createAccount(db, ravi, {
      name: "Ravi Own", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: 0,
      visibility: "private", holderMemberId: RAVI, budgetId: ensurePersonalBudget(db, RAVI, "Ravi").id,
    });
    const chit = createChit(db, priya, {
      name: "Hidden Kuri", chitValue: rupees(1_00_000) as Paise, membersCount: 20, startMonth: "2026-01",
      holderMemberId: PRIYA, visibility: "private",
    });
    const app = await startTestApp(db, { memberId: PRIYA });
    try {
      await app.post(`/ledgers/chits/${chit.id}/win`, { month_no: "2", bid_discount: "18000" });
      assert.equal((await app.post(`/ledgers/chits/${chit.id}/prize`, { account_id: his.id, amount: "82000" })).status, 404);
      assert.equal((await app.post(`/ledgers/chits/${chit.id}/prize`, { account_id: own.id, amount: "82000" })).status, 303);
      const memos = queryAll<{ memo: string }>(db, `SELECT memo FROM transactions WHERE account_id = ?`, own.id).map((r) => r.memo);
      assert.deepEqual(memos, [`Chit prize, month 2 (ref ${chit.id.slice(0, 6)})`]);
      assert.ok(!memos[0]!.includes("Hidden Kuri"));
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  /*
   * DEC-W23-2 (weekly 23-12-2026) · The prize was found by the memo's words,
   * and every private chit's memo was "Chit prize, month N": one member's
   * recorded prize made another member's private chit, won in the same month
   * number, read as recorded, with no form to record its own.
   */
  test("DEC-W23-2 · two members' private chits won in the same month number each record their own prize", async () => {
    const db = freshHousehold();
    const ravi: Actor = { memberId: RAVI, source: "ui" };
    const joint = createAccount(db, priya, {
      name: "Joint Bank", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: 0,
    });
    const make = (who: Actor, name: string) => createChit(db, who, {
      name, chitValue: rupees(1_00_000) as Paise, membersCount: 20, startMonth: "2026-01",
      holderMemberId: who.memberId, visibility: "private",
    });
    const his = make(ravi, "Ravi Kuri");
    const hers = make(priya, "Priya Kuri");
    const asRavi = await startTestApp(db, { memberId: RAVI });
    const asPriya = await startTestApp(db, { memberId: PRIYA });
    try {
      await asRavi.post(`/ledgers/chits/${his.id}/win`, { month_no: "2", bid_discount: "18000" });
      await asPriya.post(`/ledgers/chits/${hers.id}/win`, { month_no: "2", bid_discount: "18000" });
      assert.equal((await asRavi.post(`/ledgers/chits/${his.id}/prize`, { account_id: joint.id, amount: "82000" })).status, 303);

      const page = await (await asPriya.get(`/ledgers/chits/${hers.id}`)).text();
      assert.ok(page.includes(">Record the prize</h2>"));
      assert.ok(!page.includes("The prize is recorded in"), "his prize is not hers");
      assert.equal((await asPriya.post(`/ledgers/chits/${hers.id}/prize`, { account_id: joint.id, amount: "82000" })).status, 303);
      assert.ok((await (await asPriya.get(`/ledgers/chits/${hers.id}`)).text()).includes("The prize is recorded in Joint Bank"));
      const memos = queryAll<{ memo: string }>(db, `SELECT memo FROM transactions WHERE account_id = ? ORDER BY created_at`, joint.id).map((r) => r.memo);
      assert.deepEqual(memos, [`Chit prize, month 2 (ref ${his.id.slice(0, 6)})`, `Chit prize, month 2 (ref ${hers.id.slice(0, 6)})`]);
      assert.deepEqual([...asRavi.failures, ...asPriya.failures], []);
    } finally { await asRavi.close(); await asPriya.close(); }
  });

  test("DEC-W23-2 · a prize recorded before the reference is still read: by its holder for a private chit, by name for a household one", async () => {
    const db = freshHousehold();
    const ravi: Actor = { memberId: RAVI, source: "ui" };
    const joint = createAccount(db, priya, {
      name: "Joint Bank", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: 0,
    });
    const hers = createChit(db, priya, {
      name: "Priya Kuri", chitValue: rupees(1_00_000) as Paise, membersCount: 20, startMonth: "2026-01",
      holderMemberId: PRIYA, visibility: "private",
    });
    const shared = createChit(db, priya, {
      name: "Shared Kuri", chitValue: rupees(1_00_000) as Paise, membersCount: 20, startMonth: "2026-01",
    });
    const app = await startTestApp(db, { memberId: PRIYA });
    try {
      await app.post(`/ledgers/chits/${hers.id}/win`, { month_no: "3", bid_discount: "18000" });
      await app.post(`/ledgers/chits/${shared.id}/win`, { month_no: "4", bid_discount: "18000" });
      const { createTransaction } = await import("../domain/transactions.ts");
      // Somebody else's old-style row does not count for her private chit…
      createTransaction(db, ravi, { accountId: joint.id, amount: rupees(82_000), date: "2026-03-05", memo: "Chit prize, month 3", ownerMemberId: RAVI });
      assert.ok(!(await (await app.get(`/ledgers/chits/${hers.id}`)).text()).includes("The prize is recorded in"));
      // …her own does, and a household chit's old memo carries its name.
      createTransaction(db, priya, { accountId: joint.id, amount: rupees(82_000), date: "2026-03-06", memo: "Chit prize, month 3", ownerMemberId: PRIYA });
      createTransaction(db, ravi, { accountId: joint.id, amount: rupees(82_000), date: "2026-04-06", memo: "Chit prize: Shared Kuri, month 4", ownerMemberId: RAVI });
      assert.ok((await (await app.get(`/ledgers/chits/${hers.id}`)).text()).includes("The prize is recorded in Joint Bank"));
      assert.ok((await (await app.get(`/ledgers/chits/${shared.id}`)).text()).includes("The prize is recorded in Joint Bank"));
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  /*
   * DEC-T31-15 (top-down 31-12-2026) · Clearing a win after its prize was
   * recorded left the bank row with nothing said.
   */
  test("DEC-T31-15 · clearing the win says the prize row stays, and the page links to it", async () => {
    const db = freshHousehold();
    const bank = createAccount(db, priya, {
      name: "Joint Bank", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: rupees(1_00_000),
    });
    const chit = createChit(db, priya, {
      name: "Sree Valli 14", chitValue: rupees(5_00_000) as Paise, membersCount: 25, startMonth: "2026-01", commissionBp: 500,
    });
    const app = await startTestApp(db, { memberId: PRIYA });
    try {
      await app.post(`/ledgers/chits/${chit.id}/win`, { month_no: "7", bid_discount: "1,01,500", prize_date: "2026-07-06" });
      await app.post(`/ledgers/chits/${chit.id}/prize`, { account_id: bank.id, amount: "3,98,500", date: "2026-07-06" });
      const row = queryAll<{ id: string }>(db, `SELECT id FROM transactions WHERE account_id = ? AND memo LIKE 'Chit prize%'`, bank.id)[0]!;

      const cleared = await app.post(
        `/ledgers/chits/${chit.id}/win`, { clear: "1" }, { headers: { accept: "application/json" } },
      );
      const answer = await cleared.json() as { message?: string };
      assert.match(answer.message ?? "", /The prize recorded in Joint Bank on 06-07-2026 stays in that account/);
      assert.equal(queryAll(db, `SELECT id FROM transactions WHERE id = ? AND deleted_at IS NULL`, row.id).length, 1, "the row stays");

      const page = await (await app.get(`/ledgers/chits/${chit.id}`)).text();
      assert.ok(page.includes("data-prize-left"));
      assert.ok(page.includes(`href="/transaction/${row.id}"`), "with a link to the bank row");
      assert.equal((await app.get(`/transaction/${row.id}`)).status, 200);

      // A win cleared with no prize recorded says only that.
      const other = createChit(db, priya, {
        name: "Other Kuri", chitValue: rupees(1_00_000) as Paise, membersCount: 20, startMonth: "2026-01",
      });
      await app.post(`/ledgers/chits/${other.id}/win`, { month_no: "2", bid_discount: "18000" });
      const plain = await app.post(`/ledgers/chits/${other.id}/win`, { clear: "1" }, { headers: { accept: "application/json" } });
      assert.equal(((await plain.json()) as { message?: string }).message, "Cleared.");
      assert.ok(!(await (await app.get(`/ledgers/chits/${other.id}`)).text()).includes("data-prize-left"));
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  /*
   * ENGINE-90 (top-down 31-12-2026) · The prize is a figure in the household's
   * currency, and a transaction takes its amount in its account's. Recorded
   * into a dollar account the ₹3,98,500 prize landed as $3,98,500, which the
   * rupee budget read as ₹3,38,72,500 at 85.
   */
  test("ENGINE-90 · the prize is not read as dollars in a dollar account", async () => {
    const db = freshHousehold();
    recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2026-01-01", source: "t" });
    const dollars = createAccount(db, priya, {
      name: "ZZ Dollar Account", kind: "budget", subtype: "savings", currency: "USD", openingDate: "2026-01-01", openingBalance: 0,
    });
    const bank = createAccount(db, priya, {
      name: "Joint Bank", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: 0,
    });
    const chit = createChit(db, priya, {
      name: "Sree Valli 14", chitValue: rupees(5_00_000) as Paise, membersCount: 25, startMonth: "2026-01", commissionBp: 500,
    });
    const app = await startTestApp(db, { memberId: PRIYA, config: { features: { multiCurrency: true } } });
    try {
      await app.post(`/ledgers/chits/${chit.id}/win`, { month_no: "7", bid_discount: "1,01,500", prize_date: "2026-07-06" });
      const refused = await app.post(`/ledgers/chits/${chit.id}/prize`, { account_id: dollars.id, amount: "3,98,500", date: "2026-07-06" });
      assert.equal(refused.status, 422);
      const said = (await refused.text()).replace(/\s+/g, " ");
      assert.ok(said.includes("ZZ Dollar Account keeps USD, and the prize is in INR"), "it says why, naming the account");
      const count = (id: string) =>
        queryAll(db, `SELECT id FROM transactions WHERE account_id = ? AND deleted_at IS NULL`, id).length;
      assert.equal(count(dollars.id), 0, "nothing is written to the dollar account");
      // A rupee account takes it as before.
      assert.equal((await app.post(`/ledgers/chits/${chit.id}/prize`, { account_id: bank.id, amount: "3,98,500", date: "2026-07-06" })).status, 303);
      assert.equal(count(bank.id), 1);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });
});
