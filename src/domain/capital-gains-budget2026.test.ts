/**
 * BUDGET26-1 and BUDGET26-2 · Two Budget 2026 changes to capital gains.
 *
 * Sovereign Gold Bonds: from 1 April 2026 a redemption is exempt only for a
 * bond bought at issue and held to maturity, eight years on. Bought on the
 * exchange, or redeemed early, it is a listed security: s112 at 12.5% after
 * 12 months, slab before.
 *
 * Buybacks: before 1 October 2024 exempt in the shareholder's hands; to 31
 * March 2026 a deemed dividend with the cost a capital loss; from 1 April 2026
 * a capital gain like a sale.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryOne } from "../db/db.ts";
import { nowIST, type IsoDate } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { undoEvent, type Actor } from "../core/events.ts";
import { Refusal } from "../core/refusal.ts";
import { createAccount } from "./accounts.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordSale, listHoldings,
  setHoldingSgbOrigin, classifyInstrument,
} from "./assets.ts";
import { units, price } from "../portfolio/holdings.ts";
import {
  gainsBucketsForYear, taxOnGains, buybackTreatment, sgbMatured,
} from "./capital-gains-tax.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`, "m", "f@e.com", "Ravi", nowIST());
  const bank = createAccount(db, actor, {
    name: "Savings", kind: "budget", subtype: "savings",
    openingDate: "2015-01-01", openingBalance: rupees(1_000_000),
  }).id;
  const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
  return { db, bank, demat };
}

/** 10 bonds in at ₹3,000, out at ₹9,000: a ₹60,000 gain. */
function redeemSgb(origin: "issue" | "exchange" | null, bought: IsoDate, sold: IsoDate) {
  const { db, bank, demat } = setup();
  const sgb = findOrCreateInstrument(db, actor, {
    name: "SGB 2018-19 Series I", kind: "bond", symbol: "SGBMAY26", provider: "manual",
  }).id;
  classifyInstrument(db, actor, sgb, { assetClass: "gold" });
  recordPurchase(db, actor, {
    accountId: demat, instrumentId: sgb, tradeDate: bought,
    price: price(3_000), units: units(10), fromAccountId: bank,
  });
  const holding = listHoldings(db, demat)[0]!.id;
  if (origin) setHoldingSgbOrigin(db, actor, holding, origin);
  recordSale(db, actor, { holdingId: holding, date: sold, units: units(10), price: price(9_000), toAccountId: bank });
  const fy = Number(sold.slice(0, 4)) - (sold.slice(5) < "04-01" ? 1 : 0);
  return { db, holding, b: gainsBucketsForYear(db, fy, "m"), fy };
}

describe("BUDGET26-1 · a Sovereign Gold Bond", () => {
  test("bought at issue and redeemed at maturity is exempt, and taxed nothing", () => {
    const { b, fy } = redeemSgb("issue", "2018-05-04", "2026-05-04");
    assert.equal(b.exempt, rupees(60_000));
    assert.equal(b.otherLong, 0);
    assert.equal(b.slabRated, 0);
    assert.match(b.exemptReasons![0]!.reason, /bought at issue and redeemed at maturity/);
    assert.equal(taxOnGains(fy, b).specialRateTax, 0);
  });

  test("bought on the exchange and redeemed at maturity from 1 April 2026 is taxed at 12.5% (s112)", () => {
    const { b, fy } = redeemSgb("exchange", "2018-05-04", "2026-05-04");
    assert.equal(b.exempt, 0);
    assert.equal(b.otherLong, rupees(60_000));
    assert.equal(taxOnGains(fy, b).otherLongTax, rupees(7_500));
  });

  test("bought at issue and redeemed early is taxed, however long the lock-in", () => {
    const { b } = redeemSgb("issue", "2020-05-04", "2026-05-04");
    assert.equal(b.exempt, 0);
    assert.equal(b.otherLong, rupees(60_000));
  });

  test("a day short of eight years is not maturity", () => {
    const { b } = redeemSgb("issue", "2018-05-04", "2026-05-03");
    assert.equal(b.exempt, 0);
    assert.equal(b.otherLong, rupees(60_000));
    assert.equal(sgbMatured("2018-05-04", "2026-05-04"), true);
    assert.equal(sgbMatured("2018-05-04", "2026-05-03"), false);
  });

  test("bought on the exchange and redeemed at maturity before 1 April 2026 kept the older exemption", () => {
    const { b } = redeemSgb("exchange", "2017-05-04", "2025-05-04");
    assert.equal(b.exempt, rupees(60_000));
    assert.match(b.exemptReasons![0]!.reason, /before 1 April 2026/);
  });

  test("bought on the exchange and sold within 12 months is slab-rated", () => {
    const { b } = redeemSgb("exchange", "2025-09-01", "2026-06-01");
    assert.equal(b.slabRated, rupees(60_000));
    assert.equal(b.exempt, 0);
  });

  test("a gold bond not marked as an SGB is never exempt", () => {
    const { b } = redeemSgb(null, "2018-05-04", "2026-05-04");
    assert.equal(b.exempt, 0);
  });

  test("only a bond or a gold holding can be marked, and the mark undoes", () => {
    const { db, demat, bank } = setup();
    const share = findOrCreateInstrument(db, actor, { name: "Fictional Ltd", kind: "equity", symbol: "FICT", provider: "manual" }).id;
    recordPurchase(db, actor, { accountId: demat, instrumentId: share, tradeDate: "2025-05-01", price: price(100), units: units(10), fromAccountId: bank });
    const holding = listHoldings(db, demat)[0]!.id;
    assert.throws(() => setHoldingSgbOrigin(db, actor, holding, "issue"), Refusal);

    const { db: db2, holding: sgb } = redeemSgb("issue", "2018-05-04", "2026-05-04");
    const ev = queryOne<{ id: string }>(db2, `SELECT id FROM events WHERE action = 'sgb-origin' ORDER BY rowid DESC LIMIT 1`)!;
    assert.ok(undoEvent(db2, ev.id, actor, { force: true }).ok);
    assert.equal(queryOne<{ o: string | null }>(db2, `SELECT sgb_origin AS o FROM holdings WHERE id = ?`, sgb)!.o, null);
  });
});

