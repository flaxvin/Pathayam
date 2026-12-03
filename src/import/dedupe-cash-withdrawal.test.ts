/**
 * UI-8 · The bank's "ATM WDL KOCHI MG ROAD ₹5,000" (30-11) was offered in
 * Review as the twin of a ₹5,000 typed by hand as a transfer from SBI to the
 * SBI RD (02-12): "You entered ₹5,000 by hand on 02-12-2026". Merging the
 * pair dropped the withdrawal. A cash withdrawal is now matched against a
 * transfer only when the transfer went to a cash account, and a transfer that
 * is offered says it was a transfer and to where.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryOne } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { rupees } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransfer } from "../domain/transactions.ts";
import { parseStatement } from "./csv.ts";
import { ingest } from "./pipeline.ts";
import { findDuplicate, isCashWithdrawal, type Candidate, type Incoming } from "./dedupe.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";

const actor: Actor = { memberId: RAVI, source: "ui" };

function household() {
  const db = freshHousehold();
  const sbi = createAccount(db, actor, {
    name: "SBI", kind: "budget", subtype: "savings", openingDate: "2026-11-01", openingBalance: rupees(50_000),
  }).id;
  const rd = createAccount(db, actor, { name: "SBI RD", kind: "budget", subtype: "savings", openingDate: "2026-11-01" }).id;
  const cash = createAccount(db, actor, { name: "Cash", kind: "budget", subtype: "cash", openingDate: "2026-11-01" }).id;
  const imp = (csv: string) => {
    const { result } = parseStatement(csv);
    ingest(db, actor, {
      accountId: sbi, source: "csv", adapter: "csv", fileName: "sbi.csv",
      records: result.records, errors: result.errors, rowsRead: result.rowsRead,
    });
  };
  const staged = (narration: string) => queryOne<{ duplicate_of_id: string | null }>(
    db, `SELECT duplicate_of_id FROM staged_transactions WHERE raw_narration LIKE ?`, `%${narration}%`,
  );
  return { db, sbi, rd, cash, imp, staged };
}

describe("UI-8 · a cash withdrawal and a transfer typed by hand", () => {
  test("an ATM withdrawal is not offered as the twin of a transfer to a deposit", () => {
    const { db, sbi, rd, imp, staged } = household();
    createTransfer(db, actor, { fromAccountId: sbi, toAccountId: rd, amount: rupees(5_000), date: "2026-12-02" });
    imp("Date,Narration,Amount\n30-11-2026,ATM WDL KOCHI MG ROAD,-5000.00");
    assert.equal(staged("ATM WDL")?.duplicate_of_id, null);
  });

  test("it still is for a withdrawal typed as a transfer into Cash", () => {
    const { db, sbi, cash, imp, staged } = household();
    const [out] = createTransfer(db, actor, { fromAccountId: sbi, toAccountId: cash, amount: rupees(5_000), date: "2026-12-02" });
    imp("Date,Narration,Amount\n30-11-2026,ATM WDL KOCHI MG ROAD,-5000.00");
    assert.equal(staged("ATM WDL")?.duplicate_of_id, out.id);
  });

  test("the bank's own line for the RD transfer is offered, and the note says it was a transfer", () => {
    const { db, sbi, rd, imp } = household();
    const [out] = createTransfer(db, actor, { fromAccountId: sbi, toAccountId: rd, amount: rupees(5_000), date: "2026-12-02" });
    imp("Date,Narration,Amount\n02-12-2026,TO RD A/C 00001234,-5000.00");
    const row = queryOne<{ duplicate_of_id: string | null; duplicate_reason: string | null }>(
      db, `SELECT duplicate_of_id, duplicate_reason FROM staged_transactions`,
    );
    assert.equal(row?.duplicate_of_id, out.id);
    assert.match(row?.duplicate_reason ?? "", /^You entered a ₹5,000 transfer to SBI RD by hand on 02-12-2026/);
  });
});

test("withdrawals are recognised by the bank's usual words", () => {
  for (const n of ["ATM WDL KOCHI MG ROAD", "NWD-4321-KOCHI", "CASH WITHDRAWAL SELF", "ATW/123/KOCHI"]) {
    assert.ok(isCashWithdrawal(n), n);
  }
  for (const n of ["UPI/SWIGGY", "TO RD A/C 1234", "NEFT ATMAJ TRADERS", null]) {
    assert.ok(!isCashWithdrawal(n), String(n));
  }
});

test("a transfer to a private account is named as another account", () => {
  const manual: Candidate = {
    id: "t1", accountId: "a1", date: "2026-12-02", amount: -500000, payee: null,
    reference: null, source: "manual", sourceId: null, transferPeer: { name: null, cash: false },
  };
  const incoming: Incoming = {
    accountId: "a1", date: "2026-12-02", amount: -500000, payee: "TO RD", reference: null,
    source: "csv", sourceId: "x", narration: "TO RD A/C",
  };
  assert.match(findDuplicate(incoming, [manual])!.reason, /a ₹5,000 transfer to another account/);
});
