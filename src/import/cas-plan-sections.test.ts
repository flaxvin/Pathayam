import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { undoEvent, queryEvents } from "../core/events.ts";
import { rupees } from "../core/money.ts";
import { queryAll } from "../db/db.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { createAssetAccount, recordValuation } from "../domain/assets.ts";
import { netWorthStatement } from "../domain/networth.ts";
import { getNpsAccount, latestNpsSnapshot } from "../domain/nps.ts";
import { parseCasText } from "./cas.ts";
import { planCasImport, applyCasPlan, bankKey } from "./cas-plan.ts";

/*
 * CAS-NPS / CAS-DEP · What importing the NPS and deposit sections does, and
 * above all that nothing is counted twice. Every name and figure is invented.
 */

const ravi: Actor = { memberId: RAVI, source: "ui" };
const ASOF = "2027-01-31";

const NPS = (asOn: string, g: string, e2: string) => [
  "NPS-SP : KFIN                PRAN ID : 110099887766",
  `HOLDING STATEMENT AS ON ${asOn}`,
  `ALPHA PENSION FUND SCHEME G - TIER I      ${g}     20.0000`,
  `BETA PENSION FUND SCHEME E - TIER II      ${e2}     50.0000`,
].join("\n");

const DEPOSITS = [
  "BANK DEPOSITS AS ON 31-01-2027",
  "Bank                 Account No.        Type              Balance",
  "HDFC Bank Ltd        XXXXXXXX4321       Savings           52,310.00",
  "Fictional Bank       XXXXXX9876         Fixed Deposit     2,00,000.00",
  "Fictional Bank       XXXXXX5555         Recurring Deposit 24,000.00",
].join("\n");

function household() {
  const db = freshHousehold();
  // From a bank statement import: the same savings account the CAS lists.
  const hdfc = createAccount(db, ravi, {
    name: "Salary", kind: "budget", subtype: "savings", institution: "HDFC Bank", last4: "4321",
    openingDate: "2026-01-01", openingBalance: rupees(52_310),
  }).id;
  return { db, hdfc };
}

describe("CAS-DEP · deposits are matched by bank and last four digits", () => {
  test("bank names in two spellings are the same bank", () => {
    assert.equal(bankKey("HDFC BANK LTD"), bankKey("HDFC Bank"));
    assert.equal(bankKey("Fictional Bank Limited"), bankKey("The Fictional Bank"));
    assert.notEqual(bankKey("Fictional Bank"), bankKey("Other Bank"));
  });

  test("an account already here is not added, and net worth does not move", () => {
    const { db, hdfc } = household();
    const before = netWorthStatement(db, ASOF).netWorth;
    const plan = planCasImport(db, parseCasText(DEPOSITS), null, RAVI);
    const [sb, fd, rd] = plan.deposits!;
    assert.equal(sb!.action, "none");
    assert.equal(sb!.accountId, hdfc);
    assert.equal(fd!.action, "create");
    assert.equal(rd!.action, "create");

    applyCasPlan(db, ravi, plan, [], { deposits: [0, 1, 2] });
    assert.equal(netWorthStatement(db, ASOF).netWorth, before + rupees(2_24_000),
      "the FD and RD are added; the savings account is not counted a second time");

    // The next month's CAS lists the same three: nothing is added again. The
    // two it added are valued at the new balance, which replaces the old.
    const again = planCasImport(db, parseCasText(DEPOSITS.replace(/2027-01-31|31-01-2027/g, "28-02-2027")), null, RAVI);
    assert.deepEqual(again.deposits!.map((d) => d.action), ["none", "revalue", "revalue"]);
    applyCasPlan(db, ravi, again, [], { deposits: [0, 1, 2] });
    assert.equal(netWorthStatement(db, "2027-02-28").netWorth, before + rupees(2_24_000));
  });

  test("a hand-valued deposit already here is revalued, not duplicated", () => {
    const { db } = household();
    const fd = createAccount(db, ravi, {
      name: "Fictional FD", kind: "tracking", subtype: "fixed-deposit", institution: "Fictional Bank",
      last4: "9876", openingDate: "2026-01-01", openingBalance: rupees(1_90_000),
    }).id;
    recordValuation(db, ravi, { accountId: fd, value: rupees(1_95_000), asOf: "2026-12-31" });
    const plan = planCasImport(db, parseCasText(DEPOSITS), null, RAVI);
    assert.equal(plan.deposits![1]!.action, "revalue");
    applyCasPlan(db, ravi, plan, [], { deposits: [1] });
    const line = netWorthStatement(db, ASOF).assetGroups.flatMap((g) => g.lines).find((l) => l.accountId === fd);
    assert.equal(line?.value, rupees(2_00_000));
  });

  test("somebody else's private account still stops a second copy, without naming it", () => {
    const { db } = household();
    createAccount(db, { memberId: PRIYA, source: "ui" }, {
      name: "Priya's FD", kind: "tracking", subtype: "fixed-deposit", institution: "Fictional Bank",
      last4: "9876", openingDate: "2026-01-01", openingBalance: rupees(2_00_000),
      holderMemberId: PRIYA, visibility: "private",
    });
    const fd = planCasImport(db, parseCasText(DEPOSITS), null, RAVI).deposits![1]!;
    assert.equal(fd.action, "none");
    assert.equal(fd.accountName, null);
    assert.ok(!fd.note.includes("Priya"));
  });
});