/** 100 shares in at ₹500 on `bought`, bought back at ₹800 on `sold`: ₹80,000 received, ₹50,000 cost. */
function buyback(bought: IsoDate, sold: IsoDate, fy: number, marked = true) {
  const { db, bank, demat } = setup();
  const share = findOrCreateInstrument(db, actor, { name: "Fictional Infotech", kind: "equity", symbol: "FINF", provider: "manual" }).id;
  classifyInstrument(db, actor, share, { assetClass: "equity" });
  recordPurchase(db, actor, { accountId: demat, instrumentId: share, tradeDate: bought, price: price(500), units: units(100), fromAccountId: bank });
  recordSale(db, actor, {
    holdingId: listHoldings(db, demat)[0]!.id, date: sold, units: units(100), price: price(800),
    toAccountId: bank, buyback: marked,
  });
  return { db, b: gainsBucketsForYear(db, fy, "m") };
}

describe("BUDGET26-2 · a buyback", () => {
  test("is dated into one of three regimes", () => {
    assert.equal(buybackTreatment("2024-09-30"), "exempt");
    assert.equal(buybackTreatment("2024-10-01"), "dividend-and-loss");
    assert.equal(buybackTreatment("2026-03-31"), "dividend-and-loss");
    assert.equal(buybackTreatment("2026-04-01"), "capital-gain");
  });

  test("from 1 April 2026 is a capital gain like a sale: received less cost, by holding period", () => {
    const { b } = buyback("2025-01-10", "2026-06-15", 2026);
    assert.equal(b.equityLong, rupees(30_000));
    assert.equal(b.buybackDividend, 0);
    assert.equal(b.buybacks![0]!.treatment, "capital-gain");
    const short = buyback("2026-01-10", "2026-06-15", 2026).b;
    assert.equal(short.equityShort, rupees(30_000));
  });

  test("from 1 October 2024 to 31 March 2026 the whole amount is a dividend and the cost a loss", () => {
    const { b } = buyback("2024-01-10", "2025-06-15", 2025);
    assert.equal(b.buybackDividend, rupees(80_000));
    assert.equal(b.equityLong, -rupees(50_000));
    const tax = taxOnGains(2025, b);
    assert.equal(tax.addToSlabIncome, rupees(80_000));
    assert.equal(tax.equityLongTax, 0);
  });

  test("with no lots recorded, the proceeds are the dividend once, and the cost an unclassified loss", () => {
    const { db } = buyback("2024-01-10", "2025-06-15", 2025);
    // A sale whose lots were never recorded keeps no parcels.
    execute(db, `UPDATE holding_events SET detail_json = '{"buyback":true}' WHERE kind = 'sale'`);
    const b = gainsBucketsForYear(db, 2025, "m");
    assert.equal(b.buybackDividend, rupees(80_000));
    // Was +₹30,000 "unclassified": the proceeds counted a second time.
    assert.equal(b.unclassified, -rupees(50_000));
    assert.match(b.unclassifiedReasons[0]!.reason, /cost is a capital loss/);
  });

  test("before 1 October 2024 it was exempt in the shareholder's hands", () => {
    const { b } = buyback("2023-01-10", "2024-08-15", 2024);
    assert.equal(b.exempt, rupees(30_000));
    assert.equal(b.equityLong, 0);
  });

  test("an unmarked sale on the same date is an ordinary sale", () => {
    const { b } = buyback("2024-01-10", "2025-06-15", 2025, false);
    assert.equal(b.equityLong, rupees(30_000));
    assert.equal(b.buybackDividend, 0);
    assert.equal(b.buybacks!.length, 0);
  });

  test("only a share can be marked a buyback", () => {
    const { db, bank, demat } = setup();
    const fund = findOrCreateInstrument(db, actor, { name: "Fictional Fund", kind: "mutual-fund", symbol: "FF", provider: "manual" }).id;
    recordPurchase(db, actor, { accountId: demat, instrumentId: fund, tradeDate: "2025-05-01", price: price(10), units: units(10), fromAccountId: bank });
    assert.throws(() => recordSale(db, actor, {
      holdingId: listHoldings(db, demat)[0]!.id, date: "2026-06-01", units: units(10), price: price(12), buyback: true,
    }), Refusal);
  });
});
