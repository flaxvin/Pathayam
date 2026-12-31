/**
 * LOSSES-1, TAX-5, TAX-6, FORM121-1 on the /tax page: losses brought forward
 * entered per year and used, interest with a filing date, the year's dates,
 * and Form 121 on a deposit, each the member's own.
 */

import { queryEvents } from "../core/events.ts";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import { setDepositTerms } from "../domain/deposits.ts";
import { setResidenceTag } from "../domain/nri-accounts.ts";
import { saveResidencyProfile } from "../domain/residency.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordSale, listHoldings, classifyInstrument,
} from "../domain/assets.ts";
import { listLossEntries } from "../domain/tax-losses-store.ts";
import { getDeclaration } from "../domain/tax.ts";
import { units, price } from "../portfolio/holdings.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const ravi = { memberId: "m", source: "ui" as const };

async function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  seedMember(db, "p", "Priya");
  const bank = createAccount(db, ravi, {
    name: "Bank", kind: "budget", subtype: "savings", openingDate: "2024-01-01", openingBalance: rupees(50_00_000),
  }).id;
  const app = await startTestApp(db, { memberId: "m" });
  return { db, app, bank };
}

describe("LOSSES-1 · losses brought forward on the page", () => {
  test("a figure entered for a year is saved for the member, used against this year's gain, and shown", async () => {
    const { db, app, bank } = await setup();
    try {
      // A ₹2,00,000 short-term equity gain this year.
      const demat = createAssetAccount(db, ravi, { name: "Demat", subtype: "investment", holderMemberId: "m", visibility: "household" }).id;
      const id = findOrCreateInstrument(db, ravi, { name: "Gain Co", kind: "equity", symbol: "GAINCO", provider: "manual" }).id;
      classifyInstrument(db, ravi, id, { assetClass: "equity" });
      recordPurchase(db, ravi, { accountId: demat, instrumentId: id, tradeDate: "2026-04-10", price: price(100), units: units(1_000), fromAccountId: bank });
      recordSale(db, ravi, { holdingId: listHoldings(db, demat)[0]!.id, date: "2026-07-01", units: units(1_000), price: price(300), toAccountId: bank });
      await app.post("/tax", { fy: "2026", gross: "1500000", s80c: "0", s80d: "0", other: "0" });

      const r = await app.post("/tax/losses", { fy: "2026", origin_fy: "2023", stcl: "50000", ltcl: "" });
      assert.equal(r.status, 303);
      assert.deepEqual(listLossEntries(db, "m", 2026), [{ originFy: 2023, stcl: rupees(50_000), ltcl: 0 }]);
      assert.deepEqual(listLossEntries(db, "p", 2026), []);

      const page = await (await app.get("/tax?fy=2026")).text();
      assert.match(page, /id="losses"/);
      assert.match(page, /data-testid="loss-working"/);
      assert.match(page, /from 2023-24/);
      assert.match(page, /data-testid="loss-set-off-note"/);

      await app.post("/tax/losses/delete", { fy: "2026", origin_fy: "2023" });
      assert.deepEqual(listLossEntries(db, "m", 2026), []);
    } finally {
      await app.close();
    }
  });

  test("a year more than eight back is refused", async () => {
    const { app } = await setup();
    try {
      const r = await app.post("/tax/losses", { fy: "2026", origin_fy: "2017", stcl: "1000" });
      assert.notEqual(r.status, 303);
    } finally {
      await app.close();
    }
  });
});

describe("TAX-5 · interest, and TAX-6 · the year's dates", () => {
  test("with nothing paid, 234C and 234B show with their new sections; a late filing date adds 234A", async () => {
    const { db, app } = await setup();
    try {
      await app.post("/tax", { fy: "2026", gross: "2000000", s80c: "0", s80d: "0", other: "0" });
      let page = await (await app.get("/tax?fy=2026")).text();
      assert.match(page, /data-testid="interest-table"/);
      assert.match(page, /234C \(s425\)/);
      assert.match(page, /234B \(s424\)/);
      assert.doesNotMatch(page, /234A \(s423\), filed after/);
      assert.match(page, /data-testid="deadlines"/);
      assert.match(page, /31-07-2027/);
      assert.match(page, /15-12-2026/);

      const r = await app.post("/tax/filing-date", { fy: "2026", date: "10-09-2027" });
      assert.equal(r.status, 303);
      assert.equal(getDeclaration(db, "m", 2026).filingDate, "2027-09-10");
      page = await (await app.get("/tax?fy=2026")).text();
      assert.match(page, /234A \(s423\), filed after/);
    } finally {
      await app.close();
    }
  });

  test("a filing date with nothing saved is refused, not saved as a ₹0 declaration", async () => {
    const { db, app } = await setup();
    try {
      const r = await app.post("/tax/filing-date", { fy: "2026", date: "10-09-2027" });
      assert.notEqual(r.status, 303);
      assert.equal(getDeclaration(db, "m", 2026).filingDate, undefined);
    } finally {
      await app.close();
    }
  });
});

