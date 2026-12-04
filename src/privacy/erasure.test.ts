/**
 * DPDP · Erasure on request (src/privacy/erasure.ts).
 *
 * What matters: a request waits 48 hours and can be cancelled; when it runs,
 * the member's own data is gone and their name with it, while the household's
 * books still close exactly as before; the money between them and the
 * household is settled the way they chose, or the request waits rather than
 * choosing for them; a household erasure leaves nothing but the record of
 * itself; and a restore from an older backup does not bring anyone back.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, ensureHousehold, execute, queryAll, queryOne, queryValue, type DB } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { appendEvent } from "../core/events.ts";
import { nowIST, todayIST, monthOf } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory, setAssigned } from "../domain/budget.ts";
import { createTransaction } from "../domain/transactions.ts";
import { householdBudgetId, ensurePersonalBudget } from "../domain/budgets.ts";
import { ensureCommitmentEnvelope } from "../domain/commitments.ts";
import { describeDeparture } from "../domain/departure.ts";
import { loadEngineInput } from "../engine/repository.ts";
import { computeBudget, identityResidual } from "../engine/engine.ts";
import { createSession, getMember, inviteMember } from "../auth/sessions.ts";
import { Refusal } from "../core/refusal.ts";
import {
  requestErasure, cancelErasure, runDueErasures, pendingErasures, householdErased, reapplyErasures,
  FORMER_MEMBER_NAME,
} from "./erasure.ts";
import { securityLog, listSecurityLog } from "./security-log.ts";

const RAVI = "m-ravi";
const PRIYA = "m-priya";
const actor: Actor = { memberId: PRIYA, source: "ui" };
const MONTH = monthOf(todayIST());
const HOUR = 3_600_000;

function members(db: DB): void {
  for (const [id, name] of [[RAVI, "Ravi"], [PRIYA, "Priya"]] as const) {
    execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
      id, `${name.toLowerCase()}@example.com`, name, nowIST());
  }
}

function setup(): DB {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  members(db);
  return db;
}

/** Ravi's own budget committing ₹10,000 to the household, unspent. */
function withCommitment(db: DB) {
  const mine = ensurePersonalBudget(db, RAVI, "Ravi");
  const envelope = ensureCommitmentEnvelope(db, actor, mine.id);
  createAccount(db, actor, {
    name: "His savings", kind: "budget", subtype: "savings",
    budgetId: mine.id, openingBalance: rupees(1_00_000), openingDate: todayIST(),
  });
  setAssigned(db, actor, MONTH, envelope.id, rupees(10_000));
  return { mine: mine.id, envelope: envelope.id };
}

/** Ravi's personal rows in the tables erasure clears, and an event naming him. */
function withPersonalRows(db: DB): void {
  createSession(db, RAVI, { userAgent: "phone", ipHint: "10.0.0.1", days: 30 });
  execute(db, `INSERT INTO statement_identity (member_id, name, pan, dob, updated_at) VALUES (?,?,?,?,?)`,
    RAVI, "RAVI K", "ABCDE1234F", "01011990", nowIST());
  execute(db, `INSERT INTO member_passwords (member_id, hash, updated_at) VALUES (?,?,?)`,
    RAVI, "scrypt$x", nowIST());
  appendEvent(db, actor, {
    entity: "member", entityId: RAVI, action: "invite",
    after: { id: RAVI, email: "ravi@example.com", name: "Ravi" },
    summary: "Added ravi@example.com to the household",
  });
}

function booksClose(db: DB): string[] {
  const out: string[] = [];
  const budgets = queryAll<{ id: string }>(db, `SELECT id FROM budgets`).map((r) => r.id);
  for (const budgetId of budgets) {
    for (const [month, s] of computeBudget(loadEngineInput(db, { through: MONTH, budgetId }))) {
      if (identityResidual(s) !== 0) out.push(`${budgetId} ${month} = ${identityResidual(s)}`);
    }
  }
  return out;
}

