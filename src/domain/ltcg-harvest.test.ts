/**
 * HARVEST-1 · The s112A exemption still unused this year, and what could be
 * sold, FIFO, to use it without crossing it.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import type { DB } from "../db/db.ts";
import { createAccount } from "./accounts.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordSale, recordPrice,
  listHoldings, classifyInstrument, setGrandfatheredPrice,
} from "./assets.ts";
import { units, price } from "../portfolio/holdings.ts";
import { ltcgHarvestHint } from "./ltcg-harvest.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";

const TODAY = "2026-11-14";
const ravi: Actor = { memberId: "m", source: "ui" };

function household(members: [string, string][] = [["m", "Ravi"]]) {
  const db = freshDb();
  for (const [id, name] of members) seedMember(db, id, name);
  const bank = createAccount(db, ravi, {
    name: "Savings", kind: "budget", subtype: "savings",
    openingDate: "2015-01-01", openingBalance: rupees(100_000_000),
  }).id;
  return { db, bank };
}

function demat(db: DB, name = "Demat", holder: string | null = "m"): string {
  return createAssetAccount(db, ravi, {
    name, subtype: "investment", holderMemberId: holder, visibility: "household",
  }).id;
}

function stock(
  db: DB, name: string,
  opts: { kind?: "equity" | "etf" | "mutual-fund"; listed?: boolean; cls?: "equity" | "hybrid" | "debt"; region?: "international" } = {},
): string {
  const id = findOrCreateInstrument(db, ravi, {
    name, kind: opts.kind ?? "equity", symbol: name.toUpperCase().replace(/\W/g, ""), provider: "manual",
    ...(opts.listed !== undefined ? { listed: opts.listed } : {}),
  }).id;
  if (opts.cls || opts.kind === "mutual-fund" || opts.region) {
    classifyInstrument(db, ravi, id, { assetClass: opts.cls ?? "equity", ...(opts.region ? { region: opts.region } : {}) });
  }
  return id;
}

function buy(db: DB, bank: string, account: string, instrumentId: string, date: string, qty: number, at: number) {
  recordPurchase(db, ravi, {
    accountId: account, instrumentId, tradeDate: date, price: price(at), units: units(qty), fromAccountId: bank,
  });
}

function priced(db: DB, instrumentId: string, at: number, asOf = "2026-11-13") {
  recordPrice(db, { instrumentId, price: price(at), asOf, source: "manual" });
}

/** A long-term gain of `gain` rupees realised this year in `account`. */
function realise(db: DB, bank: string, account: string, gain: number) {
  const id = stock(db, `Sold Co ${account}`);
  buy(db, bank, account, id, "2024-01-02", 1_000, 100);
  const holding = listHoldings(db, account).find((h) => h.instrument_id === id)!;
  recordSale(db, ravi, { holdingId: holding.id, date: "2026-06-01", units: units(1_000), price: price(100 + gain / 1_000), toAccountId: bank });
}

