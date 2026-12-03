/**
 * CASJAN · The CAS review screen for what the January statement brings.
 * Every name and figure is invented.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { createAssetAccount } from "../domain/assets.ts";
import { safeGoldPdf } from "../import/safegold.test-data.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

async function review(cas: string, setup?: (db: ReturnType<typeof freshDb>) => void) {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const account = createAssetAccount(db, actor, { name: "Mutual funds", subtype: "investment", openingDate: "2026-04-01" });
  setup?.(db);
  const app = await startTestApp(db, { memberId: "m" });
  const form = new FormData();
  form.set("account_id", account.id);
  form.set("statement", new Blob([safeGoldPdf(cas)], { type: "application/pdf" }), "cas.pdf");
  const page = await (await app.get("/portfolio/cas", {
    method: "POST", body: form, headers: { Origin: app.baseUrl },
  })).text();
  return { db, app, page };
}

describe("CASJAN-4 · zero-balance folios on the review", () => {
  test("are folded away under a closed summary, and the others shown as before", async () => {
    const { app, page } = await review(`
Folio No: 1111
Sold Out Fund - Direct Plan - Growth
ISIN: INF000A01ZZ9
Closing Unit Balance: 0.000
Folio No: 2222
Still Held Fund - Direct Plan - Growth
ISIN: INF000A01YY8
05/12/2026  Purchase  5,000.00  100.000  50.0000  100.000
Closing Unit Balance: 100.000
`);
    try {
      const folded = page.indexOf('<details class="card cas-empty-folios">');
      assert.ok(folded > 0, "a folded section");
      assert.doesNotMatch(page.slice(folded - 40, folded + 60), /open/);
      assert.match(page, /1 folio has no units left\s+and nothing new, so it is hidden/);
      assert.ok(page.indexOf("Sold Out Fund") > folded, "the sold-out folio is inside it");
      assert.ok(page.indexOf("Still Held Fund") < folded, "the held one is not");
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("with no such folio, there is no folded section", async () => {
    const { app, page } = await review(`
Folio No: 2222
Still Held Fund - Direct Plan - Growth
ISIN: INF000A01YY8
05/12/2026  Purchase  5,000.00  100.000  50.0000  100.000
Closing Unit Balance: 100.000
`);
    try {
      assert.doesNotMatch(page, /cas-empty-folios/);
    } finally {
      await app.close();
    }
  });
});
