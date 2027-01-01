/**
 * ENGINE-91 (top-down 31-12-2026) · What a purchase cost, what a sale brought
 * in and a dividend do not post to an account kept in another currency.
 *
 * Each is a figure in the household's currency, and a transaction on a foreign
 * account takes its amount in that account's. Nothing converted: 100 units at
 * ₹100 paid from a dollar account left it as $10,000 (₹8,50,000 in the budget
 * at 85), 50 units sold at ₹120 arrived as $6,000 (₹5,10,000) and a ₹500
 * dividend as $500 (₹42,500). Refused now, as a loan's money is (ENGINE-80),
 * with the way round named; a rupee account is untouched.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryOne } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { rupees, type Paise } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { createAccount } from "./accounts.ts";
import {
  recordFxRate, createAssetAccount, findOrCreateInstrument, recordPurchase, recordSale, recordDividend,
  listHoldings, holdingOf,
} from "./assets.ts";
import { accountBalances } from "../engine/repository.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

function household() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m-ravi", "ravi@example.com", "Ravi", nowIST());
  recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2026-01-01", source: "t" });
  const usd = createAccount(db, actor, {
    name: "ZZ dollar account", kind: "budget", subtype: "savings", currency: "USD",
    openingBalance: 20_000_00, openingDate: "2026-01-01",
  });
  const inr = createAccount(db, actor, {
    name: "ZZ rupee account", kind: "budget", subtype: "savings",
    openingBalance: rupees(5_00_000), openingDate: "2026-01-01",
  });
  const demat = createAssetAccount(db, actor, { name: "ZZ Demat", subtype: "investment" });
  const fund = findOrCreateInstrument(db, actor, { name: "ZZ Fund", kind: "mutual-fund" });
  const rows = () => queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM transactions`)!.n;
  const balance = (id: string) => accountBalances(db).get(id)?.working ?? 0;
  const buy = (fromAccountId: string | null) => recordPurchase(db, actor, {
    accountId: demat.id, instrumentId: fund.id, tradeDate: "2026-02-01",
    units: 100_000 as never, price: 100_000_000 as never, fromAccountId,
  });
  const holding = () => listHoldings(db, demat.id)[0]!.id;
  return { db, usd: usd.id, inr: inr.id, rows, balance, buy, holding };
}

const wrongCurrency = (what: RegExp) => (e: unknown) =>
  e instanceof Refusal && /ZZ dollar account keeps USD/.test(e.message) && what.test(e.message) && /is in INR/.test(e.message);

describe("ENGINE-91 · portfolio money and an account in another currency", () => {
  test("a purchase paid from a dollar account is refused, and no lot is kept", () => {
    const h = household();
    const before = h.rows();
    assert.throws(() => h.buy(h.usd), wrongCurrency(/what the units cost/));
    assert.equal(h.rows(), before);
    assert.equal(h.balance(h.usd), 17_00_000_00, "$20,000 at 85, untouched");
    assert.equal(queryOne<{ n: number }>(h.db, `SELECT COUNT(*) AS n FROM lots`)!.n, 0);
  });

  test("sale proceeds into a dollar account are refused, and the units stay", () => {
    const h = household();
    h.buy(null);
    const before = h.rows();
    assert.throws(() => recordSale(h.db, actor, {
      holdingId: h.holding(), units: 50_000 as never, price: 120_000_000 as never, date: "2026-03-01", toAccountId: h.usd,
    }), wrongCurrency(/what the sale brought in/));
    assert.equal(h.rows(), before);
    assert.equal(holdingOf(h.db, h.holding()).lots.reduce((n, l) => n + l.units, 0), 100_000);
  });

  test("a dividend into a dollar account is refused", () => {
    const h = household();
    h.buy(null);
    const before = h.rows();
    assert.throws(() => recordDividend(h.db, actor, {
      holdingId: h.holding(), date: "2026-03-05", amount: rupees(500) as Paise, toAccountId: h.usd,
    }), wrongCurrency(/the dividend/));
    assert.equal(h.rows(), before);
    assert.equal(h.balance(h.usd), 17_00_000_00);
  });

  test("a rupee account pays and receives as before", () => {
    const h = household();
    h.buy(h.inr);
    assert.equal(h.balance(h.inr), rupees(4_90_000));
    recordSale(h.db, actor, {
      holdingId: h.holding(), units: 50_000 as never, price: 120_000_000 as never, date: "2026-03-01", toAccountId: h.inr,
    });
    recordDividend(h.db, actor, {
      holdingId: h.holding(), date: "2026-03-05", amount: rupees(500) as Paise, toAccountId: h.inr,
    });
    assert.equal(h.balance(h.inr), rupees(4_90_000 + 6_000 + 500));
  });
});
