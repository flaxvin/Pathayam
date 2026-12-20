/**
 * PRIV-64 (weekly 16-12) · Whose name is on a deposit.
 *
 * With two or more members an FD added on Add an account was the household's,
 * jointly, and its interest in nobody's tax estimate, with nothing said; terms
 * added later on an account page had the same gap; and a view-only member
 * counted as a member, so a viewer joining made the one full member's
 * holderless deposits joint too.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { queryOne, execute } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { rupees } from "../core/money.ts";
import { addDays, todayIST } from "../core/dates.ts";
import { createAccount } from "../domain/accounts.ts";
import { setDepositTerms } from "../domain/deposits.ts";
import { projectedDepositTds, jointDepositsLeftOut } from "../domain/deposit-tds.ts";
import { setMemberRole } from "../auth/sessions.ts";

const today = todayIST();
const fy = Number(today.slice(5, 7)) >= 4 ? Number(today.slice(0, 4)) : Number(today.slice(0, 4)) - 1;
const asha: Actor = { memberId: "m-asha", source: "ui" };
const terms = (name: string, extra: Record<string, string> = {}) => ({
  name, subtype: "tracking:fixed-deposit", opening_balance: "500000", opening_date: addDays(today, -60),
  deposit_kind: "fd", deposit_principal: "500000", deposit_rate: "7",
  deposit_start_date: addDays(today, -60), deposit_maturity_date: addDays(today, 700),
  deposit_compounding: "quarterly", deposit_payout: "cumulative", ...extra,
});
const holderOf = (db: ReturnType<typeof freshDb>, name: string) =>
  queryOne<{ h: string | null }>(db, `SELECT holder_member_id AS h FROM accounts WHERE name = ?`, name)!.h;
const interestFor = (db: ReturnType<typeof freshDb>, member: string) =>
  projectedDepositTds(db, member, fy, null).payers.reduce((t, p) => t + p.interest, 0);

describe("PRIV-64 · a deposit's holder with two or more members", () => {
  test("Add an account offers Whose name is on it, set to the adder; joint deposits are named on /tax", async () => {
    const db = freshDb();
    seedMember(db, "m-asha", "Asha");
    seedMember(db, "m-bala", "Bala");
    const app = await startTestApp(db, { memberId: "m-asha" });
    try {
      const form = await (await app.get("/accounts/new")).text();
      assert.ok(form.includes("Whose name is on it"));
      assert.match(form, /<option value="m-asha"\s+selected>/);

      assert.equal((await app.post("/accounts/new", terms("Asha FD", { deposit_holder: "m-asha" }))).status, 303);
      assert.equal(holderOf(db, "Asha FD"), "m-asha");
      assert.ok(interestFor(db, "m-asha") > 0, "in her estimate");
      // Not sent at all (an older form, a script): still the adder's, not the household's.
      assert.equal((await app.post("/accounts/new", terms("Script FD"))).status, 303);
      assert.equal(holderOf(db, "Script FD"), "m-asha");
      // Jointly, when chosen: and /tax then says its interest is in nobody's estimate.
      assert.equal((await app.post("/accounts/new", terms("Joint SBI FD", { deposit_holder: "" }))).status, 303);
      assert.equal(holderOf(db, "Joint SBI FD"), null);
      const tax = await (await app.get(`/tax?fy=${fy}`)).text();
      assert.match(tax, /data-testid="joint-deposits"/);
      assert.ok(tax.includes("Joint SBI FD"));
      assert.ok(tax.includes("held jointly"));
      assert.ok(!/joint-deposits[\s\S]*Asha FD[\s\S]*held jointly/.test(tax), "her own FD is not named");
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test("terms added later on the account page make a nameless account the adder's", async () => {
    const db = freshDb();
    seedMember(db, "m-asha", "Asha");
    seedMember(db, "m-bala", "Bala");
    const id = createAccount(db, asha, {
      name: "Later FD", kind: "tracking", subtype: "fixed-deposit", openingDate: addDays(today, -60), openingBalance: rupees(2_00_000),
    }).id;
    const app = await startTestApp(db, { memberId: "m-bala" });
    try {
      const page = await (await app.get(`/accounts/${id}`)).text();
      assert.match(page, /name="deposit_holder"[\s\S]*<option value="m-bala"\s+selected>/);
      const res = await app.post(`/accounts/${id}/deposit`, {
        deposit_kind: "fd", deposit_principal: "200000", deposit_rate: "7", deposit_start_date: addDays(today, -60),
        deposit_maturity_date: addDays(today, 700), deposit_compounding: "quarterly", deposit_payout: "cumulative",
        deposit_holder: "m-bala",
      });
      assert.equal(res.status, 303);
      assert.equal(holderOf(db, "Later FD"), "m-bala");
      assert.ok(interestFor(db, "m-bala") > 0);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test("a view-only member does not make the only full member's deposit joint", () => {
    const db = freshDb();
    seedMember(db, "m-asha", "Asha");
    const id = createAccount(db, asha, {
      name: "Old FD", kind: "tracking", subtype: "fixed-deposit", openingDate: addDays(today, -60), openingBalance: rupees(5_00_000),
    }).id;
    setDepositTerms(db, asha, id, {
      kind: "fd", principal: rupees(5_00_000), rateBp: 700, compounding: "quarterly",
      startDate: addDays(today, -60), maturityDate: addDays(today, 700),
    });
    execute(db, `UPDATE accounts SET holder_member_id = NULL WHERE id = ?`, id);
    const alone = interestFor(db, "m-asha");
    assert.ok(alone > 0);
    seedMember(db, "m-amma", "Amma");
    setMemberRole(db, asha, "m-amma", "viewer");
    assert.equal(interestFor(db, "m-asha"), alone, "still in her estimate with a viewer");
    assert.deepEqual(jointDepositsLeftOut(db, fy), [], "and not named as joint");
    // A second full member does make it joint, and /tax names it.
    setMemberRole(db, asha, "m-amma", "member");
    assert.equal(interestFor(db, "m-asha"), 0);
    assert.deepEqual(jointDepositsLeftOut(db, fy).map((d) => d.name), ["Old FD"]);
  });
});
