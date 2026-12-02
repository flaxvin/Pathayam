/**
 * UI-6 · A portfolio four days old showed "XIRR money-weighted -85.13%": a
 * ₹594.92 dip on ₹40,000 (-1.5%), annualised over four days. Under a year the
 * Portfolio and holding pages show the return since the first purchase and no
 * XIRR; from a year, XIRR is the headline again.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { addDays, todayIST, formatDate } from "../core/dates.ts";
import { price as toPrice } from "../portfolio/holdings.ts";
import { createAssetAccount, findOrCreateInstrument, recordPurchase, recordPrice, viewHolding, listHoldings } from "../domain/assets.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { rupees } from "../core/money.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function portfolio(boughtDaysAgo: number) {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
  const fund = findOrCreateInstrument(db, actor, { name: "Fictional Flexi Cap Fund", kind: "mutual-fund" });
  const bought = addDays(todayIST(), -boughtDaysAgo);
  recordPurchase(db, actor, { accountId: demat, instrumentId: fund.id, tradeDate: bought, price: toPrice(100), amount: rupees(40_000) });
  recordPrice(db, { instrumentId: fund.id, price: toPrice(98.5), asOf: todayIST(), source: "manual" });
  return { db, bought, holding: listHoldings(db)[0]!.id };
}

test("four days in: the return since the purchase, and no XIRR", async () => {
  const { db, bought, holding } = portfolio(4);
  const view = viewHolding(db, holding)!;
  assert.equal(view.xirr, null);
  assert.equal(view.heldSince, bought);

  const app = await startTestApp(db, { memberId: "m" });
  try {
    for (const path of ["/portfolio", `/portfolio/${holding}`]) {
      const page = await (await app.get(path)).text();
      assert.doesNotMatch(page, /money-weighted/, path);
      assert.match(page, new RegExp(`since ${formatDate(bought)}`), path);
      assert.match(page, /-1\.50%/, path);
      assert.doesNotMatch(page, /-7\d\.\d\d%|-8\d\.\d\d%/, path);
    }
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
  }
});

test("a year in: XIRR is the headline again", async () => {
  const { db, holding } = portfolio(400);
  assert.notEqual(viewHolding(db, holding)!.xirr, null);
  const app = await startTestApp(db, { memberId: "m" });
  try {
    for (const path of ["/portfolio", `/portfolio/${holding}`]) {
      const page = await (await app.get(path)).text();
      assert.match(page, /XIRR <span class="chip">money-weighted/, path);
    }
  } finally {
    await app.close();
  }
});
