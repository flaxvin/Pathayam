/**
 * NRI-1 · NRE, NRO and FCNR tags and how their interest is treated.
 *
 * Sources (read 04-12-2026): Income-tax Act, 2025, Schedule IV, Sl. Nos. 1
 * and 14 (incometaxindia.gov.in/w/schedule-iv-4); Income-tax Act, 1961,
 * s10(4)(ii) and s10(15)(iv)(fa) (/w/section-10-65); TDS rates for tax year
 * 2026-27 (/w/tds-rates).
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { undoEvent, queryEvents } from "../core/events.ts";
import { rupees } from "../core/money.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { createAccount } from "./accounts.ts";
import { createTransaction } from "./transactions.ts";
import { setDepositTerms } from "./deposits.ts";
import { DEFAULT_PROFILE } from "./residency.ts";
import { setResidenceTag, residenceTagOf, taggedInterest, treatmentOf } from "./nri-accounts.ts";
import { eventVisibility } from "./event-visibility.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };
const abroad = { ...DEFAULT_PROFILE, femaOutsideIndia: true, visiting: true, beforeLog: "abroad" as const };

describe("NRI-1 · how the interest is treated", () => {
  test("NRE is exempt for a person resident outside India under FEMA, taxable otherwise", () => {
    assert.equal(treatmentOf("nre", "non-resident", abroad, 2026).treatment, "exempt");
    assert.match(treatmentOf("nre", "non-resident", abroad, 2026).why, /Schedule IV, Sl\. No\. 1/);
    assert.match(treatmentOf("nre", "non-resident", abroad, 2025).why, /10\(4\)\(ii\)/);
    assert.equal(treatmentOf("nre", "resident", { ...abroad, femaOutsideIndia: false }, 2026).treatment, "taxable");
  });

  test("FCNR is exempt for a non-resident and an RNOR, taxable for a resident", () => {
    assert.equal(treatmentOf("fcnr", "non-resident", abroad, 2026).treatment, "exempt");
    assert.equal(treatmentOf("fcnr", "rnor", abroad, 2026).treatment, "exempt");
    assert.equal(treatmentOf("fcnr", "resident", abroad, 2026).treatment, "taxable");
  });

  test("NRO is taxable, with the TDS noted", () => {
    const t = treatmentOf("nro", "non-resident", abroad, 2026);
    assert.equal(t.treatment, "taxable");
    assert.match(t.why, /30%/);
  });

  test("with no residence given, everything is taxable", () => {
    assert.equal(treatmentOf("fcnr", null, null, 2026).treatment, "taxable");
    assert.equal(treatmentOf("nre", null, null, 2026).treatment, "taxable");
  });
});

describe("NRI-1 · tags and the year's interest", () => {
  test("interest credited to an NRE savings account in the year is found and exempt", () => {
    const db = freshHousehold();
    const id = createAccount(db, ravi, { name: "Fictional NRE", kind: "budget", subtype: "savings", holderMemberId: RAVI }).id;
    setResidenceTag(db, ravi, id, "nre");
    createTransaction(db, ravi, { accountId: id, amount: rupees(12_000), date: "2026-06-30", memo: "Int.Pd: interest credit" });
    createTransaction(db, ravi, { accountId: id, amount: rupees(5_00_000), date: "2026-07-01", memo: "Inward remittance" });
    const [row] = taggedInterest(db, RAVI, 2026, { status: "non-resident", profile: abroad }, "2026-12-04");
    assert.equal(row!.interest, rupees(12_000));
    assert.equal(row!.treatment, "exempt");
    assert.equal(row!.inLedgerIncome, true);
  });

  test("an FCNR deposit's accrued interest is found from its terms", () => {
    const db = freshHousehold();
    const id = createAccount(db, ravi, {
      name: "Fictional FCNR", kind: "tracking", subtype: "fixed-deposit", holderMemberId: RAVI, openingDate: "2026-04-01",
    }).id;
    setDepositTerms(db, ravi, id, {
      kind: "fd", principal: rupees(10_00_000), rateBp: 500, startDate: "2026-04-01", compounding: "yearly",
      maturityDate: "2028-04-01",
    }, "2026-04-01");
    setResidenceTag(db, ravi, id, "fcnr");
    const [row] = taggedInterest(db, RAVI, 2026, { status: "rnor", profile: abroad }, "2027-04-10");
    assert.ok(row!.interest > rupees(49_000) && row!.interest < rupees(51_000));
    assert.equal(row!.inLedgerIncome, false);
    assert.equal(row!.treatment, "exempt");
  });

  test("a credit card cannot be tagged, and a tag is undone from Activity", () => {
    const db = freshHousehold();
    const card = createAccount(db, ravi, { name: "Fictional Card", kind: "credit", subtype: "credit-card" }).id;
    assert.throws(() => setResidenceTag(db, ravi, card, "nre"), /bank account or a deposit/);
    const id = createAccount(db, ravi, { name: "Fictional NRO", kind: "budget", subtype: "savings" }).id;
    setResidenceTag(db, ravi, id, "nro");
    const ev = queryEvents(db, { entity: "account-residence" })[0]!;
    undoEvent(db, ev.id, ravi);
    assert.equal(residenceTagOf(db, id), null);
  });

  test("a private account's tag is not in another member's activity or their interest", () => {
    const db = freshHousehold();
    const id = createAccount(db, ravi, {
      name: "Zzyzx Private NRE", kind: "tracking", subtype: "fixed-deposit", holderMemberId: RAVI, visibility: "private",
    }).id;
    setResidenceTag(db, ravi, id, "nre");
    const ev = queryEvents(db, { entity: "account-residence" })[0]!;
    assert.equal(eventVisibility(db, PRIYA)(ev), false);
    assert.equal(eventVisibility(db, RAVI)(ev), true);
    assert.deepEqual(taggedInterest(db, PRIYA, 2026, { status: null, profile: null }, "2026-12-04"), []);
  });
});