describe("CAS-NPS · one PRAN, several schemes, one account", () => {
  test("a new PRAN makes one retirement account holding both tiers", () => {
    const { db } = household();
    const plan = planCasImport(db, parseCasText(NPS("31-12-2026", "10,000.0000", "1,000.0000")), null, RAVI);
    assert.equal(plan.nps![0]!.status, "new");
    const result = applyCasPlan(db, ravi, plan, [], { nps: [0] });
    assert.equal(result.npsSchemes, 2);

    const [account] = queryAll<{ id: string; subtype: string; name: string }>(
      db, `SELECT a.id, a.subtype, a.name FROM accounts a JOIN nps_accounts n ON n.account_id = a.id`,
    );
    assert.equal(account!.subtype, "retirement");
    assert.equal(account!.name, "NPS · PRAN ending 7766");
    assert.deepEqual(getNpsAccount(db, account!.id), {
      accountId: account!.id, pranLast4: "7766", cra: "KFIN", sector: "non-government",
    });
    const snap = latestNpsSnapshot(db, account!.id, ASOF)!;
    assert.equal(snap.tierI, rupees(2_00_000));
    assert.equal(snap.tierII, rupees(50_000));
    const line = netWorthStatement(db, ASOF).assetGroups.flatMap((g) => g.lines).find((l) => l.accountId === account!.id);
    assert.equal(line?.value, rupees(2_50_000));
  });

  test("the next statement updates the same account; the same one again is already held", () => {
    const { db } = household();
    applyCasPlan(db, ravi, planCasImport(db, parseCasText(NPS("31-12-2026", "10,000.0000", "1,000.0000")), null, RAVI), [], { nps: [0] });
    const next = planCasImport(db, parseCasText(NPS("31-01-2027", "11,000.0000", "1,000.0000")), null, RAVI);
    assert.equal(next.nps![0]!.status, "update");
    applyCasPlan(db, ravi, next, [], { nps: [0] });
    assert.equal(queryAll(db, `SELECT 1 FROM nps_accounts`).length, 1);
    const same = planCasImport(db, parseCasText(NPS("31-01-2027", "11,000.0000", "1,000.0000")), null, RAVI);
    assert.equal(same.nps![0]!.status, "already-held");
    const id = queryAll<{ account_id: string }>(db, `SELECT account_id FROM nps_accounts`)[0]!.account_id;
    assert.equal(latestNpsSnapshot(db, id, "2026-12-31")!.tierI, rupees(2_00_000));
    assert.equal(latestNpsSnapshot(db, id, ASOF)!.tierI, rupees(2_20_000));
  });

  test("an NPS balance typed in by hand is filled, not doubled", () => {
    const { db } = household();
    const mine = createAssetAccount(db, ravi, {
      name: "My NPS", subtype: "retirement", openingValue: rupees(2_00_000), asOf: "2026-06-30",
    }).id;
    const plan = planCasImport(db, parseCasText(NPS("31-12-2026", "10,000.0000", "1,000.0000")), null, RAVI);
    assert.equal(plan.nps![0]!.status, "update");
    assert.equal(plan.nps![0]!.accountId, mine);
    applyCasPlan(db, ravi, plan, [], { nps: [0] });
    assert.equal(queryAll(db, `SELECT 1 FROM accounts WHERE subtype = 'retirement'`).length, 1);
    assert.equal(getNpsAccount(db, mine)?.pranLast4, "7766");
  });

  test("undoing the schemes takes their valuation with them", () => {
    const { db } = household();
    const mine = createAssetAccount(db, ravi, { name: "My NPS", subtype: "retirement" }).id;
    applyCasPlan(db, ravi, planCasImport(db, parseCasText(NPS("31-12-2026", "10,000.0000", "1,000.0000")), null, RAVI), [], { nps: [0] });
    const event = queryEvents(db, { entity: "nps" }).find((e) => e.action === "schemes")!;
    undoEvent(db, event.id, ravi);
    assert.equal(latestNpsSnapshot(db, mine, ASOF), null);
    assert.equal(queryAll(db, `SELECT 1 FROM asset_valuations WHERE account_id = ?`, mine).length, 0);
  });

  test("the event log never carries the PRAN", () => {
    const { db } = household();
    applyCasPlan(db, ravi, planCasImport(db, parseCasText(NPS("31-12-2026", "10,000.0000", "1,000.0000")), null, RAVI), [], { nps: [0] });
    assert.ok(!JSON.stringify(queryAll(db, `SELECT * FROM events`)).includes("110099887766"));
  });
});

describe("td 03-12 · confirming two reviews of one CAS adds its NPS and deposits once", () => {
  test("two plans made before either is confirmed do not double the FD, RD or NPS", () => {
    const { db } = household();
    const text = `${NPS("31-01-2027", "100.0000", "10.0000")}\n${DEPOSITS}`;
    const before = netWorthStatement(db, ASOF).netWorth;
    // Two tabs, or a re-upload while the first seemed to hang.
    const first = planCasImport(db, parseCasText(text), null, RAVI);
    const second = planCasImport(db, parseCasText(text), null, RAVI);
    applyCasPlan(db, ravi, first, [], { nps: [0], deposits: [0, 1, 2] });
    const once = netWorthStatement(db, ASOF).netWorth;
    assert.equal(once, before + rupees(2_24_000) + rupees(2_500));
    applyCasPlan(db, ravi, second, [], { nps: [0], deposits: [0, 1, 2] });
    assert.equal(netWorthStatement(db, ASOF).netWorth, once, "the second confirmation adds nothing");
    assert.equal(queryAll(db, `SELECT 1 FROM nps_accounts`).length, 1);
  });
});
