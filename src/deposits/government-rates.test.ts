/**
 * RATES-1 · The government rate table, and a PPF or EPF that follows it.
 *
 * The table must be continuous, so a month never falls into a gap; each
 * quarter's rate applies only to its own months; months beyond the table use
 * the last known rate and say so; and a deposit on its own rate is priced
 * exactly as before.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { addDays } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { EPF_YEARS, SMALL_SAVINGS_QUARTERS, SCHEMES, quarter } from "./government-rates.ts";
import {
  governmentRateFor, quarterOn, ratesKnownNote, schemeRateOn, staleTableNote, tableCoverage, type RateTable,
} from "./rate-lookup.ts";
import { assumedRateMonths, checkTerms, depositValueOn, type DepositTerms } from "./accrual.ts";

describe("RATES-1 · the table", () => {
  test("quarters and EPF years run on without a gap or overlap", () => {
    for (const list of [SMALL_SAVINGS_QUARTERS, EPF_YEARS] as const) {
      for (let i = 1; i < list.length; i++) {
        assert.equal(list[i]!.from, addDays(list[i - 1]!.to, 1), `${list[i]!.from} follows ${list[i - 1]!.to}`);
      }
      for (const e of list) assert.ok(e.from < e.to && e.source.length > 10);
    }
  });

  test("every quarter gives every scheme a rate, in basis points", () => {
    for (const q of SMALL_SAVINGS_QUARTERS) {
      for (const s of SCHEMES) {
        const bp = q.rates[s];
        assert.ok(Number.isInteger(bp) && bp > 0 && bp < 2000, `${q.quarter} ${s}: ${bp}`);
      }
    }
  });

  test("Oct-Dec 2026 is the published set: PPF 7.1, SSY 8.2, SCSS 8.2, NSC 7.7, KVP 7.5, MIS 7.4, RD 6.7", () => {
    const q = quarterOn("2026-11-15")!;
    assert.equal(q.quarter, "2026-27 Q3");
    assert.deepEqual(
      [q.rates.ppf, q.rates.ssy, q.rates.scss, q.rates.nsc, q.rates.kvp, q.rates.mis, q.rates.rd, q.rates.savings],
      [710, 820, 820, 770, 750, 740, 670, 400],
    );
    assert.deepEqual([q.rates.td1, q.rates.td2, q.rates.td3, q.rates.td5], [690, 700, 710, 750]);
  });

  test("Sukanya Samriddhi and the 3-year TD went up in Jan 2024; the quarter before keeps its own rate", () => {
    assert.equal(schemeRateOn("ssy", "2023-12-31"), 800);
    assert.equal(schemeRateOn("ssy", "2024-01-01"), 820);
    assert.equal(schemeRateOn("td3", "2023-11-01"), 700);
    assert.equal(schemeRateOn("td3", "2024-02-01"), 710);
  });

  test("table covers at least 2024-25 to Oct-Dec 2026 for PPF, and 2024-25 to 2025-26 for EPF", () => {
    assert.ok(tableCoverage("ppf").from <= "2024-04-01" && tableCoverage("ppf").to >= "2026-12-31");
    assert.ok(tableCoverage("epf").from <= "2024-04-01" && tableCoverage("epf").to >= "2026-03-31");
    assert.equal(governmentRateFor("epf", "2025-06").rateBp, 825);
  });
});

describe("RATES-1 · beyond the table", () => {
  test("a month after the table uses the last known rate and is assumed", () => {
    const after = governmentRateFor("ppf", "2027-02");
    assert.deepEqual(after, { rateBp: 710, assumed: true });
    assert.deepEqual(governmentRateFor("ppf", "2026-12"), { rateBp: 710, assumed: false });
    // EPF's 2026-27 rate is declared only after the year ends.
    assert.equal(governmentRateFor("epf", "2026-05").assumed, true);
  });

  test("the stale-table note appears only once the last quarter has passed", () => {
    const last = SMALL_SAVINGS_QUARTERS.at(-1)!.to;
    assert.equal(staleTableNote(last), null);
    const note = staleTableNote(addDays(last, 1))!;
    assert.match(note, /runs to 31-12-2026/);
    assert.match(note, /PPF at 7\.10%/);
  });
});

const PPF: DepositTerms = {
  kind: "ppf", principal: rupees(1_50_000), instalment: null, rateBp: 710, compounding: "yearly",
  startDate: "2024-04-01", maturityDate: null, payout: "cumulative",
};

/** A made-up table where PPF drops from 7.1% to 6.0% for Jan-Mar 2025. */
const DROP: RateTable = {
  epfYears: EPF_YEARS,
  quarters: SMALL_SAVINGS_QUARTERS.map((q) =>
    q.quarter === "2024-25 Q4" ? { ...q, rates: { ...q.rates, ppf: 600 } } : q),
};

