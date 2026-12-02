/**
 * RATES-4 · A credit from EPFO is proposed as a transfer out of the
 * household's EPF, in Review, never filed as income on its own. Every name
 * and figure is synthetic.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryAll, type DB } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { rupees } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import { setDepositTerms } from "../domain/deposits.ts";
import { listStaged } from "./pipeline.ts";
import { isEpfoCredit, epfAccountFor } from "./epfo.ts";
import { freshDb, seedMember, startTestApp } from "../web/harness.test-data.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

describe("RATES-4 · what an EPFO credit looks like", () => {
  test("EPFO, EPF WITHDRAWAL and the like, as money in", () => {
    for (const n of [
      "NEFT CR-SBIN0000001-EPFO-ZZ12345 FINAL SETTLEMENT",
      "UPI/CR/612345678901/EPFO/epfo@sbi/PF withdrawal",
      "EPF WITHDRAWAL CLAIM 0000123",
      "NEFT-EMPLOYEES PROVIDENT FUND ORGANISATION-CLAIM",
      "BY TRANSFER-EPF ADVANCE",
    ]) assert.ok(isEpfoCredit(n, 50_000_00), n);
  });

  test("not money out, not a salary line, not a PPF", () => {
    assert.equal(isEpfoCredit("EPFO CHALLAN PAYMENT", -5_000_00), false, "money out is never it");
    assert.equal(isEpfoCredit("SALARY OCT 2026 ZZ TECH", 90_000_00), false);
    assert.equal(isEpfoCredit("PPF INTEREST CREDIT", 10_000_00), false);
    assert.equal(isEpfoCredit("EPFDATA SERVICES REFUND", 1_000_00), false, "EPF must stand alone or name a claim");
  });
});

function setup(epf: "terms" | "named" | "two" | "none") {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  const bank = createAccount(db, actor, {
    name: "ZZ Savings", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: rupees(10_000),
  }).id;
  let epfId: string | null = null;
  if (epf !== "none") {
    epfId = createAccount(db, actor, {
      name: epf === "terms" ? "ZZ Provident" : "ZZ EPF", kind: "tracking", subtype: "asset",
      openingDate: "2026-01-01", openingBalance: rupees(3_00_000),
    }).id;
    if (epf === "terms") {
      setDepositTerms(db, actor, epfId, {
        kind: "epf", principal: rupees(3_00_000), rateBp: 825, startDate: "2026-01-01", rateSource: "government",
      }, "2026-01-01");
    }
  }
  if (epf === "two") {
    createAccount(db, actor, {
      name: "ZZ Old Employer EPF", kind: "tracking", subtype: "asset",
      openingDate: "2026-01-01", openingBalance: rupees(50_000),
    });
  }
  // A PPF is not an EPF, whatever its terms say about provident funds.
  createAccount(db, actor, {
    name: "ZZ PPF", kind: "tracking", subtype: "asset", openingDate: "2026-01-01", openingBalance: rupees(1_00_000),
  });
  return { db, bank, epfId };
}

const CSV = "Date,Narration,Amount\n" +
  "10-11-2026,NEFT CR-SBIN0000001-EPFO-ZZ12345 FINAL SETTLEMENT,50000.00\n" +
  "11-11-2026,ZZ GROCER,-500.00\n";

const epfLegs = (db: DB, epf: string) => queryAll<{ amount: number }>(db,
  `SELECT amount FROM transactions WHERE account_id = ? AND deleted_at IS NULL AND transfer_pair_id IS NOT NULL`, epf);

describe("RATES-4 · imported, it is a proposed transfer from the EPF", () => {
  test("one EPF with terms: proposed in Review, said why, and approving moves the money out of it", async () => {
    const { db, bank, epfId } = setup("terms");
    assert.equal(epfAccountFor(db, "m-ravi", bank), epfId);
    const app = await startTestApp(db, { memberId: "m-ravi" });
    try {
      await app.post("/import", { account_id: bank, file_name: "bank.csv", csv: CSV });
      const rows = listStaged(db);
      const epfo = rows.find((r) => r.amount === 50_000_00)!;
      assert.equal(epfo.transfer_account_id, epfId, "proposed, not filed");
      assert.equal(rows.find((r) => r.amount === -500_00)!.transfer_account_id, null);

      const page = await (await app.get("/review")).text();
      assert.match(page, /data-epfo/);
      assert.ok(page.includes(`value="transfer:${epfId}" selected`), "the EPF is chosen in the list");

      const res = await app.post("/review/approve", { staged_id: epfo.id, category_id: `transfer:${epfId}` });
      assert.equal(res.status, 303);
      assert.deepEqual(epfLegs(db, epfId!).map((l) => l.amount), [-50_000_00]);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("one account named EPF, without terms, is proposed too", () => {
    const { db, bank, epfId } = setup("named");
    assert.equal(epfAccountFor(db, "m-ravi", bank), epfId);
  });

  test("no EPF, or two: nothing is guessed", async () => {
    for (const which of ["none", "two"] as const) {
      const { db, bank } = setup(which);
      assert.equal(epfAccountFor(db, "m-ravi", bank), null, which);
      const app = await startTestApp(db, { memberId: "m-ravi" });
      try {
        await app.post("/import", { account_id: bank, file_name: "bank.csv", csv: CSV });
        assert.ok(listStaged(db).every((r) => r.transfer_account_id === null), which);
      } finally {
        await app.close();
      }
    }
  });

  test("another member's private EPF is not proposed", () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    seedMember(db, "m-priya", "Priya");
    const bank = createAccount(db, actor, {
      name: "ZZ Savings", kind: "budget", subtype: "savings", openingDate: "2026-01-01",
    }).id;
    createAccount(db, { memberId: "m-priya", source: "ui" }, {
      name: "ZZ EPF", kind: "tracking", subtype: "asset", openingDate: "2026-01-01",
      holderMemberId: "m-priya", visibility: "private",
    });
    assert.equal(epfAccountFor(db, "m-ravi", bank), null);
  });
});