describe("HARVEST-1 · tax-free long-term gains", () => {
  test("nothing realised: the whole ₹1,25,000 is unused, and the days to 31 March are counted", () => {
    const { db } = household();
    const h = ltcgHarvestHint(db, "m", TODAY);
    assert.equal(h.fy, 2026);
    assert.equal(h.exemption, rupees(125_000));
    assert.equal(h.realised, 0);
    assert.equal(h.unused, rupees(125_000));
    assert.equal(h.fyEnd, "2027-03-31");
    assert.equal(h.daysLeft, 137);
    assert.equal(h.lines.length, 0);
  });

  test("exemption used up: nothing is suggested", () => {
    const { db, bank } = household();
    const d = demat(db);
    realise(db, bank, d, 150_000);
    const s = stock(db, "Held Co");
    buy(db, bank, d, s, "2024-01-01", 1_000, 100);
    priced(db, s, 300);

    const h = ltcgHarvestHint(db, "m", TODAY);
    assert.equal(h.realised, rupees(150_000));
    assert.equal(h.unused, 0);
    const line = h.lines.find((l) => l.instrument === "Held Co")!;
    assert.equal(line.longTermGain, rupees(200_000));
    assert.equal(line.suggestUnits, 0);
    assert.equal(h.suggestedGain, 0);
  });

  test("partly used: suggests whole shares up to, never over, what is left", () => {
    const { db, bank } = household();
    const d = demat(db);
    realise(db, bank, d, 25_000);
    const s = stock(db, "Held Co");
    buy(db, bank, d, s, "2024-01-01", 1_000, 100);
    priced(db, s, 400); // ₹300 a share

    const h = ltcgHarvestHint(db, "m", TODAY);
    assert.equal(h.unused, rupees(100_000));
    const line = h.lines.find((l) => l.instrument === "Held Co")!;
    // ₹1,00,000 ÷ ₹300 = 333.33 → 333 whole shares, ₹99,900.
    assert.equal(line.suggestUnits, units(333));
    assert.equal(line.suggestGain, rupees(99_900));
    assert.equal(line.suggestProceeds, rupees(133_200));
    assert.ok(h.suggestedGain <= h.unused);
  });

  test("fund units are suggested to three decimals", () => {
    const { db, bank } = household();
    const d = demat(db);
    const f = stock(db, "Equity Fund", { kind: "mutual-fund", cls: "equity" });
    buy(db, bank, d, f, "2024-01-01", 10_000, 10);
    priced(db, f, 40); // ₹30 a unit, ₹3,00,000 long-term
    const line = ltcgHarvestHint(db, "m", TODAY).lines[0]!;
    // ₹1,25,000 ÷ ₹30 = 4,166.666… units
    assert.equal(line.suggestUnits, units(4_166.666));
    assert.ok(line.suggestGain <= rupees(125_000));
    assert.ok(line.suggestGain > rupees(124_999));
  });

  test("no long-term lots: nothing suggested, and the date the oldest turns long-term", () => {
    const { db, bank } = household();
    const d = demat(db);
    const s = stock(db, "New Co");
    buy(db, bank, d, s, "2026-01-31", 100, 100);
    priced(db, s, 200);
    const line = ltcgHarvestHint(db, "m", TODAY).lines[0]!;
    assert.equal(line.longTermUnits, 0);
    assert.equal(line.shortTermUnits, units(100));
    assert.equal(line.suggestUnits, 0);
    // More than twelve months: 2027-01-31 is exactly twelve, so the day after.
    assert.equal(line.nextLongTermOn, "2027-02-01");
  });

  test("mixed lots under FIFO: the suggestion never reaches the short-term lot", () => {
    const { db, bank } = household();
    const d = demat(db);
    const s = stock(db, "Mixed Co");
    buy(db, bank, d, s, "2025-01-10", 100, 100); // long-term: ₹10,000 gain at ₹200
    buy(db, bank, d, s, "2026-05-01", 1_000, 100); // short-term
    priced(db, s, 200);
    const line = ltcgHarvestHint(db, "m", TODAY).lines[0]!;
    assert.equal(line.longTermUnits, units(100));
    assert.equal(line.shortTermUnits, units(1_000));
    assert.equal(line.longTermGain, rupees(10_000));
    // Plenty of exemption left, but selling a 101st share would be short-term.
    assert.equal(line.suggestUnits, units(100));
    assert.equal(line.suggestGain, rupees(10_000));
  });

  test("a long-term lot at a loss is consumed first, and nets in the same head", () => {
    const { db, bank } = household();
    const d = demat(db);
    const s = stock(db, "Dip Co");
    buy(db, bank, d, s, "2024-01-10", 100, 500); // at ₹300: −₹20,000
    buy(db, bank, d, s, "2024-06-10", 1_000, 100); // at ₹300: +₹2,00,000
    priced(db, s, 300);
    const line = ltcgHarvestHint(db, "m", TODAY).lines[0]!;
    assert.equal(line.longTermGain, rupees(180_000));
    // −₹20,000 + n × ₹200 ≤ ₹1,25,000 → n = 725; 825 units in all.
    assert.equal(line.suggestUnits, units(825));
    assert.equal(line.suggestGain, rupees(125_000));
  });

  test("a grandfathered lot is costed at its 31 January 2018 value, or excluded without one", () => {
    const { db, bank } = household();
    const d = demat(db);
    const s = stock(db, "Old Co");
    buy(db, bank, d, s, "2016-01-04", 1_000, 100);
    priced(db, s, 300);
    let h = ltcgHarvestHint(db, "m", TODAY);
    assert.equal(h.lines.length, 0);
    assert.match(h.excluded[0]!.reason, /31-01-2018/);

    // WEALTH-40 · A stored price for that day (usually the close) is not the figure.
    priced(db, s, 250, "2018-01-31");
    assert.equal(ltcgHarvestHint(db, "m", TODAY).lines.length, 0);
    setGrandfatheredPrice(db, { memberId: "m", source: "ui" }, s, { price: price(250), date: "2018-01-31" });
    h = ltcgHarvestHint(db, "m", TODAY);
    const line = h.lines[0]!;
    // max(₹100, min(₹250, ₹300)) = ₹250: ₹50 a share, not ₹200.
    assert.equal(line.longTermGain, rupees(50_000));
    assert.equal(line.suggestUnits, units(1_000));
  });

  test("member scoping: another member's demat and sales are not this member's", () => {
    const { db, bank } = household([["m", "Ravi"], ["p", "Priya"]]);
    const mine = demat(db, "Ravi demat", "m");
    const hers = demat(db, "Priya demat", "p");
    realise(db, bank, hers, 125_000);
    const s = stock(db, "Shared Co");
    buy(db, bank, hers, s, "2024-01-01", 100, 100);
    buy(db, bank, mine, s, "2024-01-01", 10, 100);
    priced(db, s, 200);

    const r = ltcgHarvestHint(db, "m", TODAY);
    assert.equal(r.unused, rupees(125_000), "Priya's sale used Ravi's exemption");
    assert.deepEqual(r.lines.map((l) => [l.accountName, l.longTermUnits]), [["Ravi demat", units(10)]]);

    const p = ltcgHarvestHint(db, "p", TODAY);
    assert.equal(p.unused, 0);
    assert.deepEqual(p.lines.map((l) => l.accountName), ["Priya demat"]);
  });

  test("an account with no holder in a two-member household is excluded, not shared", () => {
    const { db, bank } = household([["m", "Ravi"], ["p", "Priya"]]);
    const joint = demat(db, "Joint", null);
    const s = stock(db, "Joint Co");
    buy(db, bank, joint, s, "2024-01-01", 10, 100);
    priced(db, s, 200);
    const h = ltcgHarvestHint(db, "m", TODAY);
    assert.equal(h.lines.length, 0);
    assert.match(h.excluded[0]!.reason, /names no holder/);
  });

  test("a stale price is used, and its date and staleness carried", () => {
    const { db, bank } = household();
    const d = demat(db);
    const s = stock(db, "Quiet Co");
    buy(db, bank, d, s, "2024-01-01", 10, 100);
    priced(db, s, 150, "2026-10-01");
    const line = ltcgHarvestHint(db, "m", TODAY).lines[0]!;
    assert.equal(line.priceAsOf, "2026-10-01");
    assert.equal(line.priceStale, true);
    assert.equal(line.longTermGain, rupees(500));
  });

  test("unlisted, hybrid, international and unpriced holdings are excluded with a reason", () => {
    const { db, bank } = household();
    const d = demat(db);
    const unlisted = stock(db, "Private Co", { listed: false });
    const hybrid = stock(db, "Balanced Fund", { kind: "mutual-fund", cls: "hybrid" });
    const intl = stock(db, "World Fund", { kind: "mutual-fund", cls: "equity", region: "international" });
    const unpriced = stock(db, "Unpriced Co");
    const debt = stock(db, "Debt Fund", { kind: "mutual-fund", cls: "debt" });
    for (const id of [unlisted, hybrid, intl, unpriced, debt]) buy(db, bank, d, id, "2024-01-01", 10, 100);
    for (const id of [unlisted, hybrid, intl, debt]) priced(db, id, 200);

    const h = ltcgHarvestHint(db, "m", TODAY);
    assert.equal(h.lines.length, 0);
    const why = Object.fromEntries(h.excluded.map((e) => [e.instrument, e.reason]));
    assert.match(why["Private Co"]!, /unlisted/);
    assert.match(why["Balanced Fund"]!, /hybrid/);
    assert.match(why["World Fund"]!, /international/);
    assert.match(why["Unpriced Co"]!, /no price/);
    assert.equal(why["Debt Fund"], undefined, "a debt fund is not s112A and not listed at all");
  });

  test("the exemption is shared across holdings, never exceeded in total", () => {
    const { db, bank } = household();
    const d = demat(db);
    const a = stock(db, "Alpha Co");
    const b = stock(db, "Beta Co");
    buy(db, bank, d, a, "2024-01-01", 1_000, 100);
    buy(db, bank, d, b, "2024-01-01", 1_000, 100);
    priced(db, a, 200); // ₹1,00,000
    priced(db, b, 150); // ₹50,000
    const h = ltcgHarvestHint(db, "m", TODAY);
    const by = Object.fromEntries(h.lines.map((l) => [l.instrument, l]));
    assert.equal(by["Alpha Co"]!.suggestUnits, units(1_000));
    assert.equal(by["Beta Co"]!.suggestUnits, units(500));
    assert.equal(h.suggestedGain, rupees(125_000));
  });

  test("a year whose gains rules are not in the app is refused", () => {
    const { db } = household();
    assert.throws(() => ltcgHarvestHint(db, "m", "2031-06-01"), /not in this app/);
  });
});