describe("RATES-1 · a PPF following the government", () => {
  test("each quarter earns its own rate: three months at 6% take ₹412.50 off the year's ₹10,650", () => {
    const gov = { ...PPF, rateSource: "government" as const };
    // 1,50,000 × (9 × 7.1% + 3 × 6.0%) / 12 = 7,987.50 + 2,250 = 10,237.50
    assert.equal(depositValueOn(gov, "2025-03-31", [], DROP), 1_60_237_50);
    // On its own rate the same table changes nothing: one rate, its whole life.
    assert.equal(depositValueOn(PPF, "2025-03-31", [], DROP), 1_60_650_00);
  });

  test("with the real table a 2024-25 PPF is the 7.1% figure, and nothing is assumed", () => {
    const gov = { ...PPF, rateSource: "government" as const };
    assert.equal(depositValueOn(gov, "2025-03-31"), 1_60_650_00);
    assert.deepEqual(assumedRateMonths(gov, "2025-03-31"), []);
  });

  test("months past the table and before it are reported as assumed runs", () => {
    const gov = { ...PPF, rateSource: "government" as const, startDate: "2023-07-01" };
    assert.deepEqual(assumedRateMonths(gov, "2027-02-10"), [
      { from: "2023-07", to: "2023-09" },
      { from: "2027-01", to: "2027-02" },
    ]);
    assert.deepEqual(assumedRateMonths(PPF, "2027-02-10"), [], "own rate: nothing assumed");
  });

  test("an EPF follows the financial year's rate", () => {
    const epf: DepositTerms = {
      ...PPF, kind: "epf", principal: rupees(1_00_000), startDate: "2025-04-01", rateBp: 800,
      rateSource: "government",
    };
    // WEALTH-2 · A balance brought forward on the 1st is the balance April
    // opened with, so twelve months: 1,00,000 × 8.25%.
    assert.equal(depositValueOn(epf, "2026-03-31"), 1_08_250_00);
    assert.equal(depositValueOn({ ...epf, rateSource: "own" }, "2026-03-31"), 1_08_000_00);
  });

  test("only a PPF or EPF may follow the government; the default is its own rate", () => {
    const base = { principal: rupees(1_00_000), rateBp: 700, startDate: "2025-01-01" };
    assert.equal(checkTerms({ kind: "fd", ...base }).rateSource, "own");
    assert.equal(checkTerms({ kind: "ppf", ...base, rateSource: "government" }).rateSource, "government");
    assert.throws(() => checkTerms({ kind: "fd", ...base, rateSource: "government" }), Refusal);
    assert.throws(() => checkTerms({ kind: "rd", ...base, principal: 0, instalment: rupees(1000), rateSource: "government" }),
      /keeps the rate it was opened at/);
  });
});

describe("CASJAN-5 · adding a quarter is one line", () => {
  test("a quarter's days come from its name", () => {
    const r = SMALL_SAVINGS_QUARTERS.at(-1)!.rates;
    assert.deepEqual([quarter("2026-27 Q4", r, "x").from, quarter("2026-27 Q4", r, "x").to], ["2027-01-01", "2027-03-31"]);
    assert.deepEqual([quarter("2027-28 Q1", r, "x").from, quarter("2027-28 Q1", r, "x").to], ["2027-04-01", "2027-06-30"]);
    assert.deepEqual([quarter("2027-28 Q2", r, "x").from, quarter("2027-28 Q2", r, "x").to], ["2027-07-01", "2027-09-30"]);
    assert.deepEqual([quarter("2027-28 Q3", r, "x").from, quarter("2027-28 Q3", r, "x").to], ["2027-10-01", "2027-12-31"]);
    assert.throws(() => quarter("2027 Q5", r, "x"));
  });

  test("the page says how far the known rates reach, from the table's last quarter", () => {
    const last = SMALL_SAVINGS_QUARTERS.at(-1)!;
    const note = ratesKnownNote();
    assert.ok(note.startsWith("Small-savings rates are known up to "), note);
    assert.ok(note.includes(`(${last.quarter})`), note);
    assert.ok(note.includes(`the EPF rate up to ${EPF_YEARS.at(-1)!.fy}`), note);
    if (last.quarter === "2026-27 Q3") assert.ok(note.includes("October to December 2026"), note);
  });
});
