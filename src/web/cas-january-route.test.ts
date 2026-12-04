/**
 * CASJAN · The CAS review screen for what the January statement brings.
 * Every name and figure is invented.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { createAssetAccount } from "../domain/assets.ts";
import { createAccount } from "../domain/accounts.ts";
import { rupees } from "../core/money.ts";
import { queryAll } from "../db/db.ts";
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

describe("CASJAN-1 · a deposit offered as a link", () => {
  const CAS = `
BANK DEPOSITS AS ON 31-01-2027
Bank                 Account No.        Type              Principal       Balance
Fictional Bank       XXXXXXXX4321       Fixed Deposit     1,00,000.00     1,03,512.40
`;
  const fd = (db: ReturnType<typeof freshDb>) => {
    createAccount(db, actor, {
      name: "Big FD", kind: "tracking", subtype: "fixed-deposit", institution: "Fictional Bank",
      openingDate: "2026-06-15", openingBalance: rupees(1_00_000),
    });
  };

  test("shows the link with a way to say it is a different deposit, and linking adds no account", async () => {
    const { db, app, page } = await review(CAS, fd);
    try {
      assert.match(page, /Looks like your &quot;Big FD&quot;|Looks like your "Big FD"/);
      assert.match(page, /<option value="link" selected>Link to Big FD<\/option>/);
      assert.match(page, /It is a different deposit: add it/);
      const token = /name="token" value="([^"]+)"/.exec(page)![1]!;
      const ok = await app.post("/portfolio/cas/confirm", {}, {
        body: new URLSearchParams([["token", token], ["deposit", "0"], ["deposit_as_0", "link"]]).toString(),
      });
      assert.equal(ok.status, 303);
      assert.deepEqual(
        queryAll<{ name: string; last4: string }>(db, `SELECT name, last4 FROM accounts WHERE subtype = 'fixed-deposit'`)
          .map((r) => [r.name, r.last4]),
        [["Big FD", "4321"]],
      );
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("choosing 'a different deposit' adds it", async () => {
    const { db, app, page } = await review(CAS, fd);
    try {
      const token = /name="token" value="([^"]+)"/.exec(page)![1]!;
      await app.post("/portfolio/cas/confirm", {}, {
        body: new URLSearchParams([["token", token], ["deposit", "0"], ["deposit_as_0", "new"]]).toString(),
      });
      assert.equal(queryAll(db, `SELECT 1 FROM accounts WHERE subtype = 'fixed-deposit'`).length, 2);
    } finally {
      await app.close();
    }
  });
});

describe("CASJAN-2 · a renamed NPS scheme on the review", () => {
  test("says which scheme it was", async () => {
    const OLD = `
NPS-SP : KFIN                PRAN ID : 110099887766
HOLDING STATEMENT AS ON 30-11-2026
ALPHA PENSION FUND SCHEME E - TIER I      10,000.0000     50.0000
`;
    const NEW = `
NPS-SP : KFIN                PRAN ID : 110099887766
HOLDING STATEMENT AS ON 31-12-2026
ALPHA NPS Bold Equity                     10,100.0000     51.0000
`;
    const first = await review(OLD);
    try {
      const token = /name="token" value="([^"]+)"/.exec(first.page)![1]!;
      await first.app.post("/portfolio/cas/confirm", {}, {
        body: new URLSearchParams([["token", token], ["nps", "0"], ["nps_target_0", "new"]]).toString(),
      });
      const form = new FormData();
      form.set("statement", new Blob([safeGoldPdf(NEW)], { type: "application/pdf" }), "cas.pdf");
      const page = await (await first.app.get("/portfolio/cas", {
        method: "POST", body: form, headers: { Origin: first.app.baseUrl },
      })).text();
      assert.match(page, /Was ALPHA PENSION FUND SCHEME E - TIER I: the same scheme under its new name\./);
      assert.deepEqual(first.app.failures, []);
    } finally {
      await first.app.close();
    }
  });
});

describe("CASJAN-6 · a scheme merger on the review", () => {
  test("is shown as a merger, ticked, and confirming records no sale", async () => {
    const CAS = `
Alpha Mutual Fund
Folio No: 7777
Alpha Retirement Fund - Direct Plan - Growth
ISIN: INF000A01RR1
05/04/2025  Purchase  10,000.00  1,000.000  10.0000  1,000.000
14/11/2026  Switch Out - Merger  20,000.00  1,000.000  20.0000  0.000
Closing Unit Balance: 0.000
Folio No: 7777
Alpha Balanced Advantage Fund - Direct Plan - Growth
ISIN: INF000A01BB2
14/11/2026  Switch In - Merger  20,000.00  400.000  50.0000  400.000
Closing Unit Balance: 400.000
`;
    const { db, app, page } = await review(CAS);
    try {
      assert.match(page, /<span class="chip chip-positive">Merger<\/span>/);
      assert.match(page, /A merger cannot be undone once recorded/);
      assert.match(page, /name="scheme" value="0"\s+checked/);
      const token = /name="token" value="([^"]+)"/.exec(page)![1]!;
      const ok = await app.post("/portfolio/cas/confirm", {}, {
        body: new URLSearchParams([["token", token], ["scheme", "0"], ["scheme", "1"]]).toString(),
      });
      assert.equal(ok.status, 303);
      assert.equal(queryAll(db, `SELECT 1 FROM holding_events WHERE kind = 'sale'`).length, 0);
      assert.equal(queryAll(db, `SELECT 1 FROM holding_events WHERE kind = 'merger'`).length, 1);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });
});

describe("CASJAN-6 · a Life Cycle Fund on the review", () => {
  test("says its tax class is the household's to set, with its maturity year", async () => {
    const { app, page } = await review(`
Folio No: 8888
Alpha Life Cycle Fund 2045 - Direct Plan - Growth
ISIN: INF000A01LC5
05/12/2026  Purchase  5,000.00  500.000  10.0000  500.000
Closing Unit Balance: 500.000
`);
    try {
      assert.match(page, /A Life Cycle Fund maturing in 2045:\s+it holds less in shares as that date nears/);
    } finally {
      await app.close();
    }
  });
});