describe("LOSSES-1 · the hint with losses set off", () => {
  /** A short-held sale this year at `perShare` on 1,000 shares bought at ₹100 on 2026-05-01. */
  function shortSale(db: DB, bank: string, account: string, name: string, perShare: number) {
    const id = stock(db, name);
    buy(db, bank, account, id, "2026-05-01", 1_000, 100);
    const holding = listHoldings(db, account).find((h) => h.instrument_id === id)!;
    recordSale(db, ravi, { holdingId: holding.id, date: "2026-07-01", units: units(1_000), price: price(perShare), toAccountId: bank });
  }

  test("a short-term loss with no other gain is left over, and widens what can be realised tax-free", () => {
    const { db, bank } = household();
    const d = demat(db);
    realise(db, bank, d, 150_000);
    shortSale(db, bank, d, "Loss Co", 50); // ₹50,000 short-term loss
    const h = ltcgHarvestHint(db, "m", TODAY);
    // Set against the 112A gain (nothing else to take it): ₹1,00,000 left, ₹25,000 of the exemption unused.
    assert.equal(h.realised, rupees(150_000));
    assert.equal(h.realisedAfterSetOff, rupees(100_000));
    assert.equal(h.unused, rupees(25_000));
    assert.equal(h.unabsorbed, 0);
    assert.equal(h.room, rupees(25_000));
  });

  test("a loss brought forward with nothing to absorb it adds to the room", () => {
    const { db } = household();
    const h = ltcgHarvestHint(db, "m", TODAY, [{ originFy: 2023, stcl: rupees(40_000), ltcl: rupees(10_000) }]);
    assert.equal(h.unused, rupees(125_000));
    assert.equal(h.unabsorbed, rupees(50_000));
    assert.equal(h.room, rupees(175_000));
  });

  test("with a taxable short-term gain, a holding at a loss is listed with the sale that realises it", () => {
    const { db, bank } = household();
    const d = demat(db);
    shortSale(db, bank, d, "Gain Co", 300); // ₹2,00,000 short-term gain, taxable
    const s = stock(db, "Down Co");
    buy(db, bank, d, s, "2024-01-01", 100, 100); // long-term, +₹2,000 at ₹120
    buy(db, bank, d, s, "2026-06-01", 1_000, 200); // short-term, −₹80,000 at ₹120
    priced(db, s, 120);
    const h = ltcgHarvestHint(db, "m", TODAY);
    assert.equal(h.taxableShort, rupees(200_000));
    const line = h.lossLines.find((l) => l.instrument === "Down Co")!;
    assert.equal(line.units, units(1_100));
    assert.equal(line.shortTermLoss, rupees(80_000));
    assert.equal(line.longTermLoss, 0);
  });

  test("nothing taxable left: no loss lines", () => {
    const { db, bank } = household();
    const d = demat(db);
    const s = stock(db, "Down Co");
    buy(db, bank, d, s, "2026-06-01", 1_000, 200);
    priced(db, s, 120);
    assert.deepEqual(ltcgHarvestHint(db, "m", TODAY).lossLines, []);
  });
});

