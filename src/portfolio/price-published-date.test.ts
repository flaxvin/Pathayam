/**
 * OPS-9 (td 06-12d) · The exchange files (bhavcopy) and Alpha Vantage had the
 * date check a NAV and an exchange rate have (WEALTH-4) only in shape. A close
 * dated tomorrow was stored, and then won as the latest price over every true
 * close until its date came round; "2026-02-30" was stored as a price's date.
 * Found by running the nightly refresh against feeds mocked offline.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { alphaVantage } from "./providers.ts";
import { bhavcopy, clearBhavcopyCache } from "./bhavcopy.ts";
import { refreshPrices } from "./refresh.ts";
import { addDays, todayIST } from "../core/dates.ts";
import { openDatabase, ensureHousehold, execute, queryAll } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { createAssetAccount, findOrCreateInstrument, recordPurchase } from "../domain/assets.ts";

const quote = (day: string): typeof fetch =>
  (async () => new Response(JSON.stringify({
    "Global Quote": { "01. symbol": "FICT", "05. price": "190.10", "07. latest trading day": day },
  }), { status: 200 })) as typeof fetch;

const HEADER = "TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,FinInstrmNm,ClsPric";
/** BSE's plain CSV for every day asked, each row dated `day`; NSE has nothing. */
const exchange = (day: string): typeof fetch =>
  (async (input: string | URL | Request) => {
    const url = String(input);
    if (!url.includes("bseindia")) return new Response("missing", { status: 404 });
    return new Response(
      `${HEADER}\n${day},${day},CM,BSE,STK,500001,INE000A01011,FICTCO,A,FICTIONAL CO LTD,1510.50\n`,
      { status: 200, headers: { "content-type": "text/csv" } },
    );
  }) as typeof fetch;

describe("OPS-9 · Alpha Vantage", () => {
  test("a price dated tomorrow is not a price", async () => {
    const result = await alphaVantage.fetchPrice("FICT", { apiKey: "k", fetchImpl: quote(addDays(todayIST(), 1)) });
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.reason, "unparseable");
  });

  test("nor is one on a day that does not exist", async () => {
    const result = await alphaVantage.fetchPrice("FICT", { apiKey: "k", fetchImpl: quote("2026-02-30") });
    assert.equal(result.ok, false);
  });

  test("today's and an older price are read as before", async () => {
    for (const day of [todayIST(), "2025-11-28"]) {
      const result = await alphaVantage.fetchPrice("FICT", { apiKey: "k", fetchImpl: quote(day) });
      assert.equal(result.ok && result.asOf, day);
    }
  });
});

describe("OPS-9 · exchange files", () => {
  test("a close dated tomorrow is not a price", async () => {
    clearBhavcopyCache();
    const result = await bhavcopy.fetchPrice("FICTCO", { isin: "INE000A01011", fetchImpl: exchange(addDays(todayIST(), 1)) });
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.reason, "unparseable");
  });

  test("nor is one on a day that does not exist", async () => {
    clearBhavcopyCache();
    const result = await bhavcopy.fetchPrice("FICTCO", { isin: "INE000A01011", fetchImpl: exchange("2026-02-30") });
    assert.equal(result.ok, false);
  });

  test("an earlier trading day is read as before", async () => {
    clearBhavcopyCache();
    const day = addDays(todayIST(), -1);
    const result = await bhavcopy.fetchPrice("FICTCO", { isin: "INE000A01011", fetchImpl: exchange(day) });
    assert.equal(result.ok && result.asOf, day);
    clearBhavcopyCache();
  });

  test("the scheduled refresh stores nothing dated ahead", async () => {
    clearBhavcopyCache();
    const db = openDatabase({ path: ":memory:", verbose: false });
    ensureHousehold(db);
    const actor: Actor = { memberId: "m-1", source: "ui" };
    execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`, "m-1", "ravi@example.com", "Ravi", nowIST());
    const account = createAssetAccount(db, actor, { name: "Shares", subtype: "investment", openingDate: "2026-04-01" });
    const instrument = findOrCreateInstrument(db, actor, {
      name: "Fictional Co Ltd", kind: "equity", provider: "manual", symbol: "FICTCO", isin: "INE000A01011",
    });
    recordPurchase(db, actor, {
      accountId: account.id, instrumentId: instrument.id, tradeDate: "2026-04-05", price: 1_400_000_000, units: 10_000_000,
    });
    const outcome = await refreshPrices(db, { memberId: null, source: "job" }, {
      force: true, bhavcopy: true, fetchImpl: exchange(addDays(todayIST(), 1)),
      sleep: async () => {}, random: () => 0,
    });
    assert.equal(outcome.updated, 0);
    assert.deepEqual(queryAll(db, `SELECT as_of FROM prices WHERE as_of > ?`, todayIST()), []);
    db.close();
    clearBhavcopyCache();
  });
});