describe("FORM121-1 · Form 121 on the page", () => {
  test("nil tax and a deposit over the line: the hint shows; marking Form 121 clears it; another member cannot mark it", async () => {
    const { db, app } = await setup();
    try {
      const fd = createAccount(db, ravi, {
        name: "Big FD", kind: "tracking", subtype: "fixed-deposit", openingDate: "2026-04-01", holderMemberId: "m",
      }).id;
      setDepositTerms(db, ravi, fd, {
        kind: "fd", principal: rupees(10_00_000), rateBp: 700, compounding: "quarterly",
        startDate: "2026-04-01", maturityDate: "2029-04-01",
      }, "2026-04-01");
      await app.post("/tax", { fy: "2026", gross: "300000", s80c: "0", s80d: "0", other: "0" });
      let page = await (await app.get("/tax?fy=2026")).text();
      assert.match(page, /data-testid="form121-hint"/);
      assert.match(page, /data-testid="deposit-tds"/);

      const priya = await startTestApp(db, { memberId: "p" });
      try {
        const r = await priya.post("/tax/form121", { fy: "2026", account_id: fd, filed: "1" });
        assert.notEqual(r.status, 303);
        assert.doesNotMatch(await (await priya.get("/tax?fy=2026")).text(), /Big FD/);
      } finally {
        await priya.close();
      }

      assert.equal((await app.post("/tax/form121", { fy: "2026", account_id: fd, filed: "1" })).status, 303);
      page = await (await app.get("/tax?fy=2026")).text();
      assert.doesNotMatch(page, /data-testid="form121-hint"/);
      assert.match(page, /nil, Form 121/);
      // TAX-62 · The mark is in Activity, by the member who made it.
      const [logged] = queryEvents(db, { entity: "deposit-terms", entityId: fd, action: "form121" });
      assert.equal(logged!.actorMemberId, "m");
      assert.deepEqual(logged!.after, { form121_fy: 2026 });
    } finally {
      await app.close();
    }
  });
});

