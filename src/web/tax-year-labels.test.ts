/**
 * TAXYEAR-1, TAXYEAR-2, BUDGET26-1 and BUDGET26-2 on screen.
 *
 * The tax page names TY 2026-27 as a tax year, with the 2025 Act's sections
 * and forms beside the old; FY 2025-26 keeps FY/AY and the old numbers. A gold
 * bond's holding page records how it was bought; a share's sale form can mark
 * a buyback; the gains card shows what is exempt; and the ITR-1 hint shows for
 * AY 2026-27 when it fits.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryOne } from "../db/db.ts";
import { rupees } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordSale, listHoldings, classifyInstrument,
} from "../domain/assets.ts";
import { units, price } from "../portfolio/holdings.ts";
import { aiTaxEstimate } from "../ai/analysis.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const ravi = { memberId: "m", source: "ui" as const };

async function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const bank = createAccount(db, ravi, {
    name: "Bank", kind: "budget", subtype: "savings", openingDate: "2015-01-01", openingBalance: rupees(1_000_000),
  }).id;
  const demat = createAssetAccount(db, ravi, { name: "Demat", subtype: "investment" }).id;
  const app = await startTestApp(db, { memberId: "m" });
  return { db, app, bank, demat };
}

describe("TAXYEAR-1 · the tax page", () => {
  test("names TY 2026-27 as a tax year, with new sections and forms beside the old", async () => {
    const { app } = await setup();
    try {
      await app.post("/tax", { fy: "2026", gross: "1000000", s80c: "0", s80d: "0", other: "0" });
      const page = await (await app.get("/tax?fy=2026")).text();
      assert.match(page, /Tax estimate · Tax year 2026-27/);
      assert.match(page, /<option value="2025"[^>]*>FY 2025-26 \(AY 2026-27\)<\/option>/);
      assert.match(page, /Section 80C \(s123\)/);
      assert.match(page, /Section 80D \(s126\) — yourself/);
      assert.match(page, /section 24\(b\) \(s22\)/);
      assert.match(page, /section 80CCD\(2\) \(s124\(1\)\)/);
      assert.match(page, /Section 87A \(s156\) rebate/);
      assert.match(page, /Form 130 \(was Form 16\)/);
      assert.match(page, /Form 168 \(was 26AS\)/);
      // 80G was not verified, so it shows alone.
      assert.match(page, /80G, and/);
      assert.doesNotMatch(page, /80G \(s/);
    } finally { await app.close(); }
  });

  test("keeps FY 2025-26 under its own name and the 1961 Act's numbers", async () => {
    const { app } = await setup();
    try {
      await app.post("/tax", { fy: "2025", gross: "1000000", s80c: "0", s80d: "0", other: "0" });
      const page = await (await app.get("/tax?fy=2025")).text();
      assert.match(page, /Tax estimate · FY 2025-26 \(AY 2026-27\)/);
      assert.match(page, /<label for="s80c">Section 80C<\/label>/);
      assert.match(page, /Section 87A rebate/);
      assert.doesNotMatch(page, /Form 130|Form 168|\(s123\)/);
      assert.match(page, /from your Form 16/);
    } finally { await app.close(); }
  });

  test("the AI tool names the year and the sections as the page does", async () => {
    const { db, app } = await setup();
    try {
      await app.post("/tax", { fy: "2026", gross: "1000000", s80c: "0", s80d: "0", other: "0" });
      const r = aiTaxEstimate(db, "m", { fy: "Tax year 2026-27" }) as {
        fy: number; fy_label: string; section_labels: Record<string, string>;
      };
      assert.equal(r.fy, 2026);
      assert.equal(r.fy_label, "Tax year 2026-27");
      assert.equal(r.section_labels["80C"], "80C (s123)");
      const old = aiTaxEstimate(db, "m", { fy: 2025 }) as { fy_label: string; section_labels: Record<string, string> };
      assert.equal(old.fy_label, "FY 2025-26 (AY 2026-27)");
      assert.equal(old.section_labels["80C"], "80C");
    } finally { await app.close(); }
  });
});

describe("BUDGET26-1 · a gold bond's holding page", () => {
  test("records how it was bought, and the tax page shows its redemption as exempt", async () => {
    const { db, app, bank, demat } = await setup();
    try {
      const sgb = findOrCreateInstrument(db, ravi, { name: "SGB 2018-19 Series I", kind: "bond", symbol: "SGBMAY26", provider: "manual" }).id;
      classifyInstrument(db, ravi, sgb, { assetClass: "gold" });
      recordPurchase(db, ravi, { accountId: demat, instrumentId: sgb, tradeDate: "2018-05-04", price: price(3_000), units: units(10), fromAccountId: bank });
      const holding = listHoldings(db, demat)[0]!.id;

      const before = await (await app.get(`/portfolio/${holding}`)).text();
      assert.match(before, /Is this a Sovereign Gold Bond\?/);
      assert.equal((await app.post(`/portfolio/${holding}/sgb`, { sgb_origin: "issue" })).status, 303);
      assert.equal(queryOne<{ o: string }>(db, `SELECT sgb_origin AS o FROM holdings WHERE id = ?`, holding)!.o, "issue");
      assert.match(await (await app.get(`/portfolio/${holding}`)).text(), /<option value="issue" selected>/);

      recordSale(db, ravi, { holdingId: holding, date: "2026-05-04", units: units(10), price: price(9_000), toAccountId: bank });
      const page = await (await app.get("/tax?fy=2026")).text();
      assert.match(page, /Exempt/);
      assert.match(page, /bought at issue and redeemed at maturity is exempt/);
    } finally { await app.close(); }
  });

  test("a share's holding page does not ask", async () => {
    const { db, app, bank, demat } = await setup();
    try {
      const share = findOrCreateInstrument(db, ravi, { name: "Fictional Ltd", kind: "equity", symbol: "FICT", provider: "manual" }).id;
      recordPurchase(db, ravi, { accountId: demat, instrumentId: share, tradeDate: "2025-05-01", price: price(100), units: units(10), fromAccountId: bank });
      const holding = listHoldings(db, demat)[0]!.id;
      assert.doesNotMatch(await (await app.get(`/portfolio/${holding}`)).text(), /Sovereign Gold Bond\?/);
      assert.notEqual((await app.post(`/portfolio/${holding}/sgb`, { sgb_origin: "issue" })).status, 303);
      assert.equal(queryOne<{ o: string | null }>(db, `SELECT sgb_origin AS o FROM holdings WHERE id = ?`, holding)!.o, null);
    } finally { await app.close(); }
  });
});

describe("BUDGET26-2 · a share's sale form", () => {
  test("can mark a buyback, which the sale keeps and the tax page names", async () => {
    const { db, app, bank, demat } = await setup();
    try {
      const share = findOrCreateInstrument(db, ravi, { name: "Fictional Infotech", kind: "equity", symbol: "FINF", provider: "manual" }).id;
      classifyInstrument(db, ravi, share, { assetClass: "equity" });
      recordPurchase(db, ravi, { accountId: demat, instrumentId: share, tradeDate: "2025-01-10", price: price(500), units: units(100), fromAccountId: bank });
      const holding = listHoldings(db, demat)[0]!.id;

      const form = await (await app.get(`/portfolio/${holding}/sell?units=100&price=800`)).text();
      assert.match(form, /name="buyback" value="1"/);
      const r = await app.post(`/portfolio/${holding}/sell`, { units: "100", price: "800", date: "15-06-2026", buyback: "1" });
      assert.equal(r.status, 303);
      const detail = JSON.parse(queryOne<{ d: string }>(db, `SELECT detail_json AS d FROM holding_events WHERE kind = 'sale'`)!.d);
      assert.equal(detail.buyback, true);

      const page = await (await app.get("/tax?fy=2026")).text();
      assert.match(page, /Buybacks this year:[\s\S]*Fictional Infotech on 15-06-2026, a capital gain like a sale/);
      assert.match(page, /promoter pays an additional tax/);
    } finally { await app.close(); }
  });
});

describe("TAXYEAR-2 · the ITR-1 hint", () => {
  test("shows for AY 2026-27 with a small listed long-term gain, and not for TY 2026-27", async () => {
    const { db, app, bank, demat } = await setup();
    try {
      const share = findOrCreateInstrument(db, ravi, { name: "Fictional Ltd", kind: "equity", symbol: "FICT", provider: "manual" }).id;
      classifyInstrument(db, ravi, share, { assetClass: "equity" });
      recordPurchase(db, ravi, { accountId: demat, instrumentId: share, tradeDate: "2024-01-10", price: price(500), units: units(100), fromAccountId: bank });
      recordSale(db, ravi, { holdingId: listHoldings(db, demat)[0]!.id, date: "2025-06-15", units: units(100), price: price(800), toAccountId: bank });
      await app.post("/tax", { fy: "2025", gross: "1800000", s80c: "0", s80d: "0", other: "0" });
      await app.post("/tax", { fy: "2026", gross: "1800000", s80c: "0", s80d: "0", other: "0" });
      assert.match(await (await app.get("/tax?fy=2025")).text(), /data-testid="itr-hint">On these figures ITR-1 \(Sahaj\) may be the form for AY 2026-27/);
      assert.doesNotMatch(await (await app.get("/tax?fy=2026")).text(), /itr-hint/);
    } finally { await app.close(); }
  });
});
