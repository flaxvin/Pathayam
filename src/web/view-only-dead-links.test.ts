/**
 * TD6-UI · A view-only member is offered nothing that refuses her.
 *
 * Net worth, the portfolio and a holding's page are hers to read, and they
 * were rendered as for a full member: every account and loan name linked to a
 * page she may not open, and "Snapshot today", "Add a holding", "Import a
 * CAS", "Refresh prices", "Buy more", "Sell units" and the tax estimate all
 * led to "You have view-only access". On the demo that was some eighty dead
 * links. Every same-site link on her screens now opens, and every form she is
 * shown is one she may send.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import type { Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { queryValue } from "../db/db.ts";
import { createAccount } from "../domain/accounts.ts";
import { createAssetAccount, findOrCreateInstrument, recordPurchase } from "../domain/assets.ts";
import { units, price } from "../portfolio/holdings.ts";
import { setMemberRole } from "../auth/sessions.ts";
import { viewOnlyMayWrite } from "../auth/view-only.ts";

const ravi: Actor = { memberId: "m-ravi", source: "ui" };

test("every link and form on a viewer's screens is one she may use", async () => {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  seedMember(db, "m-vani", "Vani");
  createAccount(db, ravi, { name: "Household Bank", kind: "budget", subtype: "savings", openingBalance: rupees(50_000) as Paise });
  const demat = createAssetAccount(db, ravi, { name: "Family Demat", subtype: "investment" });
  const inst = findOrCreateInstrument(db, ravi, { name: "Index Fund", kind: "mutual-fund", provider: "manual" });
  recordPurchase(db, ravi, { accountId: demat.id, instrumentId: inst.id, tradeDate: "2026-08-01", price: price(10), units: units(100) });
  const holding = queryValue<string>(db, `SELECT id FROM holdings WHERE account_id = ?`, demat.id)!;
  setMemberRole(db, ravi, "m-vani", "viewer");
  const app = await startTestApp(db, { memberId: "m-vani" });
  try {
    const dead: string[] = [];
    for (const path of ["/net-worth", "/portfolio", `/portfolio/${holding}`, "/portfolio/allocation", "/handbook", "/settings"]) {
      const res = await app.get(path);
      assert.equal(res.status, 200, path);
      const body = await res.text();
      assert.ok(body.includes("Household Bank") || !path.startsWith("/net-worth"), "the account is still named");
      for (const m of body.matchAll(/<a\b[^>]*\bhref="(\/[^"#]*)/g)) {
        const href = m[1]!.replace(/&amp;/g, "&");
        if (href.startsWith("/assets/") || href === "/" || href === "") continue;
        const r = await app.get(href);
        if (r.status === 403) dead.push(`${path}: link ${href}`);
      }
      for (const m of body.matchAll(/<form\b[^>]*>/g)) {
        const tag = m[0];
        if (!/method="post"/i.test(tag)) continue;
        const action = /action="([^"]*)"/.exec(tag)?.[1] ?? path;
        if (!viewOnlyMayWrite(action.split("?")[0]!)) dead.push(`${path}: form ${action}`);
      }
    }
    assert.deepEqual(dead, []);
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
  }
});