describe("WEB-91 · a tax year no date can be made of is refused by every tax form", () => {
  test("Form 121 for a bank with fy=275760 is a refusal, not a server error; fy=1e21 marks and logs nothing", async () => {
    const { db, app } = await setup();
    try {
      const fd = createAccount(db, ravi, {
        name: "Big FD", kind: "tracking", subtype: "fixed-deposit", openingDate: "2026-04-01", holderMemberId: "m",
      }).id;
      db.prepare(`UPDATE accounts SET institution = 'Fictional Bank' WHERE id = ?`).run(fd);
      setDepositTerms(db, ravi, fd, {
        kind: "fd", principal: rupees(10_00_000), rateBp: 700, compounding: "quarterly",
        startDate: "2026-04-01", maturityDate: "2029-04-01",
      }, "2026-04-01");
      for (const fy of ["275760", "999999", "1e21", "9999", "1999", "", "2026.5"]) {
        const payer = await app.post("/tax/form121/payer", { fy, payer: "Fictional Bank", filed: "1" });
        assert.equal(payer.status, 422, `payer fy=${fy}`);
        const one = await app.post("/tax/form121", { fy, account_id: fd, filed: "1" });
        assert.equal(one.status, 422, `deposit fy=${fy}`);
        assert.equal((await app.post("/tax/payments", { fy, kind: "advance", date: "2026-12-01", amount: "100" })).status, 422);
        assert.equal((await app.post("/tax/filing-date", { fy, date: "2027-07-31" })).status, 422);
      }
      assert.deepEqual(queryEvents(db, { entity: "deposit-terms", entityId: fd, action: "form121" }), []);
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM tax_payments`).get()!.n, 0);
      assert.deepEqual(app.failures, []);
      // The year the page offers still works.
      assert.equal((await app.post("/tax/form121/payer", { fy: "2026", payer: "Fictional Bank", filed: "1" })).status, 303);
    } finally {
      await app.close();
    }
  });
});

describe("TD6-P5a · an NRO deposit and a non-resident on the page", () => {
  test("NRO: 30% note, no Form 121 button on it; a non-resident sees no Form 121 column or hint", async () => {
    const { db, app } = await setup();
    try {
      const mk = (name: string, institution: string) => {
        const id = createAccount(db, ravi, {
          name, kind: "tracking", subtype: "fixed-deposit", openingDate: "2026-04-01", holderMemberId: "m",
        }).id;
        db.prepare(`UPDATE accounts SET institution = ? WHERE id = ?`).run(institution, id);
        setDepositTerms(db, ravi, id, {
          kind: "fd", principal: rupees(10_00_000), rateBp: 700, compounding: "quarterly",
          startDate: "2026-04-01", maturityDate: "2029-04-01",
        }, "2026-04-01");
        return id;
      };
      mk("Home FD", "Fictional Bank");
      setResidenceTag(db, ravi, mk("NRO FD", "Other Bank"), "nro");
      await app.post("/tax", { fy: "2026", gross: "300000", s80c: "0", s80d: "0", other: "0" });
      let page = await (await app.get("/tax?fy=2026")).text();
      assert.match(page, /data-testid="nro-tds-note"/);
      assert.match(page, /not for NRO/);
      assert.match(page, /data-testid="form121-hint"/);
      assert.equal((page.match(/action="\/tax\/form121\/payer"/g) ?? []).length, 1);

      saveResidencyProfile(db, "m", {
        citizenOrPio: true, citizen: true, employmentAbroad: false, visiting: false,
        incomeOver15l: false, taxedElsewhere: true, femaOutsideIndia: true, beforeLog: "abroad",
      });
      page = await (await app.get("/tax?fy=2026")).text();
      assert.match(page, /data-testid="deposit-tds"/);
      assert.doesNotMatch(page, /data-testid="form121-hint"/);
      assert.doesNotMatch(page, /action="\/tax\/form121/);
    } finally {
      await app.close();
    }
  });
});

import { aiTaxEstimate } from "../ai/analysis.ts";

describe("the AI tax estimate", () => {
  test("carries the interest, the dates and the member's own deposit TDS; none of another member's; no deposits with the module off", async () => {
    const { db, app } = await setup();
    try {
      const fd = createAccount(db, ravi, {
        name: "Big FD", kind: "tracking", subtype: "fixed-deposit", openingDate: "2026-04-01", holderMemberId: "m",
      }).id;
      setDepositTerms(db, ravi, fd, {
        kind: "fd", principal: rupees(10_00_000), rateBp: 700, compounding: "quarterly",
        startDate: "2026-04-01", maturityDate: "2029-04-01",
      }, "2026-04-01");
      await app.post("/tax", { fy: "2026", gross: "2000000", s80c: "0", s80d: "0", other: "0" });
      const mine = aiTaxEstimate(db, "m", { fy: 2026 }) as {
        interest: { total: number; section_labels: Record<string, string> };
        deposit_tds: { banks: { bank: string; over_threshold: boolean }[] };
        deadlines: { date: string }[];
        capital_losses: { carried_forward: unknown[] };
      };
      assert.ok(mine.interest.total > 0);
      assert.equal(mine.interest.section_labels["234B"], "234B (s424)");
      assert.deepEqual(mine.deposit_tds.banks.map((b) => [b.bank, b.over_threshold]), [["Big FD", true]]);
      assert.equal(mine.deadlines.length, 6);
      const hers = aiTaxEstimate(db, "p", { fy: 2026 }) as { deposit_tds: { banks: unknown[] } };
      assert.deepEqual(hers.deposit_tds.banks, []);
      const off = aiTaxEstimate(db, "m", { fy: 2026 }, { features: { deposits: false } }) as { deposit_tds: unknown };
      assert.equal(off.deposit_tds, null);
    } finally {
      await app.close();
    }
  });
});
