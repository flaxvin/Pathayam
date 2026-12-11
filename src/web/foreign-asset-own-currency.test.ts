/**
 * UI-40 · A foreign asset shows its value in its own currency, with the rupee
 * figure beside it, on the accounts list and the revalue, add and sell
 * screens; the add and sell inputs say which currency they are in. A flat
 * valued at $2,00,000 read "₹2,00,000".
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { recordFxRate, recordValuation, createAssetAccount } from "../domain/assets.ts";
import { todayIST } from "../core/dates.ts";

const ravi = { memberId: "m-ravi", source: "ui" as const };

async function household(withRate: boolean) {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  if (withRate) recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2026-01-01", source: "t" });
  const bank = createAccount(db, ravi, {
    name: "Fictional bank", kind: "budget", subtype: "savings", openingBalance: 50_00_000_00, openingDate: "2026-01-01",
  });
  const flat = createAssetAccount(db, ravi, { name: "Fictional US flat", subtype: "physical", currency: "USD" });
  recordValuation(db, ravi, { accountId: flat.id, value: 2_00_000_00, asOf: "2026-01-02" });
  const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
  return { db, app, bank, flat };
}

const text = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("UI-40 · a dollar asset's value", () => {
  test("the accounts list shows dollars with rupees beside, not a rupee sign on the dollar figure", async () => {
    const { app } = await household(true);
    try {
      const page = text(await (await app.get("/accounts")).text());
      assert.match(page, /Fictional US flat physical \$200,000 .*\(₹1,70,00,000\)/);
      assert.doesNotMatch(page, /₹2,00,000/);
    } finally {
      await app.close();
    }
  });

  test("revalue, add and sell state it in dollars with rupees beside, and label their inputs", async () => {
    const { app, flat } = await household(true);
    try {
      const revalue = text(await (await app.get(`/portfolio/asset/${flat.id}/revalue`)).text());
      assert.match(revalue, /Last valued at \$200,000 .*\(₹1,70,00,000\) as of/);

      const add = text(await (await app.get(`/portfolio/asset/${flat.id}/add`)).text());
      assert.match(add, /Currently \$200,000 .*\(₹1,70,00,000\) ?, as of/);
      assert.match(add, /What you paid \(INR\)/);
      assert.match(add, /What the whole thing is worth now \(USD\)/);

      const sellHtml = await (await app.get(`/portfolio/asset/${flat.id}/dispose`)).text();
      const sell = text(sellHtml);
      assert.match(sell, /Last valued at \$200,000 .*\(₹1,70,00,000\) on/);
      assert.match(sell, /What you got for it \(INR\)/);
      assert.match(sell, /What is left afterwards \(USD\)/);
      // The proceeds land in a rupee account, so they are prefilled in rupees.
      assert.match(sellHtml, /name="proceeds" inputmode="decimal"\s+value="17000000.00"/);
      for (const page of [revalue, add, sell]) assert.doesNotMatch(page, /(valued at|Currently) ₹2,00,000/);
    } finally {
      await app.close();
    }
  });

  test("selling part says what is left in dollars", async () => {
    const { app, flat } = await household(true);
    try {
      const r = await app.post(`/portfolio/asset/${flat.id}/dispose`, { proceeds: "0", remaining: "1,50,000", on: todayIST() });
      assert.equal(r.status, 303);
      // The notice travels in the redirect's address.
      const location = decodeURIComponent(r.headers.get("location")!.replace(/\+/g, " "));
      assert.match(location, /\$150,000 left/);
      // UI-46 · it lands on the asset's page, not on an address with no page (404).
      const landed = await app.get(r.headers.get("location")!);
      assert.equal(landed.status, 200);
    } finally {
      await app.close();
    }
  });

  test("with no rate stored it says so instead of showing a rupee figure", async () => {
    const { app } = await household(false);
    try {
      const page = text(await (await app.get("/accounts")).text());
      assert.match(page, /\$200,000 .*\(no USD to INR rate stored\)/);
    } finally {
      await app.close();
    }
  });
});
