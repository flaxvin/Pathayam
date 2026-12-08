/**
 * ENGINE-2 (weekly 09-12-2026) · "Add to" a hand-valued asset kept in another
 * currency. What was paid is typed in the screen's currency and was added to
 * the asset's valuation as it stood: ₹10,00,000 spent on a flat valued at
 * $2,00,000 made it $12,00,000, so net worth rose by ₹8.4 crore for money that
 * only moved from the bank into the flat.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { recordFxRate, recordValuation, latestValuation, createAssetAccount } from "../domain/assets.ts";
import { netWorthStatement } from "../domain/networth.ts";
import { todayIST } from "../core/dates.ts";

const ravi = { memberId: "m-ravi", source: "ui" as const };

function household(withRate: boolean) {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  seedMember(db, "m-priya", "Priya");
  if (withRate) recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2026-01-01", source: "t" });
  const bank = createAccount(db, ravi, {
    name: "Fictional bank", kind: "budget", subtype: "savings", openingBalance: 50_00_000_00, openingDate: "2026-01-01",
  });
  const flat = createAssetAccount(db, ravi, { name: "Fictional US flat", subtype: "physical", currency: "USD" });
  recordValuation(db, ravi, { accountId: flat.id, value: 2_00_000_00, asOf: "2026-01-02" });
  return { db, bank, flat };
}

describe("ENGINE-2 · adding to a dollar asset from a rupee account", () => {
  test("what was paid is converted at the day's rate, so net worth does not move", async () => {
    const { db, bank, flat } = household(true);
    const before = netWorthStatement(db).netWorth;
    const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
    try {
      const r = await app.post(`/portfolio/asset/${flat.id}/add`, { spent: "10,00,000", paid_from: bank.id, on: todayIST() });
      assert.equal(r.status, 303, await r.text());
    } finally {
      await app.close();
    }
    // $2,00,000 + ₹10,00,000 / 85 = $2,11,764.71
    assert.equal(latestValuation(db, flat.id)!.value, 2_11_764_71);
    assert.ok(Math.abs(netWorthStatement(db).netWorth - before) < 100, "only rounding moves net worth");
  });

  test("with no rate, the new value has to be typed", async () => {
    const { db, bank, flat } = household(false);
    const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
    try {
      const refused = await app.post(`/portfolio/asset/${flat.id}/add`, { spent: "10,00,000", paid_from: bank.id, on: todayIST() });
      assert.notEqual(refused.status, 303);
      assert.equal(latestValuation(db, flat.id)!.value, 2_00_000_00, "nothing recorded");
      const typed = await app.post(`/portfolio/asset/${flat.id}/add`, {
        spent: "10,00,000", paid_from: bank.id, on: todayIST(), new_value: "2,11,000",
      });
      assert.equal(typed.status, 303, await typed.text());
      assert.equal(latestValuation(db, flat.id)!.value, 2_11_000_00);
    } finally {
      await app.close();
    }
  });
});
