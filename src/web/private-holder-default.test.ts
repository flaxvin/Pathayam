/**
 * UI-13 · "Private to me" picked with "Whose is it" left at "The household's,
 * jointly" was refused with "Private to whom?…", though the choice already
 * names the person: whoever is picking it. A new loan or asset made that way
 * is now private to the member adding it, and the other member does not see
 * it. Naming somebody else as holder of a private one is still refused.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { rupees, type Paise } from "../core/money.ts";
import { todayIST } from "../core/dates.ts";
import type { Actor } from "../core/events.ts";
import { createAccount, getAccount } from "../domain/accounts.ts";
import { listAssetAccounts } from "../domain/assets.ts";
import { listLoans } from "../domain/loans.ts";

const RAVI = "m-ravi";
const PRIYA = "m-priya";

test("Private with the holder left at jointly makes it the adder's own", async () => {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  seedMember(db, PRIYA, "Priya");
  const priya: Actor = { memberId: PRIYA, source: "ui" };
  const sbi = createAccount(db, priya, {
    name: "SBI Savings", kind: "budget", subtype: "savings",
    openingDate: "2026-01-01", openingBalance: rupees(3_00_000) as Paise,
  }).id;

  const asPriya = await startTestApp(db, { memberId: PRIYA });
  const asRavi = await startTestApp(db, { memberId: RAVI });
  try {
    const loan = await asPriya.post("/loans/new", {
      lender: "Fictional Auto Finance", nickname: "Hatchback", loan_type: "car",
      sanctioned: "600000", sanction_date: todayIST(), annual_rate: "9", tenure_months: "60",
      current_outstanding: "600000", repayment_account_id: sbi,
      holder_member_id: "", visibility: "private",
    });
    assert.equal(loan.status, 303, await loan.text());
    const made = listLoans(db)[0]!;
    assert.equal(getAccount(db, made.account_id)!.holder_member_id, PRIYA);
    assert.equal(getAccount(db, made.account_id)!.visibility, "private");
    assert.doesNotMatch(await (await asRavi.get("/loans")).text(), /Hatchback/);

    const asset = await asPriya.post("/portfolio/asset/new", {
      name: "Gold bangles", subtype: "commodity", value: "50000",
      holder_member_id: "", visibility: "private",
    });
    assert.equal(asset.status, 303, await asset.text());
    const bangles = listAssetAccounts(db).find((a) => a.name === "Gold bangles")!;
    assert.equal(getAccount(db, bangles.id)!.holder_member_id, PRIYA);

    // Somebody else named as the holder of a private one is still refused.
    const foreign = await asPriya.post("/portfolio/asset/new", {
      name: "Ravi's watch", subtype: "commodity", value: "5000",
      holder_member_id: RAVI, visibility: "private",
    });
    assert.equal(foreign.status, 422);
    assert.deepEqual(asPriya.failures, []);
  } finally {
    await asPriya.close();
    await asRavi.close();
  }
});
