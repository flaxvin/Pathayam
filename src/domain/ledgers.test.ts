/**
 * LEDGERS-1 · Gold jewellery, chit funds, domestic help and the gift register:
 * the arithmetic each does, how each reaches net worth, and that a private one
 * stays its holder's in every list, the export and the activity log.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees, type Paise } from "../core/money.ts";
import { undoEvent, queryEvents, type Actor } from "../core/events.ts";
import { queryOne } from "../db/db.ts";
import { todayIST, addDays } from "../core/dates.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import {
  setGoldRate, goldRate, addJewellery, listJewellery, sellJewellery, deleteJewellery, updateJewellery,
  pieceValue, pricePerGram, gramsToMg, jewelleryTotals, canSeeJewellery,
} from "./jewellery.ts";
import {
  createChit, recordChitMonth, recordChitWin, chitSummary, dividendFromDiscount, getChit, listChits,
} from "./chits.ts";
import {
  createHelper, addHelperEntry, deleteHelperEntry, helperEntries, helperBalance, payDue, getHelper, listHelpers, unlinkedPayments,
} from "./helpers.ts";
import { createGift, listGifts, giftSummary } from "./gifts.ts";
import { netWorthStatement } from "./networth.ts";
import { memberScope } from "./member-scope.ts";
import { eventVisibility } from "./event-visibility.ts";
import { exportForMember } from "../ops/member-export.ts";
import { createAccount } from "./accounts.ts";
import { createTransaction } from "./transactions.ts";
import { assetAllocation } from "./networth.ts";
import { renderHelper } from "../web/pages/ledgers.ts";

const RAVI = "m-ravi";
const PRIYA = "m-priya";
const ravi: Actor = { memberId: RAVI, source: "ui" };
const priya: Actor = { memberId: PRIYA, source: "ui" };

function household() {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  seedMember(db, PRIYA, "Priya");
  return db;
}

const today = todayIST();
const lastYear = addDays(today, -400);

function necklace(over: Record<string, unknown> = {}) {
  return {
    name: "Mango mala", karat: 22, grossMg: 42_500, netMg: 40_000, kept: "locker",
    ownerMemberId: PRIYA, visibility: "household" as const, purchaseDate: lastYear,
    cost: rupees(2_40_000) as Paise, makingCharges: rupees(20_000) as Paise, ...over,
  };
}

describe("LEDGERS-1 · gold jewellery", () => {
  test("a piece is worth its net weight at the rate times karat over 24", () => {
    // 40 g of 22-carat at ₹13,200 a gram of 24-carat: 40 × 13,200 × 22/24 = ₹4,84,000.
    assert.equal(pieceValue(40_000, 22, rupees(13_200) as Paise), rupees(4_84_000));
    assert.equal(pricePerGram(rupees(13_200) as Paise, 24), 13_200 * 1_000_000);
    assert.equal(gramsToMg("11.664"), 11_664);
    assert.equal(gramsToMg("8 g"), 8_000);
    assert.throws(() => gramsToMg("8.12345"), /three decimals/);
  });

  test("valued at the typed rate, counted in net worth as gold, making charges in its cost", () => {
    const db = household();
    const piece = addJewellery(db, priya, necklace());
    let [view] = listJewellery(db, { viewerMemberId: PRIYA });
    assert.equal(view!.value, null, "no rate yet, so no value");
    assert.equal(view!.cost, rupees(2_40_000));

    setGoldRate(db, ravi, { rate: rupees(13_200) as Paise, asOf: today });
    [view] = listJewellery(db, { viewerMemberId: PRIYA });
    assert.equal(view!.value, rupees(4_84_000));
    assert.equal(goldRate(db)!.source, "typed");

    const lot = queryOne<{ fees: number; cost: number }>(db, `SELECT fees, cost FROM lots WHERE holding_id = ?`, piece.holding_id)!;
    assert.equal(lot.fees, rupees(20_000));
    assert.equal(lot.cost, rupees(2_40_000));

    const nw = netWorthStatement(db, today, "INR", { viewerMemberId: PRIYA });
    assert.equal(nw.totalAssets, rupees(4_84_000));
    const gold = assetAllocation(db, today, "INR", { viewerMemberId: PRIYA }).byClass.find((s) => s.key === "gold");
    assert.equal(gold?.value, rupees(4_84_000));
    assert.deepEqual(jewelleryTotals([view!]).fineMg, Math.round((40_000 * 22) / 24));
  });

  test("a sale books the gain through the portfolio and keeps the piece, marked sold", () => {
    const db = household();
    const piece = addJewellery(db, priya, necklace());
    setGoldRate(db, ravi, { rate: rupees(13_200) as Paise, asOf: today });
    const { realisedGain } = sellJewellery(db, priya, piece.id, { date: today, amount: rupees(4_50_000) as Paise });
    assert.equal(realisedGain, rupees(2_10_000));
    const [view] = listJewellery(db, { viewerMemberId: PRIYA });
    assert.equal(view!.sold_on, today);
    assert.equal(view!.cost, rupees(2_40_000));
    assert.equal(netWorthStatement(db, today, "INR", { viewerMemberId: PRIYA }).totalAssets, 0);
    assert.throws(() => sellJewellery(db, priya, piece.id, { date: today, amount: 1 as Paise }), /already/);
  });

  test("weights and karat are checked; net and karat cannot change after adding", () => {
    const db = household();
    assert.throws(() => addJewellery(db, priya, necklace({ netMg: 50_000 })), /more than the gross/);
    assert.throws(() => addJewellery(db, priya, necklace({ karat: 21 })), /karat/);
    assert.throws(() => addJewellery(db, priya, necklace({ makingCharges: rupees(3_00_000) })), /less than it/);
    const piece = addJewellery(db, priya, necklace());
    assert.throws(() => updateJewellery(db, priya, piece.id, { name: "x", karat: 18, grossMg: 42_500, netMg: 40_000, kept: "home" }), /cannot change/);
    const after = updateJewellery(db, priya, piece.id, { name: "Mango mala", karat: 22, grossMg: 42_500, netMg: 40_000, kept: "pledged" });
    assert.equal(after.kept, "pledged");
  });

  test("delete takes it out of net worth, and the activity log puts it back", () => {
    const db = household();
    const piece = addJewellery(db, priya, necklace());
    setGoldRate(db, ravi, { rate: rupees(13_200) as Paise, asOf: today });
    deleteJewellery(db, priya, piece.id);
    assert.equal(netWorthStatement(db).totalAssets, 0);
    const event = queryEvents(db, {}).find((e) => e.entity === "jewellery" && e.action === "delete")!;
    undoEvent(db, event.id, priya);
    assert.equal(netWorthStatement(db).totalAssets, rupees(4_84_000));
  });

  test("a private piece is its owner's alone", () => {
    const db = household();
    const piece = addJewellery(db, priya, necklace({ visibility: "private" }));
    setGoldRate(db, ravi, { rate: rupees(13_200) as Paise, asOf: today });
    assert.equal(listJewellery(db, { viewerMemberId: RAVI }).length, 0);
    assert.equal(canSeeJewellery(db, piece.id, RAVI), false);
    assert.equal(netWorthStatement(db, today, "INR", { viewerMemberId: RAVI }).totalAssets, 0);
    assert.ok(memberScope(db, RAVI).hides(piece.id));
    const file = exportForMember(db, RAVI) as { data: Record<string, unknown[]> };
    assert.equal(file.data.jewellery!.length, 0);
    const see = eventVisibility(db, RAVI);
    assert.ok(!queryEvents(db, {}).filter((e) => e.entity === "jewellery").some(see));
    assert.equal(listJewellery(db, { viewerMemberId: PRIYA }).length, 1);
  });
});

describe("LEDGERS-1 · chit funds", () => {
  // ₹1,00,000 over 20 members and months, ₹5,000 a month, 5% to the foreman.
  const terms = { name: "Kuries 14/B", chitValue: rupees(1_00_000) as Paise, membersCount: 20, startMonth: "2026-01", commissionBp: 500 };

  test("a month's dividend is the discount less the commission, shared", () => {
    // ₹20,000 discount less ₹5,000 commission over 20: ₹750.
    assert.equal(dividendFromDiscount({ chit_value: rupees(1_00_000), commission_bp: 500, members_count: 20 }, rupees(20_000) as Paise), rupees(750));
    assert.equal(dividendFromDiscount({ chit_value: rupees(1_00_000), commission_bp: 500, members_count: 20 }, rupees(1_000) as Paise), 0);
  });

  test("before winning, what was paid is an asset; after, what is to come is a liability", () => {
    const db = household();
    const chit = createChit(db, ravi, terms);
    assert.equal(chit.instalment, rupees(5_000));
    recordChitMonth(db, ravi, chit.id, { monthNo: 1, dividend: 0 as Paise, paid: rupees(5_000) as Paise, paidOn: "2026-01-05" });
    recordChitMonth(db, ravi, chit.id, { monthNo: 2, dividend: rupees(750) as Paise, paid: rupees(4_250) as Paise, paidOn: "2026-02-05" });
    let s = chitSummary(db, getChit(db, chit.id)!, "2026-03-01");
    assert.equal(s.paid, rupees(9_250));
    assert.equal(s.asset, rupees(9_250));
    assert.equal(s.liability, 0);
    assert.equal(s.rate, null);

    recordChitWin(db, ravi, chit.id, { monthNo: 2, bidDiscount: rupees(20_000) as Paise, prizeDate: "2026-02-06" });
    s = chitSummary(db, getChit(db, chit.id)!, "2026-03-01");
    assert.equal(s.received, rupees(80_000));
    assert.equal(s.asset, 0);
    // 18 months to come at the full ₹5,000.
    assert.equal(s.liability, rupees(90_000));
    assert.equal(s.rateKind, "cost");
    assert.ok(s.rate !== null && s.rate > 0);

    const nw = netWorthStatement(db, today, "INR", { viewerMemberId: RAVI });
    assert.equal(nw.totalLiabilities, rupees(90_000));
  });

  test("winning late is a return", () => {
    const db = household();
    const chit = createChit(db, ravi, { ...terms, startMonth: "2024-01" });
    for (let n = 1; n <= 20; n++) {
      const month = `${2024 + Math.floor((n - 1) / 12)}-${String(((n - 1) % 12) + 1).padStart(2, "0")}`;
      recordChitMonth(db, ravi, chit.id, { monthNo: n, dividend: rupees(500) as Paise, paid: rupees(4_500) as Paise, paidOn: `${month}-05` });
    }
    recordChitWin(db, ravi, chit.id, { monthNo: 20, bidDiscount: rupees(5_000) as Paise, prizeDate: "2025-08-06" });
    const s = chitSummary(db, getChit(db, chit.id)!, today);
    assert.equal(s.paid, rupees(90_000));
    assert.equal(s.received, rupees(95_000));
    assert.equal(s.rateKind, "return");
    assert.equal(s.liability, 0);
  });

  test("UI-91 · a prize taken part-way through has a rate: the one nearest nought", () => {
    // ₹5,00,000 over 25 members and months; won in month 9 at a ₹56,000 discount,
    // fourteen instalments paid, eleven to come. Money in, the prize, money in
    // again: worth less than nothing at -99.99% and at 10,000% alike, so the
    // whole-span search found no rate and the page said "Not enough dated payments".
    const db = household();
    const chit = createChit(db, ravi, { name: "Group 14", chitValue: rupees(5_00_000) as Paise, membersCount: 25, startMonth: "2025-11", commissionBp: 500 });
    const dividends = [3160, 2920, 2680, 2440, 2200, 1960, 1720, 1480, 1240, 1000, 760, 520, 280, 200];
    dividends.forEach((d, i) => {
      const month = `${2025 + Math.floor((10 + i) / 12)}-${String(((10 + i) % 12) + 1).padStart(2, "0")}`;
      recordChitMonth(db, ravi, chit.id, {
        monthNo: i + 1, dividend: rupees(d) as Paise, paid: rupees(20_000 - d) as Paise, paidOn: `${month}-05`,
      });
    });
    recordChitWin(db, ravi, chit.id, { monthNo: 9, bidDiscount: rupees(56_000) as Paise, prizeDate: "2026-07-07" });
    const s = chitSummary(db, getChit(db, chit.id)!, "2026-12-31");
    assert.equal(s.paid, rupees(2_57_440));
    assert.equal(s.received, rupees(4_44_000));
    assert.equal(s.liability, rupees(2_20_000));
    assert.equal(s.rateKind, "cost");
    assert.equal(s.rateNote, null);
    // ₹33,440 more goes in than comes out; about 26% a year on the money held meanwhile.
    assert.ok(s.rate !== null && s.rate > 25 && s.rate < 27, `rate ${s.rate}`);
  });

  test("refuses what cannot be", () => {
    const db = household();
    const chit = createChit(db, ravi, terms);
    assert.throws(() => recordChitMonth(db, ravi, chit.id, { monthNo: 21, dividend: 0 as Paise, paid: null, paidOn: null }), /1 to 20/);
    assert.throws(() => recordChitWin(db, ravi, chit.id, { monthNo: 3, bidDiscount: rupees(1_00_000) as Paise }), /less than the chit value/);
    assert.throws(() => createChit(db, ravi, { ...terms, visibility: "private" }), /needs somebody/);
  });

  test("a private chit is hidden from everyone else, and its months go with it", () => {
    const db = household();
    const chit = createChit(db, ravi, { ...terms, holderMemberId: RAVI, visibility: "private" });
    recordChitMonth(db, ravi, chit.id, { monthNo: 1, dividend: 0 as Paise, paid: rupees(5_000) as Paise, paidOn: "2026-01-05" });
    assert.equal(listChits(db, { viewerMemberId: PRIYA }).length, 0);
    assert.equal(netWorthStatement(db, today, "INR", { viewerMemberId: PRIYA }).totalAssets, 0);
    const file = exportForMember(db, PRIYA) as { data: Record<string, unknown[]> };
    assert.equal(file.data.chits!.length, 0);
    assert.equal(file.data.chit_months!.length, 0);
    const see = eventVisibility(db, PRIYA);
    assert.ok(!queryEvents(db, {}).filter((e) => e.entity === "chit").some(see));
    assert.equal(listChits(db, { viewerMemberId: RAVI }).length, 1);
  });
});

describe("LEDGERS-1 · domestic help", () => {
  test("pay falls due each pay day at the rate in force; a raise is a new rate", () => {
    const db = household();
    // Started on a pay day, so every period is a whole month (ENGINE-P5).
    const h = createHelper(db, ravi, { name: "Lakshmi", startedOn: "2026-01-07", payDay: 7, monthlyPay: rupees(8_000) as Paise });
    addHelperEntry(db, ravi, h.id, { date: "2026-04-01", kind: "rate", amount: rupees(9_000) as Paise });
    const due = payDue(getHelper(db, h.id)!, helperEntries(db, h.id), "2026-06-30");
    assert.deepEqual(due.map((d) => d.date), ["2026-02-07", "2026-03-07", "2026-04-07", "2026-05-07", "2026-06-07"]);
    const b = helperBalance(db, getHelper(db, h.id)!, "2026-06-30");
    // Feb, Mar at 8,000; Apr, May, Jun at 9,000.
    assert.equal(b.payDue, rupees(43_000));
    assert.equal(b.currentRate, rupees(9_000));
  });

  test("an advance is recovered from later pay; bonus and leave move the balance", () => {
    const db = household();
    const h = createHelper(db, ravi, { name: "Lakshmi", startedOn: "2026-01-07", payDay: 7, monthlyPay: rupees(8_000) as Paise });
    addHelperEntry(db, ravi, h.id, { date: "2026-01-20", kind: "advance", amount: rupees(4_000) as Paise });
    // February: ₹2,000 kept back, ₹6,000 handed over.
    addHelperEntry(db, ravi, h.id, { date: "2026-02-07", kind: "recovery", amount: rupees(2_000) as Paise });
    addHelperEntry(db, ravi, h.id, { date: "2026-02-07", kind: "paid", amount: rupees(6_000) as Paise });
    let b = helperBalance(db, getHelper(db, h.id)!, "2026-02-28");
    assert.equal(b.advanceOutstanding, rupees(2_000));
    // Owed 8,000; settled 6,000 paid + 2,000 kept back; 2,000 of advance still out.
    assert.equal(b.balance, rupees(-2_000));
    addHelperEntry(db, ravi, h.id, { date: "2026-03-01", kind: "bonus", amount: rupees(8_000) as Paise });
    addHelperEntry(db, ravi, h.id, { date: "2026-03-05", kind: "deduction", amount: rupees(500) as Paise });
    b = helperBalance(db, getHelper(db, h.id)!, "2026-03-31");
    // + 8,000 March pay + 8,000 bonus − 500 leave − 2,000 advance still out.
    assert.equal(b.balance, rupees(13_500));
    assert.throws(() => addHelperEntry(db, ravi, h.id, { date: "2026-03-07", kind: "recovery", amount: rupees(3_000) as Paise }), /Only ₹2,000/);
  });

  test("ENGINE-P5 (td 06-12) · a part month is paid by the days worked, at either end", () => {
    const db = household();
    // Started on the 10th with pay on the 7th: the first period is 7 Jan to
    // 7 Feb, 31 days, of which 28 were worked.
    const h = createHelper(db, ravi, {
      name: "Lakshmi", startedOn: "2026-01-10", payDay: 7, monthlyPay: rupees(31_000) as Paise,
      endedOn: "2026-03-17",
    });
    const due = payDue(getHelper(db, h.id)!, helperEntries(db, h.id), "2026-06-30");
    assert.deepEqual(due.map((d) => [d.date, d.amount, d.days ?? null]), [
      ["2026-02-07", rupees(28_000), { worked: 28, of: 31 }],
      ["2026-03-07", rupees(31_000), null],
      // Left on the 17th: 10 of the 31 days from 7 March to 7 April.
      ["2026-03-17", rupees(10_000), { worked: 10, of: 31 }],
    ]);
    assert.equal(helperBalance(db, getHelper(db, h.id)!, "2026-06-30").payDue, rupees(69_000));
  });

  test("ENGINE-P5 · started and left inside one period: only those days", () => {
    const db = household();
    const h = createHelper(db, ravi, {
      name: "Ramu", startedOn: "2026-01-10", payDay: 1, monthlyPay: rupees(31_000) as Paise, endedOn: "2026-01-20",
    });
    const due = payDue(getHelper(db, h.id)!, helperEntries(db, h.id), "2026-06-30");
    assert.deepEqual(due.map((d) => [d.date, d.amount]), [["2026-01-20", rupees(10_000)]]);
  });

  test("ENGINE-P5 · the ledger page says the days", () => {
    const db = household();
    const h = createHelper(db, ravi, {
      name: "Lakshmi", startedOn: "2026-01-10", payDay: 7, monthlyPay: rupees(31_000) as Paise,
    });
    const helper = getHelper(db, h.id)!;
    const out = String(renderHelper({
      helper, balance: helperBalance(db, helper, "2026-02-28"), entries: helperEntries(db, h.id),
      due: payDue(helper, helperEntries(db, h.id), "2026-02-28"), unlinked: [], members: [], payees: [], today: "2026-02-28",
    }));
    assert.match(out, /Pay due, 28 of 31 days/);
  });

  test("payments to the helper's payee can be brought in once each", () => {
    const db = household();
    const bank = createAccount(db, ravi, { name: "SB", kind: "budget", subtype: "savings", openingBalance: rupees(50_000) as Paise });
    const t = createTransaction(db, ravi, { accountId: bank.id, amount: -rupees(8_000) as Paise, date: "2026-02-07", payeeName: "Lakshmi" });
    const payee = queryOne<{ payee_id: string }>(db, `SELECT payee_id FROM transactions WHERE id = ?`, t.id)!.payee_id;
    const h = createHelper(db, ravi, { name: "Lakshmi", startedOn: "2026-01-10", payeeId: payee, monthlyPay: rupees(8_000) as Paise });
    const offered = unlinkedPayments(db, getHelper(db, h.id)!, RAVI);
    assert.equal(offered.length, 1);
    assert.equal(offered[0]!.amount, rupees(8_000));
    addHelperEntry(db, ravi, h.id, { date: offered[0]!.date, kind: "paid", amount: offered[0]!.amount, transactionId: t.id });
    assert.equal(unlinkedPayments(db, getHelper(db, h.id)!, RAVI).length, 0);
    assert.throws(() => addHelperEntry(db, ravi, h.id, { date: "2026-02-07", kind: "paid", amount: 1 as Paise, transactionId: t.id }), /already/);
  });

  test("weekly 16-12 · undoing a removed entry does not count a payment brought in again twice", () => {
    const db = household();
    const bank = createAccount(db, ravi, { name: "SB", kind: "budget", subtype: "savings", openingBalance: rupees(50_000) as Paise });
    const t = createTransaction(db, ravi, { accountId: bank.id, amount: -rupees(8_000) as Paise, date: "2026-02-07", payeeName: "Lakshmi" });
    const payee = queryOne<{ payee_id: string }>(db, `SELECT payee_id FROM transactions WHERE id = ?`, t.id)!.payee_id;
    const h = createHelper(db, ravi, { name: "Lakshmi", startedOn: "2026-01-07", payDay: 7, payeeId: payee, monthlyPay: rupees(8_000) as Paise });
    const first = addHelperEntry(db, ravi, h.id, { date: "2026-02-07", kind: "paid", amount: rupees(8_000) as Paise, transactionId: t.id });
    deleteHelperEntry(db, ravi, h.id, first.id);
    // Brought in again from "Bring in payments", where it is offered once more.
    addHelperEntry(db, ravi, h.id, { date: "2026-02-07", kind: "paid", amount: rupees(8_000) as Paise, transactionId: t.id });
    const removal = queryEvents(db, {}).find((e) => e.entity === "helper" && e.action === "entry-delete")!;
    const result = (() => {
      try { return undoEvent(db, removal.id, ravi, { force: true }); } catch (e) { return { ok: false, reason: String(e) }; }
    })();
    assert.equal(result.ok, false, "refused: that payment is in the register again");
    assert.match(String(result.reason), /already in the register/);
    const paid = helperEntries(db, h.id).filter((e) => e.kind === "paid");
    assert.equal(paid.length, 1, "the ₹8,000 is counted once");
    assert.equal(helperBalance(db, getHelper(db, h.id)!, "2026-02-28").paid, rupees(8_000));
  });

  test("a private helper's register is its holder's", () => {
    const db = household();
    const h = createHelper(db, priya, { name: "Driver", startedOn: "2026-01-01", holderMemberId: PRIYA, visibility: "private", monthlyPay: rupees(15_000) as Paise });
    assert.equal(listHelpers(db, { viewerMemberId: RAVI }).length, 0);
    const file = exportForMember(db, RAVI) as { data: Record<string, unknown[]> };
    assert.equal(file.data.helpers!.length, 0);
    assert.equal(file.data.helper_entries!.length, 0);
    assert.ok(memberScope(db, RAVI).hides(h.id));
  });

  test("undo removes an entry", () => {
    const db = household();
    const h = createHelper(db, ravi, { name: "Lakshmi", startedOn: "2026-01-10", monthlyPay: rupees(8_000) as Paise });
    addHelperEntry(db, ravi, h.id, { date: "2026-01-20", kind: "advance", amount: rupees(4_000) as Paise });
    const event = queryEvents(db, {}).find((e) => e.entity === "helper" && e.action === "entry")!;
    undoEvent(db, event.id, ravi);
    assert.equal(helperBalance(db, getHelper(db, h.id)!, "2026-01-31").advances, 0);
  });
});

describe("LEDGERS-1 · gift register", () => {
  test("per family, what went each way and the latest of each", () => {
    const db = household();
    createGift(db, ravi, { direction: "received", person: "Suresh", family: "Menon family", occasion: "Our wedding", date: "2019-05-12", amount: rupees(5_001) as Paise });
    createGift(db, ravi, { direction: "received", person: "Lata", family: "menon  family", occasion: "Housewarming", date: "2022-08-01", item: "Silver lamp" });
    createGift(db, ravi, { direction: "given", person: "Suresh", family: "Menon Family", occasion: "Daughter's wedding", date: "2026-01-20", amount: rupees(10_001) as Paise, item: "Gold coin 2 g" });
    createGift(db, ravi, { direction: "given", person: "Asha", occasion: "Naming ceremony", date: "2026-03-01", amount: rupees(1_001) as Paise });
    const parties = giftSummary(listGifts(db, { viewerMemberId: RAVI }));
    assert.equal(parties.length, 2);
    const menon = parties.find((p) => p.name.toLowerCase().startsWith("menon"))!;
    assert.equal(menon.received, rupees(5_001));
    assert.equal(menon.given, rupees(10_001));
    assert.deepEqual(menon.receivedItems, ["Silver lamp"]);
    assert.deepEqual(menon.people.sort(), ["Lata", "Suresh"]);
    assert.equal(menon.lastGiven!.occasion, "Daughter's wedding");
    assert.equal(listGifts(db, { viewerMemberId: RAVI, search: "asha" }).length, 1);
  });

  test("needs an amount or an item; a cash gift links to money moving the right way", () => {
    const db = household();
    assert.throws(() => createGift(db, ravi, { direction: "given", person: "X", date: "2026-01-01" }), /amount, or what/);
    const bank = createAccount(db, ravi, { name: "SB", kind: "budget", subtype: "savings", openingBalance: rupees(50_000) as Paise });
    const out = createTransaction(db, ravi, { accountId: bank.id, amount: -rupees(1_001) as Paise, date: "2026-01-01" });
    assert.throws(() => createGift(db, ravi, { direction: "received", person: "X", date: "2026-01-01", amount: rupees(1_001) as Paise, transactionId: out.id }), /coming in/);
    assert.ok(createGift(db, ravi, { direction: "given", person: "X", date: "2026-01-01", amount: rupees(1_001) as Paise, transactionId: out.id }));
  });

  test("a private gift stays with its holder", () => {
    const db = household();
    const g = createGift(db, priya, { direction: "given", person: "Friend", date: "2026-01-01", amount: rupees(2_000) as Paise, holderMemberId: PRIYA, visibility: "private" });
    assert.equal(listGifts(db, { viewerMemberId: RAVI }).length, 0);
    assert.ok(memberScope(db, RAVI).hides(g.id));
    const file = exportForMember(db, RAVI) as { data: Record<string, unknown[]> };
    assert.equal(file.data.gifts!.length, 0);
    const see = eventVisibility(db, RAVI);
    assert.ok(!queryEvents(db, {}).filter((e) => e.entity === "gift").some(see));
  });
});
