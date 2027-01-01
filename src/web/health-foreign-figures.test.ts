/**
 * T31-18 / W30-7 · Health lists rows that loan money, a chit prize, a
 * portfolio trade, a hand-valued asset or family lending wrote onto an account
 * kept in another currency, before those screens refused it.
 *
 * The screens refuse now (ENGINE-80, ENGINE-90..93), so the rows are written
 * here the way those screens wrote them: the rupee figure handed to the
 * dollar account as it stood.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execute, queryOne } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { rupees, type Paise } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction, createTransfer, updateTransaction } from "../domain/transactions.ts";
import { recordFxRate, createAssetAccount, findOrCreateInstrument, recordPurchase, listHoldings } from "../domain/assets.ts";
import { createLoan } from "../domain/loans.ts";
import { createFamilyLoan } from "../domain/family-loans.ts";
import { foreignFigureRows } from "../domain/foreign-figure-rows.ts";
import { price, units } from "../portfolio/holdings.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2026-01-01", source: "t" });
  const usd = createAccount(db, actor, {
    name: "ZZ dollar account", kind: "budget", subtype: "savings", currency: "USD",
    openingBalance: 20_000_00, openingDate: "2026-01-01",
  }).id;
  const inr = createAccount(db, actor, {
    name: "ZZ rupee account", kind: "budget", subtype: "savings",
    openingBalance: rupees(5_00_000), openingDate: "2026-01-01",
  }).id;
  return { db, usd, inr };
}

/** The five kinds, each written to `account` the way its screen used to. */
function writeAll(db: ReturnType<typeof freshDb>, account: string) {
  // A loan draw credited to the bank: linked from loan_disbursements.
  const loan = createLoan(db, actor, {
    lender: "ZZ Bank", loanType: "personal", sanctioned: rupees(1_00_000), sanctionDate: "2026-01-05",
    interestModel: "reducing", annualRatePct: 12, tenureMonths: 12,
  });
  const drawn = createTransaction(db, actor, {
    accountId: account, amount: rupees(1_00_000), date: "2026-01-05", memo: "Loan disbursement from ZZ Bank",
  });
  execute(
    db,
    `INSERT INTO loan_disbursements (id,loan_id,date,amount,destination,destination_account_id,transaction_id,created_at)
     VALUES ('ld1',?,?,?,'budget-account',?,?,?)`,
    loan.id, "2026-01-05", rupees(1_00_000), account, drawn.id, nowIST(),
  );
  // An instalment: linked from loan_payments.
  const paid = createTransaction(db, actor, {
    accountId: account, amount: -rupees(8_884) as Paise, date: "2026-02-05", memo: "ZZ Bank instalment",
  });
  execute(
    db,
    `INSERT INTO loan_payments (id,loan_id,date,amount,principal,interest,kind,transaction_id,created_at)
     VALUES ('lp1',?,?,?,?,?,'instalment',?,?)`,
    loan.id, "2026-02-05", rupees(8_884), rupees(7_884), rupees(1_000), paid.id, nowIST(),
  );
  // A chit prize.
  createTransaction(db, actor, { accountId: account, amount: rupees(3_98_500), date: "2026-03-01", memo: "Chit prize: ZZ chit, month 4" });
  // A purchase's cash leg: linked from the lot.
  const demat = createAssetAccount(db, actor, { name: "ZZ Demat", subtype: "investment" }).id;
  const fund = findOrCreateInstrument(db, actor, { name: "ZZ Fund", kind: "mutual-fund" }).id;
  recordPurchase(db, actor, { accountId: demat, instrumentId: fund, tradeDate: "2026-03-05", price: price(100), units: units(100) });
  const bought = createTransaction(db, actor, { accountId: account, amount: -rupees(10_000) as Paise, date: "2026-03-05", memo: "Bought 100.000 units" });
  execute(db, `UPDATE lots SET transaction_id = ? WHERE holding_id = ?`, bought.id, listHoldings(db, demat)[0]!.id);
  // A hand-valued asset paid for.
  createAssetAccount(db, actor, { name: "ZZ Plot", subtype: "physical" });
  createTransaction(db, actor, { accountId: account, amount: -rupees(10_00_000) as Paise, date: "2026-03-10", memo: "Bought ZZ Plot" });
  // Money lent to family.
  const lent = createFamilyLoan(db, actor, { counterparty: "ZZ Cousin", direction: "lent" });
  createTransfer(db, actor, {
    fromAccountId: account, toAccountId: lent.account_id, amount: rupees(50_000), date: "2026-03-15",
    managedBy: "family-loans", memo: "Paid to ZZ Cousin",
  });
  return { paid: paid.id };
}

describe("T31-18 / W30-7 · rows written onto an account in another currency", () => {
  test("each of the five kinds on a dollar account is found; the same on a rupee account is not", () => {
    const { db, usd, inr } = setup();
    writeAll(db, usd);
    const found = foreignFigureRows(db, "m");
    assert.deepEqual(
      found.rows.map((r) => [r.kind, r.date, r.native]),
      [
        ["loan", "2026-01-05", rupees(1_00_000)],
        ["loan", "2026-02-05", -rupees(8_884)],
        ["chit-prize", "2026-03-01", rupees(3_98_500)],
        ["portfolio", "2026-03-05", -rupees(10_000)],
        ["asset", "2026-03-10", -rupees(10_00_000)],
        ["family-loan", "2026-03-15", -rupees(50_000)],
      ],
    );
    assert.ok(found.rows.every((r) => r.currency === "USD" && r.figureCurrency === "INR"));

    const other = setup();
    writeAll(other.db, other.inr);
    assert.deepEqual(foreignFigureRows(other.db, "m"), { rows: [], edited: 0 });
    void inr;
  });

  test("Health lists them, changes nothing, and a corrected row leaves the list", async () => {
    const { db, usd } = setup();
    const { paid } = writeAll(db, usd);
    const before = queryOne<{ s: number }>(db, `SELECT SUM(COALESCE(native_amount,0)) AS s FROM transactions`)!.s;
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const page = await (await app.get("/health")).text();
      assert.match(page, /Amounts written to an account in another currency/);
      assert.match(page, /6 rows were written before this was refused/);
      assert.match(page, /05-01-2026, ZZ dollar account: \$100,000 \(loan money/);
      assert.match(page, /01-03-2026, ZZ dollar account: \$398,500 \(a chit prize/);
      assert.match(page, /Needs attention/);
      assert.equal(queryOne<{ s: number }>(db, `SELECT SUM(COALESCE(native_amount,0)) AS s FROM transactions`)!.s, before, "read-only");

      // The prize corrected to what the bank really credited: $4,688.24.
      await new Promise((r) => setTimeout(r, 5));
      const prize = queryOne<{ id: string }>(db, `SELECT id FROM transactions WHERE memo LIKE 'Chit prize%'`)!.id;
      updateTransaction(db, actor, prize, { amount: 4_688_24 as Paise });
      void paid;
      const after = await (await app.get("/health")).text();
      assert.match(after, /5 rows were written/);
      assert.match(after, /1 more was edited since and is taken as corrected/);
    } finally { await app.close(); }
  });

  test("with nothing to list the line reads None, and Health is not marked", async () => {
    const { db } = setup();
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const page = await (await app.get("/health")).text();
      assert.match(page, /Amounts written to an account in another currency<\/strong>\s*<div class="faint">None\.<\/div>/);
    } finally { await app.close(); }
  });
});