/*
 * DEC-W23-4 (01-01-2027) · A REIT or InvIT unit listed in India is s112A
 * whatever its asset class: it was "Left out: no asset class is set", and
 * dropped without a word once classed Real estate.
 */
describe("DEC-W23-4 · listed REIT and InvIT units use the same exemption", () => {
  function trust(db: DB, name: string, opts: { cls?: "real-estate" | "other"; listed?: boolean; currency?: string } = {}): string {
    const id = findOrCreateInstrument(db, ravi, {
      name, kind: "business-trust", symbol: name.toUpperCase().replace(/\W/g, ""), provider: "manual",
      ...(opts.listed !== undefined ? { listed: opts.listed } : {}),
      ...(opts.currency ? { currency: opts.currency } : {}),
    }).id;
    if (opts.cls) classifyInstrument(db, ravi, id, { assetClass: opts.cls });
    return id;
  }

  for (const cls of [undefined, "real-estate"] as const) {
    test(`${cls ?? "no asset class"}: its long-term units are listed and suggested in whole units`, () => {
      const { db, bank } = household();
      const d = demat(db);
      const r = trust(db, "Fictional Office REIT", cls ? { cls } : {});
      buy(db, bank, d, r, "2024-01-02", 1_000, 300);
      priced(db, r, 500); // ₹200 a unit: ₹2,00,000 in all, over the ₹1,25,000

      const h = ltcgHarvestHint(db, "m", TODAY);
      assert.deepEqual(h.excluded, []);
      const line = h.lines.find((l) => l.instrument === "Fictional Office REIT")!;
      assert.equal(line.kind, "business-trust");
      assert.equal(line.longTermGain, rupees(2_00_000));
      // ₹1,25,000 ÷ ₹200 = 625 units exactly.
      assert.equal(line.suggestUnits, units(625));
      assert.equal(line.suggestGain, rupees(1_25_000));
      assert.equal(line.suggestProceeds, rupees(3_12_500));
    });
  }

  test("it shares the one exemption with shares, and a unit held under 12 months is not suggested", () => {
    const { db, bank } = household();
    const d = demat(db);
    realise(db, bank, d, 1_00_000);
    const r = trust(db, "Fictional Roads InvIT", { cls: "other" });
    buy(db, bank, d, r, "2024-01-02", 100, 100);
    buy(db, bank, d, r, "2026-06-01", 100, 100);
    priced(db, r, 600); // ₹500 a unit
    const h = ltcgHarvestHint(db, "m", TODAY);
    assert.equal(h.unused, rupees(25_000));
    const line = h.lines.find((l) => l.instrument === "Fictional Roads InvIT")!;
    assert.equal(line.longTermUnits, units(100));
    assert.equal(line.shortTermUnits, units(100));
    // ₹25,000 ÷ ₹500 = 50 units.
    assert.equal(line.suggestUnits, units(50));
    assert.equal(line.suggestGain, rupees(25_000));
  });

  test("a unit recorded as not listed, or marked international, is left out with its reason", () => {
    const { db, bank } = household();
    const d = demat(db);
    const off = trust(db, "Private Trust");
    // No screen sets this for a unit yet; the gains engine reads it all the same.
    db.prepare(`UPDATE instruments SET listed = 0 WHERE id = ?`).run(off);
    const abroad = trust(db, "World REIT");
    classifyInstrument(db, ravi, abroad, { assetClass: "real-estate", region: "international" });
    buy(db, bank, d, abroad, "2024-01-02", 10, 100);
    priced(db, abroad, 200);
    buy(db, bank, d, off, "2024-01-02", 10, 100);
    priced(db, off, 200);
    const h = ltcgHarvestHint(db, "m", TODAY);
    assert.equal(h.lines.length, 0);
    assert.match(h.excluded.find((e) => e.instrument === "Private Trust")!.reason, /not listed/);
    assert.match(h.excluded.find((e) => e.instrument === "World REIT")!.reason, /international/);
  });
});