describe("DPDP · a member's erasure waits 48 hours and can be cancelled", () => {
  test("it is not run before it is due, and a cancelled one never runs", () => {
    const db = setup();
    const now = new Date("2027-06-01T10:00:00Z");
    const request = requestErasure(db, { scope: "member", requestedBy: RAVI }, undefined, now);
    assert.equal(runDueErasures(db, undefined, new Date(now.getTime() + 47 * HOUR)).completed, 0);
    assert.equal(getMember(db, RAVI)!.name, "Ravi", "nothing happened inside the 48 hours");

    cancelErasure(db, request.id, RAVI, undefined, new Date(now.getTime() + 47 * HOUR));
    assert.equal(runDueErasures(db, undefined, new Date(now.getTime() + 49 * HOUR)).completed, 0);
    assert.equal(getMember(db, RAVI)!.name, "Ravi", "a cancelled request never runs");
    assert.equal(pendingErasures(db).length, 0);
  });

  test("only the member can cancel their own; anyone can cancel the household's", () => {
    const db = setup();
    const mine = requestErasure(db, { scope: "member", requestedBy: RAVI });
    assert.throws(() => cancelErasure(db, mine.id, PRIYA), /not waiting/);
    cancelErasure(db, mine.id, RAVI);
    const all = requestErasure(db, { scope: "household", requestedBy: RAVI });
    cancelErasure(db, all.id, PRIYA);
    assert.equal(pendingErasures(db).length, 0);
  });

  test("the only member is pointed at the household erasure instead", () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    ensureHousehold(db);
    execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`, RAVI, "r@example.com", "Ravi", nowIST());
    assert.throws(() => requestErasure(db, { scope: "member", requestedBy: RAVI }), /whole household/);
  });

  test("asking twice is refused, with the first one still there to cancel", () => {
    const db = setup();
    requestErasure(db, { scope: "member", requestedBy: RAVI });
    assert.throws(() => requestErasure(db, { scope: "member", requestedBy: RAVI }), /already asked/);
  });
});

describe("DPDP · erasing a member", () => {
  test("their own data goes, their name goes, and the household's books are unchanged", () => {
    const db = setup();
    const household = householdBudgetId(db);
    const shared = createGroup(db, actor, "Shared", "normal", household);
    const groceries = createCategory(db, actor, { groupId: shared.id, name: "Groceries" });
    const joint = createAccount(db, actor, {
      name: "Joint", kind: "budget", subtype: "savings", openingBalance: rupees(50_000), openingDate: todayIST(),
    });
    createTransaction(db, { memberId: RAVI, source: "ui" }, {
      accountId: joint.id, amount: -rupees(1_200), date: todayIST(), categoryId: groceries.id, ownerMemberId: RAVI,
    });
    withPersonalRows(db);
    const before = queryValue<number>(db, `SELECT SUM(amount) FROM transactions`);

    const now = new Date();
    const log = securityLog(db, () => now);
    requestErasure(db, { scope: "member", requestedBy: RAVI }, log, now);
    const result = runDueErasures(db, log, new Date(now.getTime() + 49 * HOUR));
    assert.equal(result.completed, 1);

    const ravi = getMember(db, RAVI)!;
    assert.equal(ravi.name, FORMER_MEMBER_NAME);
    assert.match(ravi.email, /@erased\.invalid$/);
    assert.ok(ravi.removed_at, "removed, so nobody can sign in as them");
    for (const table of ["sessions", "statement_identity", "member_passwords"]) {
      assert.equal(queryValue<number>(db, `SELECT COUNT(*) FROM ${table} WHERE member_id = ?`, RAVI), 0, table);
    }
    const events = queryAll<{ summary: string; after_json: string | null }>(db, `SELECT summary, after_json FROM events`);
    assert.ok(events.every((e) => !String(e.summary).includes("ravi@example.com")), "no event names the address");
    assert.ok(events.every((e) => !String(e.after_json ?? "").includes("ravi@example.com")));

    assert.equal(queryValue<number>(db, `SELECT SUM(amount) FROM transactions`), before, "no figure moved");
    assert.equal(
      queryOne<{ owner_member_id: string }>(db, `SELECT owner_member_id FROM transactions WHERE amount = ?`, -rupees(1_200))!
        .owner_member_id,
      RAVI, "the row still says somebody entered it",
    );
    assert.deepEqual(booksClose(db), []);
    const kinds = listSecurityLog(db).map((r) => r.kind);
    assert.ok(kinds.includes("erasure-requested") && kinds.includes("erasure-completed"));
  });

  test("SEC-N1 · sign-in attempts no longer carry their address", () => {
    const db = setup();
    for (const detail of ["ravi@example.com", "Ravi@Example.com", "priya@example.com"]) {
      execute(db, `INSERT INTO auth_attempts (source, at, outcome, detail) VALUES ('203.0.113.9', ?, 'bad-password', ?)`,
        nowIST(), detail);
    }
    const now = new Date();
    requestErasure(db, { scope: "member", requestedBy: RAVI }, undefined, now);
    assert.equal(runDueErasures(db, undefined, new Date(now.getTime() + 49 * HOUR)).completed, 1);
    assert.deepEqual(
      queryAll<{ detail: string | null }>(db, `SELECT detail FROM auth_attempts ORDER BY id`).map((r) => r.detail),
      [null, null, "priya@example.com"], "the attempts stay for the rate limit, without the address",
    );
  });

  test("SEC-N2 · the erased member's placeholder address cannot be invited back", () => {
    const db = setup();
    const now = new Date();
    requestErasure(db, { scope: "member", requestedBy: RAVI }, undefined, now);
    assert.equal(runDueErasures(db, undefined, new Date(now.getTime() + 49 * HOUR)).completed, 1);
    const placeholder = getMember(db, RAVI)!.email;
    assert.throws(() => inviteMember(db, actor, { email: placeholder.toUpperCase() }), Refusal);
    assert.ok(getMember(db, RAVI)!.removed_at, "still removed");
  });

  test("SEC-P3 · lines they imported that never reached the ledger go; approved ones and others' imports stay", () => {
    const db = setup();
    const account = createAccount(db, actor, {
      name: "Joint", kind: "budget", subtype: "savings", openingBalance: rupees(1_000), openingDate: todayIST(),
    });
    const batch = (id: string, member: string, file: string) => execute(db,
      `INSERT INTO import_batches (id, source, adapter, account_id, file_name, member_id, created_at)
       VALUES (?, 'gmail', 'hdfc-alert', ?, ?, ?, ?)`, id, account.id, file, member, nowIST());
    const line = (id: string, batchId: string, status: string) => execute(db,
      `INSERT INTO staged_transactions (id, batch_id, account_id, date, amount, raw_narration, status, created_at)
       VALUES (?, ?, ?, ?, -100, 'UPI/ravi-private-narration', ?, ?)`,
      id, batchId, account.id, todayIST(), status, nowIST());
    batch("b-ravi", RAVI, "ravi-hdfc-statement.pdf");
    batch("b-priya", PRIYA, "priya.csv");
    line("s-pending", "b-ravi", "pending");
    line("s-dismissed", "b-ravi", "rejected");
    line("s-approved", "b-ravi", "approved");
    line("s-priya", "b-priya", "pending");

    const now = new Date();
    requestErasure(db, { scope: "member", requestedBy: RAVI }, undefined, now);
    assert.equal(runDueErasures(db, undefined, new Date(now.getTime() + 49 * HOUR)).completed, 1);

    assert.deepEqual(
      queryAll<{ id: string }>(db, `SELECT id FROM staged_transactions ORDER BY id`).map((r) => r.id),
      ["s-approved", "s-priya"],
    );
    assert.equal(queryValue(db, `SELECT file_name FROM import_batches WHERE id = 'b-ravi'`), null);
    assert.equal(queryValue(db, `SELECT file_name FROM import_batches WHERE id = 'b-priya'`), "priya.csv");
  });

  test("an outstanding commitment is settled the way they chose", () => {
    const db = setup();
    withCommitment(db);
    assert.throws(() => requestErasure(db, { scope: "member", requestedBy: RAVI }), /Choose how it should end/);
    const now = new Date();
    requestErasure(db, { scope: "member", requestedBy: RAVI, resolution: "release" }, undefined, now);
    assert.equal(runDueErasures(db, undefined, new Date(now.getTime() + 49 * HOUR)).completed, 1);
    assert.equal(describeDeparture(db, RAVI).standing, "even", "released back to them");
    assert.deepEqual(booksClose(db), []);
  });

  test("if their choice no longer fits, the request waits and says why instead of choosing", () => {
    const db = setup();
    const { envelope } = withCommitment(db);
    const now = new Date();
    const request = requestErasure(db, { scope: "member", requestedBy: RAVI, resolution: "release" }, undefined, now);
    // Since then the household drew on more than he put aside.
    setAssigned(db, actor, MONTH, envelope, -rupees(5_000));
    assert.equal(describeDeparture(db, RAVI).standing, "underfunded");

    const result = runDueErasures(db, undefined, new Date(now.getTime() + 49 * HOUR));
    assert.deepEqual(result, { completed: 0, held: 1 });
    assert.equal(getMember(db, RAVI)!.name, "Ravi", "nothing erased");
    const held = queryOne<{ held_reason: string | null }>(db, `SELECT held_reason FROM erasure_requests WHERE id = ?`, request.id);
    assert.match(held!.held_reason ?? "", /no longer fits/);
  });
});

describe("DPDP · erasing the household", () => {
  test("every table is emptied except the request and the security log", () => {
    const db = setup();
    withCommitment(db);
    withPersonalRows(db);
    const now = new Date();
    const log = securityLog(db, () => now);
    requestErasure(db, { scope: "household", requestedBy: RAVI }, log, now);
    assert.equal(householdErased(db), false);
    runDueErasures(db, log, new Date(now.getTime() + 49 * HOUR));
    assert.equal(householdErased(db), true);

    const tables = queryAll<{ name: string }>(
      db, `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
    ).map((r) => r.name);
    for (const table of tables) {
      if (["erasure_requests", "security_log", "schema_migrations", "household"].includes(table)) continue;
      assert.equal(queryValue<number>(db, `SELECT COUNT(*) FROM "${table}"`), 0, `${table} still has rows`);
    }
    assert.equal(queryValue<number>(db, `SELECT COUNT(*) FROM members`), 0);
    assert.ok(listSecurityLog(db).some((r) => r.kind === "erasure-completed"));
  });
});

