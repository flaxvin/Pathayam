/**
 * EPF-2 · Member IDs across employers, UAN merger flags, the tax on PF
 * interest over the limit, and the withdrawal rules held back until notified.
 *
 * Threshold source: Income-tax Act, 2025, Schedule II, Sl. No. 4
 * (incometaxindia.gov.in/w/schedule-ii-9) and Rule 277 (/w/rule-277-1),
 * read 04-12-2026.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { undoEvent, queryEvents } from "../core/events.ts";
import { rupees } from "../core/money.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { createAccount } from "./accounts.ts";
import { createTransaction } from "./transactions.ts";
import { setDepositTerms } from "./deposits.ts";
import {
  addEpfMemberId, listEpfMemberIds, removeEpfMemberId, setEpfMemberIdTransferred, epfAccountFlags,
  uansNeedingMerger, excessContributions, pfTaxableInterest, setEpfSettings, getEpfSettings,
  withdrawalRulesInForce, EPF_WITHDRAWAL_PROPOSAL,
} from "./epf.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };

function epf(start = "2025-04-01", principal = 0) {
  const db = freshHousehold();
  const id = createAccount(db, ravi, {
    name: "Fictional EPF", kind: "tracking", subtype: "asset", openingDate: start, holderMemberId: RAVI,
  }).id;
  setDepositTerms(db, ravi, id, { kind: "epf", principal: rupees(principal), rateBp: 825, startDate: start }, start);
  return { db, id };
}

describe("EPF-2 · member IDs", () => {
  test("an EPF carries several member IDs, and an old one not transferred is flagged", () => {
    const { db, id } = epf();
    addEpfMemberId(db, ravi, id, {
      uan: "100200300400", memberId: "mhban0012345 0000012345", employer: "Old Fictional Ltd",
      joinedOn: "2019-06-01", leftOn: "2024-03-31",
    });
    addEpfMemberId(db, ravi, id, { uan: "100200300400", memberId: "KABLR0054321000009876", joinedOn: "2024-04-15" });
    const ids = listEpfMemberIds(db, id);
    assert.equal(ids.length, 2);
    assert.equal(ids[0]!.memberId, "MHBAN00123450000012345");
    const flags = epfAccountFlags(db, id);
    assert.equal(flags.length, 1);
    assert.equal(flags[0]!.kind, "not-transferred");
    setEpfMemberIdTransferred(db, ravi, ids[0]!.id, true);
    assert.equal(epfAccountFlags(db, id).length, 0);
  });

  test("two UANs are flagged as needing a merger", () => {
    const { db, id } = epf();
    addEpfMemberId(db, ravi, id, { uan: "100200300400", memberId: "MHBAN00123450000012345" });
    addEpfMemberId(db, ravi, id, { uan: "100200300499", memberId: "KABLR0054321000009876" });
    assert.ok(epfAccountFlags(db, id).some((f) => f.kind === "several-uans"));
    assert.deepEqual(uansNeedingMerger(db, RAVI), ["100200300400", "100200300499"]);
  });

  test("a UAN that is not 12 digits is refused", () => {
    const { db, id } = epf();
    assert.throws(() => addEpfMemberId(db, ravi, id, { uan: "12345", memberId: "MHBAN00123450000012345" }), /12 digits/);
  });

  test("passbook shares need the passbook's date", () => {
    const { db, id } = epf();
    assert.throws(
      () => addEpfMemberId(db, ravi, id, { memberId: "MHBAN00123450000012345", employeeShare: rupees(1_00_000) }),
      /date of the passbook/,
    );
    const m = addEpfMemberId(db, ravi, id, {
      memberId: "MHBAN00123450000012345", employeeShare: rupees(1_00_000), employerShare: rupees(30_000),
      pensionShare: rupees(70_000), sharesAsOf: "2026-03-31",
    });
    assert.equal(m.pensionShare, rupees(70_000));
  });

  test("a member ID on an account that is not an EPF is refused", () => {
    const db = freshHousehold();
    const id = createAccount(db, ravi, { name: "Fictional asset", kind: "tracking", subtype: "asset" }).id;
    assert.throws(() => addEpfMemberId(db, ravi, id, { memberId: "MHBAN00123450000012345" }), /not an EPF/);
  });

  test("removing one is undone from Activity", () => {
    const { db, id } = epf();
    const m = addEpfMemberId(db, ravi, id, { memberId: "MHBAN00123450000012345" });
    removeEpfMemberId(db, ravi, m.id);
    assert.equal(listEpfMemberIds(db, id).length, 0);
    const ev = queryEvents(db, { entity: "epf-member-id", action: "remove" })[0]!;
    undoEvent(db, ev.id, ravi);
    assert.equal(listEpfMemberIds(db, id).length, 1);
  });
});

describe("EPF-2 · interest on own contributions over the limit", () => {
  test("only the part of each year's contributions over ₹2,50,000 is in the taxable account", () => {
    const monthly = Array.from({ length: 12 }, (_, i) => ({
      date: `${i < 9 ? 2026 : 2027}-${String(((i + 3) % 12) + 1).padStart(2, "0")}-10`, amount: rupees(30_000),
    }));
    const excess = excessContributions(monthly, rupees(2_50_000));
    // 3,60,000 in the year: 1,10,000 over, from the ninth contribution on.
    assert.equal(excess.reduce((s, c) => s + c.amount, 0), rupees(1_10_000));
    assert.equal(excess[0]!.amount, rupees(20_000));
  });

  test("contributions before 01-04-2021 are never in it", () => {
    assert.deepEqual(excessContributions([{ date: "2021-03-31", amount: rupees(10_00_000) }], rupees(2_50_000)), []);
  });

  test("no estimate until the register is said to be the member's own share", () => {
    const { db, id } = epf();
    assert.equal(pfTaxableInterest(db, id, 2025, "2026-06-01"), null);
  });

  test("₹4,00,000 paid in on 10-04-2025: interest on ₹1,50,000 at 8.25% for 11 months is taxable", () => {
    const { db, id } = epf();
    createTransaction(db, ravi, { accountId: id, amount: rupees(4_00_000), date: "2025-04-10", memo: "Own contribution" });
    setEpfSettings(db, ravi, id, { registerOwnShare: true, noEmployerContribution: false });
    const e = pfTaxableInterest(db, id, 2025, "2026-06-01")!;
    assert.equal(e.contributed, rupees(4_00_000));
    assert.equal(e.overThreshold, rupees(1_50_000));
    // EPF earns on the balance each month opened with: May to March, 11 months.
    // 11,343.75, credited to the rupee (EPF-ROUND): 11,344.
    assert.equal(e.taxableInterest, rupees(11_344));
  });

  test("with no employer contributing the threshold is ₹5,00,000 and nothing is taxable here", () => {
    const { db, id } = epf();
    createTransaction(db, ravi, { accountId: id, amount: rupees(4_00_000), date: "2025-04-10", memo: "Own contribution" });
    setEpfSettings(db, ravi, id, { registerOwnShare: true, noEmployerContribution: true });
    assert.equal(getEpfSettings(db, id).noEmployerContribution, true);
    assert.equal(pfTaxableInterest(db, id, 2025, "2026-06-01")!.taxableInterest, 0);
  });
});

describe("EPF-2 · withdrawal rules are not presented until notified", () => {
  test("the 19-11-2026 proposal is not in force", () => {
    assert.equal(EPF_WITHDRAWAL_PROPOSAL.notifiedOn, null);
    assert.equal(withdrawalRulesInForce("2026-12-04"), false);
  });

  test("once a notification date is set, it is in force from that date", () => {
    const p = { ...EPF_WITHDRAWAL_PROPOSAL, notifiedOn: "2027-01-15" };
    assert.equal(withdrawalRulesInForce("2027-01-14", p), false);
    assert.equal(withdrawalRulesInForce("2027-01-15", p), true);
  });
});
