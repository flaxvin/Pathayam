/**
 * RSU-1 · Employee share grants, vests, perquisite, foreign dividends and the
 * Schedule FA helper.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { execute } from "../db/db.ts";
import { createAccount } from "./accounts.ts";
import { createTransaction } from "./transactions.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPrice, recordFxRate, listHoldings, lotsFor, viewHolding,
} from "./assets.ts";
import { units, price } from "../portfolio/holdings.ts";
import { gainsBucketsForYear } from "./capital-gains-tax.ts";
import {
  specifiedDate, vestSchedule, createGrant, recordVest, previewVest, deleteVest, cancelGrant, deleteGrant,
  listGrantViews, recordTtRate, rupeeRate, parseTtRates, foreignIncomeForYear, setForeignIncomeChoices,
  recordForeignDividend, scheduleFa, addMonthsToDate,
} from "./equity-comp.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import { renderScheduleFa } from "../web/pages/equity.ts";

const ravi: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const broker = createAssetAccount(db, ravi, { name: "US broker", subtype: "investment" }).id;
  const stock = findOrCreateInstrument(db, ravi, {
    name: "Fictional US Corp", kind: "equity", symbol: "FUSC", currency: "USD", provider: "manual",
  }).id;
  const grant = createGrant(db, ravi, {
    accountId: broker, instrumentId: stock, kind: "rsu", employer: "Fictional US Corp",
    grantDate: "2025-01-15", units: units(48), cliffMonths: 12, everyMonths: 3, totalMonths: 48,
  });
  return { db, broker, stock, grant };
}

describe("specified date (Income-tax Rules 2026 r.206)", () => {
  test("is the last day of the month before", () => {
    assert.equal(specifiedDate("2026-06-15"), "2026-05-31");
    assert.equal(specifiedDate("2026-03-01"), "2026-02-28");
    assert.equal(specifiedDate("2026-01-10"), "2025-12-31");
  });
});

describe("vesting schedule", () => {
  test("a one-year cliff then quarterly, whole shares, summing to the grant", () => {
    const t = vestSchedule({ units: units(48), vest_start: "2025-01-15", cliff_months: 12, every_months: 3, total_months: 48 });
    assert.equal(t[0]!.date, "2026-01-15");
    assert.equal(t[0]!.units, units(12));
    assert.equal(t[1]!.date, "2026-04-15");
    assert.equal(t[1]!.units, units(3));
    assert.equal(t.length, 13);
    assert.equal(t.reduce((s, x) => s + x.units, 0), units(48));
    assert.equal(t.at(-1)!.date, "2029-01-15");
  });

  test("uneven grants round to whole shares and the last takes the rest", () => {
    const t = vestSchedule({ units: units(10), vest_start: "2025-01-31", cliff_months: 0, every_months: 3, total_months: 12 });
    assert.deepEqual(t.map((x) => x.units / 1000), [2, 3, 2, 3]);
    assert.equal(t[0]!.date, "2025-04-30");
    assert.equal(addMonthsToDate("2025-01-31", 1), "2025-02-28");
  });
});

describe("a vest", () => {
  test("perquisite is FMV x units at SBI's rate for the month end before; lot cost is the same FMV", () => {
    const { db, grant } = setup();
    recordTtRate(db, { currency: "USD", asOf: "2025-12-31", rate: 85.5 });
    const vest = recordVest(db, ravi, { grantId: grant.id, date: "2026-01-15", units: units(12), fmv: price(200) });
    assert.equal(vest.rate, 85.5);
    assert.equal(vest.rate_date, "2025-12-31");
    assert.equal(vest.rate_source, "sbi-tt");
    assert.equal(vest.perquisite, 12 * 200 * 85.5 * 100);
    const holding = listHoldings(db)[0]!;
    const lots = lotsFor(db, holding.id);
    assert.equal(lots.length, 1);
    assert.equal(lots[0]!.cost, vest.perquisite);
    assert.equal(lots[0]!.fxRate, 85.5);
  });

  test("falls back to the stored reference rate and says so; refuses with no rate at all", () => {
    const { db, grant } = setup();
    assert.throws(
      () => previewVest(db, { grantId: grant.id, date: "2026-01-15", units: units(12), fmv: price(200) }),
      /No USD rate is stored for 31-12-2025/,
    );
    recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2025-12-30", source: "frankfurter" });
    const p = previewVest(db, { grantId: grant.id, date: "2026-01-15", units: units(12), fmv: price(200) });
    assert.equal(p.rate.source, "reference");
    // A rate the employer used wins.
    const given = previewVest(db, { grantId: grant.id, date: "2026-01-15", units: units(12), fmv: price(200), rate: 86 });
    assert.equal(given.rate.source, "given");
    assert.equal(given.perquisite, 12 * 200 * 86 * 100);
  });

  test("sell-to-cover sells only the vested units, at a gain of price less FMV", () => {
    const { db, grant } = setup();
    recordTtRate(db, { currency: "USD", asOf: "2025-12-31", rate: 80 });
    recordVest(db, ravi, {
      grantId: grant.id, date: "2026-01-15", units: units(12), fmv: price(200),
      coverUnits: units(4), coverPrice: price(201),
    });
    const holding = listHoldings(db)[0]!;
    assert.equal(lotsFor(db, holding.id)[0]!.units, units(8));
    const view = viewHolding(db, holding.id, "2026-01-20");
    assert.equal(view!.units, units(8));
    // The cover sale: 4 x $1 x ₹80 gain, short-term, and nothing from older lots.
    const g = gainsBucketsForYear(db, 2025, "m");
    assert.equal(g.slabRated + g.unclassified + g.otherLong + g.equityShort + g.equityLong, 4 * 1 * 80 * 100);
  });

  test("cannot vest more than the grant; delete takes the lot back", () => {
    const { db, grant } = setup();
    recordTtRate(db, { currency: "USD", asOf: "2025-12-31", rate: 80 });
    assert.throws(
      () => recordVest(db, ravi, { grantId: grant.id, date: "2026-01-15", units: units(49), fmv: price(200) }),
      /Only 48 units/,
    );
    const v = recordVest(db, ravi, { grantId: grant.id, date: "2026-01-15", units: units(12), fmv: price(200), coverUnits: units(2) });
    assert.throws(() => deleteGrant(db, ravi, grant.id), /Units have vested/);
    deleteVest(db, ravi, v.id);
    assert.equal(lotsFor(db, listHoldings(db)[0]!.id).length, 0);
    deleteGrant(db, ravi, grant.id);
  });

  test("an ESOP's perquisite takes off the exercise price; its lot is at FMV", () => {
    const { db, broker, stock } = setup();
    recordTtRate(db, { currency: "USD", asOf: "2026-02-28", rate: 80 });
    const esop = createGrant(db, ravi, {
      accountId: broker, instrumentId: stock, kind: "esop", employer: "Fictional US Corp",
      grantDate: "2024-01-01", units: units(100), exercisePrice: price(50), cliffMonths: 0, everyMonths: 12, totalMonths: 48,
    });
    const v = recordVest(db, ravi, { grantId: esop.id, date: "2026-03-10", units: units(10), fmv: price(150) });
    assert.equal(v.perquisite, 10 * 100 * 80 * 100);
    const lot = lotsFor(db, listHoldings(db)[0]!.id)[0]!;
    assert.equal(lot.cost, 10 * 150 * 80 * 100);
  });
});

describe("grants page", () => {
  test("unvested units are shown with a value and never counted; forfeiting clears them", () => {
    const { db, grant, stock } = setup();
    recordTtRate(db, { currency: "USD", asOf: "2025-12-31", rate: 80 });
    recordVest(db, ravi, { grantId: grant.id, date: "2026-01-15", units: units(12), fmv: price(200) });
    recordPrice(db, { instrumentId: stock, price: price(210), asOf: "2026-02-01", source: "manual" });
    recordFxRate(db, { base: "USD", quote: "INR", rate: 84, asOf: "2026-02-01", source: "frankfurter" });
    let [view] = listGrantViews(db, { viewerMemberId: "m", today: "2026-02-02" });
    assert.equal(view!.vestedUnits, units(12));
    assert.equal(view!.unvestedUnits, units(36));
    assert.equal(view!.nextVest!.date, "2026-04-15");
    assert.equal(view!.unvestedValue, 36 * 210 * 84 * 100);
    assert.match(view!.unvestedNote, /Not counted in net worth/);
    cancelGrant(db, ravi, grant.id, "2026-03-01");
    [view] = listGrantViews(db, { viewerMemberId: "m", today: "2026-03-02" });
    assert.equal(view!.unvestedUnits, 0);
    assert.equal(view!.nextVest, null);
  });

  test("a grant in another member's private account is not listed", () => {
    const { db, broker } = setup();
    seedMember(db, "p", "Priya");
    execute(db, `UPDATE accounts SET visibility = 'private', holder_member_id = 'm' WHERE id = ?`, broker);
    assert.equal(listGrantViews(db, { viewerMemberId: "p" }).length, 0);
    assert.equal(listGrantViews(db, { viewerMemberId: "m" }).length, 1);
  });
});

describe("tax year", () => {
  test("perquisite shown, added only when chosen; dividends with tax withheld added by default", () => {
    const { db, grant } = setup();
    recordTtRate(db, { currency: "USD", asOf: "2026-04-30", rate: 85 });
    recordTtRate(db, { currency: "USD", asOf: "2026-05-29", rate: 86 });
    recordVest(db, ravi, { grantId: grant.id, date: "2026-05-15", units: units(12), fmv: price(100) });
    const holding = listHoldings(db)[0]!;
    // Paid 10-06: the rate of the last day of May, falling back to the 29th.
    const d = recordForeignDividend(db, ravi, { holdingId: holding.id, date: "2026-06-10", grossMinor: 1000, withheldMinor: 250 });
    assert.equal(d.rate.asOf, "2026-05-29");
    assert.equal(d.gross, 10 * 86 * 100);
    assert.equal(d.withheld, 2.5 * 86 * 100);
    let fi = foreignIncomeForYear(db, 2026, "m");
    assert.equal(fi.perquisite, 12 * 100 * 85 * 100);
    assert.equal(fi.dividends, 86000);
    assert.equal(fi.withheld, 21500);
    assert.equal(fi.choices.addPerquisite, false);
    assert.equal(fi.added, 86000);
    setForeignIncomeChoices(db, "m", 2026, { addPerquisite: true, addDividends: false });
    fi = foreignIncomeForYear(db, 2026, "m");
    assert.equal(fi.added, 12 * 100 * 85 * 100);
    // Another member's estimate has none of it.
    seedMember(db, "p", "Priya");
    execute(db, `UPDATE accounts SET holder_member_id = 'm'`);
    assert.equal(foreignIncomeForYear(db, 2026, "p").perquisite, 0);
  });
});

describe("SBI rates", () => {
  test("a pasted list reads dates in either order; a holiday takes the day before", () => {
    const { rows, skipped } = parseTtRates("31-03-2026, 94.12\n2026-03-30\t94.05\nnot a rate");
    assert.deepEqual(rows, [{ asOf: "2026-03-31", rate: 94.12 }, { asOf: "2026-03-30", rate: 94.05 }]);
    assert.deepEqual(skipped, ["not a rate"]);
    const db = freshDb();
    recordTtRate(db, { currency: "USD", asOf: "2026-03-27", rate: 94 });
    assert.equal(rupeeRate(db, "USD", "2026-03-29")!.asOf, "2026-03-27");
    assert.equal(rupeeRate(db, "USD", "2026-04-10"), null);
    assert.throws(() => recordTtRate(db, { currency: "INR", asOf: "2026-03-27", rate: 1 }), /foreign currency/);
  });
});

describe("Schedule FA", () => {
  test("initial, peak, closing, dividends and proceeds for the calendar year, with what is missing", () => {
    const { db, grant, stock } = setup();
    for (const [d, r] of [["2025-12-31", 80], ["2026-01-31", 81], ["2026-06-30", 82], ["2026-12-31", 83]] as const) {
      recordTtRate(db, { currency: "USD", asOf: d, rate: r });
    }
    recordVest(db, ravi, { grantId: grant.id, date: "2026-01-15", units: units(12), fmv: price(100), coverUnits: units(2) });
    recordPrice(db, { instrumentId: stock, price: price(150), asOf: "2026-06-30", source: "manual" });
    recordPrice(db, { instrumentId: stock, price: price(120), asOf: "2026-12-31", source: "manual" });
    const fa = scheduleFa(db, 2026, "m", "2027-01-05");
    assert.equal(fa.partial, false);
    assert.equal(fa.holdings.length, 1);
    const h = fa.holdings[0]!;
    assert.equal(h.acquired, "2026-01-15");
    // 12 units at $100, ₹80: 10 kept and 2 sold to cover.
    assert.equal(h.initial, 12 * 100 * 80 * 100);
    assert.equal(h.peak.date, "2026-06-30");
    assert.equal(h.peak.inr, 10 * 150 * 82 * 100);
    assert.equal(h.closing.inr, 10 * 120 * 83 * 100);
    assert.equal(h.proceeds, 2 * 100 * 80 * 100);
    assert.match(h.notes.join(" "), /approximate/);
    assert.ok(fa.missing.some((m) => /no daily prices/.test(m)));
    // Nothing in a year before any was held.
    assert.equal(scheduleFa(db, 2024, "m", "2027-01-05").holdings.length, 0);
  });

  test("a foreign account's peak and closing balance in its own currency and in rupees", () => {
    const db = freshDb();
    seedMember(db, "m", "Ravi");
    const acc = createAccount(db, ravi, {
      name: "US savings", kind: "tracking", subtype: "savings", currency: "USD",
      openingDate: "2025-06-01", openingBalance: 100_000,
    }).id;
    createTransaction(db, ravi, { accountId: acc, date: "2026-03-01", amount: 50_000, cleared: true });
    createTransaction(db, ravi, { accountId: acc, date: "2026-05-01", amount: -120_000, cleared: true });
    recordTtRate(db, { currency: "USD", asOf: "2026-03-01", rate: 90 });
    recordFxRate(db, { base: "USD", quote: "INR", rate: 88, asOf: "2026-12-31", source: "frankfurter" });
    const fa = scheduleFa(db, 2026, "m", "2027-01-05");
    const a = fa.accounts.find((x) => x.accountId === acc)!;
    assert.equal(a.peak.native, 150_000);
    assert.equal(a.peak.inr, 1500 * 90 * 100);
    assert.equal(a.closing.native, 30_000);
    assert.equal(a.closing.inr, 300 * 88 * 100);
    assert.ok(fa.missing.some((m) => /reference rate/.test(m)));
  });

  test("TD6-ENGINE-3 · a Kuwaiti dinar account and a yen holding show their own currency's figure, not a hundredth-based one", () => {
    const db = freshDb();
    seedMember(db, "m", "Ravi");
    // 500.250 dinars: three decimals, so 500250 minor units.
    const acc = createAccount(db, ravi, {
      name: "Kuwait savings", kind: "tracking", subtype: "savings", currency: "KWD",
      openingDate: "2025-06-01", openingBalance: 500_250,
    }).id;
    recordTtRate(db, { currency: "KWD", asOf: "2026-12-31", rate: 280 });
    const broker = createAssetAccount(db, ravi, { name: "Japan broker", subtype: "investment" }).id;
    const stock = findOrCreateInstrument(db, ravi, {
      name: "Fictional Japan KK", kind: "equity", symbol: "FJKK", currency: "JPY", provider: "manual",
    }).id;
    execute(db, `INSERT INTO holdings (id, account_id, instrument_id, created_at) VALUES ('h-jp', ?, ?, '2026-01-01')`, broker, stock);
    execute(db, `INSERT INTO lots (id, holding_id, trade_date, units, price, fees, cost, fx_rate, created_at)
      VALUES ('l-jp', 'h-jp', '2026-02-02', ?, ?, 0, 5000000, 0.5, '2026-02-02')`, units(10), price(1000));
    recordPrice(db, { instrumentId: stock, price: price(1200), asOf: "2026-12-31", source: "manual" });
    recordTtRate(db, { currency: "JPY", asOf: "2026-12-31", rate: 0.5 });
    const fa = scheduleFa(db, 2026, "m", "2027-01-05");
    const a = fa.accounts.find((x) => x.accountId === acc)!;
    assert.equal(a.closing.native, 500_250);
    assert.equal(a.closing.inr, Math.round(500.25 * 280 * 100));
    const h = fa.holdings[0]!;
    // 10 shares at ¥1,200 = ¥12,000, in yen (no minor unit), and ₹6,000.
    assert.equal(h.closing.native, 12_000);
    assert.equal(h.closing.inr, 6_000 * 100);
    const page = renderScheduleFa({ fa, years: [2026], memberName: "Ravi" }).value;
    assert.match(page, /KWD 500\.250 on/);
    assert.doesNotMatch(page, /KWD 5,002/);
    assert.match(page, /JPY 12,000 on/);
  });
});