describe("DPDP · a restore does not bring an erased member back", () => {
  test("completed erasures in the replaced database run again on the restored one", () => {
    const dir = mkdtempSync(join(tmpdir(), "erasure-restore-"));
    try {
      const livePath = join(dir, "live.sqlite");
      const backupPath = join(dir, "backup.sqlite");
      const live = openDatabase({ path: livePath, verbose: false });
      ensureHousehold(live);
      members(live);
      withPersonalRows(live);
      live.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      copyFileSync(livePath, backupPath);

      const now = new Date();
      requestErasure(live, { scope: "member", requestedBy: RAVI }, securityLog(live), now);
      runDueErasures(live, securityLog(live), new Date(now.getTime() + 49 * HOUR));
      assert.equal(getMember(live, RAVI)!.name, FORMER_MEMBER_NAME);
      live.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      live.close();

      const restored = openDatabase({ path: backupPath, verbose: false });
      assert.equal(getMember(restored, RAVI)!.name, "Ravi", "the old backup still has him");
      const { carried, reapplied } = reapplyErasures(restored, livePath);
      assert.equal(carried, 1);
      assert.equal(reapplied, 1);
      assert.equal(getMember(restored, RAVI)!.name, FORMER_MEMBER_NAME);
      assert.equal(queryValue<number>(restored, `SELECT COUNT(*) FROM statement_identity`), 0);
      assert.ok(listSecurityLog(restored).some((r) => r.kind === "erasure-completed"), "the log came across");
      restored.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
