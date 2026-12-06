/**
 * EPF-2 and NRI-1/2 · The routes: member IDs on an EPF's page, an account's
 * NRE/NRO/FCNR tag, the residence screen, and the tax page's residence card.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import { addDays, todayIST, fiscalYearOf } from "../core/dates.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction } from "../domain/transactions.ts";
import { setDepositTerms } from "../domain/deposits.ts";
import { listEpfMemberIds } from "../domain/epf.ts";
import { residenceTagOf } from "../domain/nri-accounts.ts";
import { listStays, getResidencyProfile } from "../domain/residency.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { startTestApp } from "./harness.test-data.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };

function household() {
  const db = freshHousehold();
  const epf = createAccount(db, ravi, {
    name: "Fictional EPF", kind: "tracking", subtype: "asset", holderMemberId: RAVI, openingDate: "2025-04-01",
  }).id;
  setDepositTerms(db, ravi, epf, { kind: "epf", principal: rupees(1_00_000), rateBp: 825, startDate: "2025-04-01" }, "2025-04-01");
  const nre = createAccount(db, ravi, { name: "Fictional NRE", kind: "budget", subtype: "savings", holderMemberId: RAVI }).id;
  return { db, epf, nre };
}

describe("EPF-2 · member IDs from the account page", () => {
  test("adding one, marking it transferred, and the flag in between", async () => {
    const { db, epf } = household();
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      const page = await (await app.get(`/accounts/${epf}`)).text();
      assert.match(page, /Member IDs/);
      const r = await app.post(`/accounts/${epf}/deposit/epf-ids`, {
        member_id: "MHBAN00123450000012345", uan: "100200300400", employer: "Old Fictional Ltd",
        joined: "01-06-2019", left: "31-03-2024", employee_share: "120000", employer_share: "40000",
        pension_share: "60000", shares_as_of: "31-03-2024",
      });
      assert.equal(r.status, 303);
      const [m] = listEpfMemberIds(db, epf);
      assert.equal(m!.employeeShare, rupees(1_20_000));
      assert.match(await (await app.get(`/accounts/${epf}`)).text(), /has not been transferred/);
      await app.post(`/accounts/${epf}/deposit/epf-ids/${m!.id}/transferred`, { transferred: "1" });
      assert.equal(listEpfMemberIds(db, epf)[0]!.transferred, true);
    } finally {
      await app.close();
    }
  });

  test("a member ID cannot be changed through another account's path", async () => {
    const { db, epf } = household();
    const other = createAccount(db, ravi, { name: "Another asset", kind: "tracking", subtype: "asset" }).id;
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      await app.post(`/accounts/${epf}/deposit/epf-ids`, { member_id: "MHBAN00123450000012345" });
      const [m] = listEpfMemberIds(db, epf);
      const r = await app.post(`/accounts/${other}/deposit/epf-ids/${m!.id}/delete`, {});
      assert.equal(r.status, 404);
      assert.equal(listEpfMemberIds(db, epf).length, 1);
    } finally {
      await app.close();
    }
  });
});

describe("NRI-1/2 · tags, the residence screen and the tax page", () => {
  test("a non-resident's NRE interest is exempt and their estimate loses the 87A rebate", async () => {
    const { db, nre } = household();
    const fy = fiscalYearOf(todayIST());
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      await app.post(`/accounts/${nre}/residence`, { tag: "nre" });
      assert.equal(residenceTagOf(db, nre), "nre");
      createTransaction(db, ravi, { accountId: nre, amount: rupees(8_00_000), date: todayIST(), memo: "Salary credit" });
      createTransaction(db, ravi, { accountId: nre, amount: rupees(15_000), date: todayIST(), memo: "Interest" });

      const before = (await (await app.get(`/tax?fy=${fy}`)).text()).replace(/\s+/g, " ");
      assert.match(before, /count your days in India/);

      await app.post("/tax/residence", {
        before_log: "abroad", citizen: "1", citizen_or_pio: "1", visiting: "1", taxed_elsewhere: "1",
        fema_outside_india: "1",
      });
      assert.equal(getResidencyProfile(db, RAVI)!.visiting, true);
      await app.post("/tax/residence/stays", { arrived: addDays(todayIST(), -2), left: "" });
      assert.equal(listStays(db, RAVI).length, 1);

      const page = (await (await app.get(`/tax?fy=${fy}`)).text()).replace(/\s+/g, " ");
      assert.match(page, /Non-resident/);
      assert.match(page, /Exempt/);
      assert.match(page, /left out of the ledger's starting figure/);

      const residence = (await (await app.get("/tax/residence")).text()).replace(/\s+/g, " ");
      assert.match(residence, /Days in India/);
      assert.match(residence, /s6\(4\)/);
    } finally {
      await app.close();
    }
  });

  test("TD6-P5b · the tax year of leaving for a job is asked, saved and shown; a year to come is not taken", async () => {
    const { db } = household();
    const fy = fiscalYearOf(todayIST());
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      assert.match(await (await app.get("/tax/residence")).text(), /name="left_for_job_fy"/);
      await app.post("/tax/residence", {
        before_log: "india", citizen: "1", citizen_or_pio: "1", employment_abroad: "1", taxed_elsewhere: "1",
        left_for_job_fy: String(fy - 1),
      });
      assert.equal(getResidencyProfile(db, RAVI)!.leftForJobFy, fy - 1);
      assert.match(await (await app.get("/tax/residence")).text(), new RegExp(`value="${fy - 1}" selected`));
      await app.post("/tax/residence", {
        before_log: "india", citizen: "1", citizen_or_pio: "1", employment_abroad: "1", taxed_elsewhere: "1",
        left_for_job_fy: String(fy + 1),
      });
      assert.equal(getResidencyProfile(db, RAVI)!.leftForJobFy, null);
    } finally {
      await app.close();
    }
  });

  test("another member sees none of Ravi's stays", async () => {
    const { db } = household();
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      await app.post("/tax/residence/stays", { arrived: "01-05-2026", left: "10-05-2026" });
    } finally {
      await app.close();
    }
    const priya = await startTestApp(db, { memberId: PRIYA });
    try {
      const page = await (await priya.get("/tax/residence")).text();
      assert.doesNotMatch(page, /10-05-2026/);
      const [s] = listStays(db, RAVI);
      const r = await priya.post(`/tax/residence/stays/${s!.id}/delete`, {});
      assert.notEqual(r.status, 303);
      assert.equal(listStays(db, RAVI).length, 1);
    } finally {
      await priya.close();
    }
  });

  test("with the tax module off, an account cannot be tagged", async () => {
    const { db, nre } = household();
    const app = await startTestApp(db, { memberId: RAVI, config: { features: { tax: false } } });
    try {
      const r = await app.post(`/accounts/${nre}/residence`, { tag: "nre" });
      assert.equal(r.status, 404);
      assert.doesNotMatch(await (await app.get(`/accounts/${nre}`)).text(), /Held as/);
    } finally {
      await app.close();
    }
  });
});
