/**
 * WEALTH-4 · A fund NAV's date is checked as an exchange rate's is: a real
 * calendar day, and not after today. A row dated ahead was stored and then won
 * as the latest price over every true NAV until its date came round.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mfapi, amfi, clearAmfiCache } from "./providers.ts";
import { addDays, todayIST } from "../core/dates.ts";

const json = (body: unknown): typeof fetch =>
  (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
const text = (body: string): typeof fetch =>
  (async () => new Response(body, { status: 200 })) as typeof fetch;

const ddmmyyyy = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ddMmmYyyy = (iso: string) => `${iso.slice(8, 10)}-${MONTHS[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}`;

const mfapiBody = (date: string) => ({
  status: "SUCCESS", meta: { scheme_name: "Fictional Flexi Cap Fund" }, data: [{ date, nav: "84.12340" }],
});
const amfiFile = (date: string) =>
  `Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Net Asset Value;Repurchase Price;Sale Price;Date\n` +
  `100001;INF000A01AB1;-;Fictional Flexi Cap Fund;84.1234;84.1234;84.1234;${date}\n`;

describe("WEALTH-4 · MFAPI", () => {
  test("a NAV dated tomorrow is not a price", async () => {
    const result = await mfapi.fetchPrice("100001", { fetchImpl: json(mfapiBody(ddmmyyyy(addDays(todayIST(), 1)))) });
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.reason, "unparseable");
  });

  test("nor is one on a day that does not exist", async () => {
    const result = await mfapi.fetchPrice("100001", { fetchImpl: json(mfapiBody("31-02-2026")) });
    assert.equal(result.ok, false);
  });

  test("today's and an older NAV are read as before", async () => {
    for (const day of [todayIST(), "2025-11-28"]) {
      const result = await mfapi.fetchPrice("100001", { fetchImpl: json(mfapiBody(ddmmyyyy(day))) });
      assert.equal(result.ok && result.asOf, day);
    }
  });
});

describe("WEALTH-4 · AMFI", () => {
  test("a NAV dated tomorrow is not a price", async () => {
    clearAmfiCache();
    const result = await amfi.fetchPrice("INF000A01AB1", { fetchImpl: text(amfiFile(ddMmmYyyy(addDays(todayIST(), 1)))) });
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.reason, "unparseable");
  });

  test("nor is one on a day that does not exist", async () => {
    clearAmfiCache();
    const result = await amfi.fetchPrice("INF000A01AB1", { fetchImpl: text(amfiFile("31-Feb-2026")) });
    assert.equal(result.ok, false);
  });

  test("today's NAV is read as before", async () => {
    clearAmfiCache();
    const result = await amfi.fetchPrice("INF000A01AB1", { fetchImpl: text(amfiFile(ddMmmYyyy(todayIST()))) });
    assert.equal(result.ok && result.asOf, todayIST());
    clearAmfiCache();
  });
});
