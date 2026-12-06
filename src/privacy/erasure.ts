/**
 * DPDP · Erasing a member, or the whole household, on request.
 *
 * Section 12(3) of the Act gives a person the right to have their data erased,
 * and section 8(7) asks for it once consent is withdrawn. On a hosted instance
 * a member can ask for either of two things from Settings:
 *
 *   · **Erase me.** Their sign-in, their sessions and credentials, their Gmail
 *     and AI connections and what those logged, their statement identity, their
 *     tax figures, their forwarding address and what it held, and the lines
 *     they imported that never reached the ledger, are deleted. The
 *     member row stays, renamed "Former member" with its email address
 *     replaced, so every transaction they entered still says it was entered by
 *     somebody and the household's figures do not move. Records of the
 *     household's money are the household's: a transaction, an account they
 *     held jointly, a family loan with them as the counterparty all stay, and
 *     the privacy notice says so before they ask.
 *   · **Erase the household.** Every row of every table goes, except this
 *     request and the security log, and the instance answers every page with
 *     a short note that it was erased. Nobody can sign in to it again; the
 *     operator then deletes the instance (docs/operations.md).
 *
 * Either waits ERASURE_NOTICE_HOURS before it runs, and any member can cancel
 * it until then. A departure that needs a decision (src/domain/departure.ts,
 * 15 §6A) is decided by the member when they ask, never chosen for them; if
 * the balance has changed so that decision no longer applies by the time the
 * request is due, the request waits and says why, rather than picking.
 *
 * Backups are not reached into. A backup is a copy of the whole database
 * taken to undo a disaster, and editing one would make it no longer that. They
 * age out on the plan's retention instead, and the notice says so plainly. A
 * restore from a backup older than an erasure would bring the person back, so
 * restore.ts carries every completed erasure across and runs it again
 * (`reapplyErasures`).
 *
 * The event log is append-only and is not rewritten, with one narrow
 * exception made here: the member's own email address is replaced wherever it
 * appears in a summary or a before/after record, and the member's own
 * add/remove events carry the renamed row. Nothing the undo machinery reads is
 * touched (members have no undo handler), so every other undo keeps working.
 */

import { DatabaseSync } from "node:sqlite";
import type { DB } from "../db/db.ts";
import { execute, newId, queryAll, queryOne, transact, ensureHousehold } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST, formatDateTime } from "../core/dates.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { getMember, listMembers, memberCount, removeMember } from "../auth/sessions.ts";
import { describeDeparture, settleDeparture, type DepartureResolution } from "../domain/departure.ts";
import { ERASURE_NOTICE_HOURS } from "./settings.ts";
import { noSecurityLog, type SecurityLog } from "./security-log.ts";
import type { OutboundMessage } from "../mail/outbound.ts";

export type ErasureScope = "member" | "household";

export interface ErasureRequest {
  id: string;
  scope: ErasureScope;
  member_id: string | null;
  requested_by: string;
  requested_at: string;
  due_at: string;
  resolution: DepartureResolution | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  completed_at: string | null;
  held_reason: string | null;
}

/** What an erased member is called from then on, everywhere their name was shown. */
export const FORMER_MEMBER_NAME = "Former member";

const SYSTEM: Actor = { memberId: null, source: "system", sourceDetail: "erasure request" };

function at(now: Date): string {
  return nowIST(now);
}

/** Requests not yet run or cancelled, oldest first. */
export function pendingErasures(db: DB): ErasureRequest[] {
  return queryAll<ErasureRequest>(
    db,
    `SELECT * FROM erasure_requests WHERE cancelled_at IS NULL AND completed_at IS NULL ORDER BY requested_at`,
  );
}

export function getErasure(db: DB, id: string): ErasureRequest | null {
  return queryOne<ErasureRequest>(db, `SELECT * FROM erasure_requests WHERE id = ?`, id);
}

/** SEC-P4 · How recent a sign-in must be to ask for a household erasure without a password. */
export const FRESH_SIGN_IN_MINUTES = 10;

/**
 * SEC-P4 · Whether a session counts as a fresh sign-in: made in the last
 * FRESH_SIGN_IN_MINUTES. For a member who signs in only with Google or the
 * household's own provider, there is no password to ask for, so signing in
 * again is the proof that the person at the keyboard is them.
 */
export function freshSignIn(sessionCreatedAt: string, now: Date = new Date()): boolean {
  return Date.parse(sessionCreatedAt) >= now.getTime() - FRESH_SIGN_IN_MINUTES * 60_000;
}

/**
 * SEC-P4 · The email every current member gets when a household erasure is
 * asked for, so nobody learns of it only from a banner they may not open the
 * app to see. Names the person who asked and when it runs; nothing else.
 */
export function householdErasureNotices(db: DB, request: ErasureRequest, baseUrl: string): OutboundMessage[] {
  const asker = getMember(db, request.requested_by)?.name ?? "A member";
  const link = `${baseUrl.replace(/\/+$/, "")}/settings/privacy#household-erasure`;
  return listMembers(db).filter((m) => m.allowed && !m.email.endsWith("@erased.invalid")).map((m) => ({
    to: m.email,
    subject: "Your Pathayam household is due to be erased",
    text:
      `${asker} asked on ${formatDateTime(request.requested_at)} for everything in your household's ` +
      `Pathayam to be erased: every member, account and figure.\n\n` +
      `It will run on ${formatDateTime(request.due_at)}. Until then any member can cancel it:\n${link}\n\n` +
      `If you expected this, there is nothing to do. If you did not, sign in and cancel it, ` +
      `then talk to the rest of your household.\n`,
  }));
}

/** Once the household has been erased, the instance serves nothing but a note saying so. */
export function householdErased(db: DB): boolean {
  return queryOne(
    db, `SELECT 1 FROM erasure_requests WHERE scope = 'household' AND completed_at IS NOT NULL`,
  ) !== null;
}

/**
 * Ask for an erasure. `requestedBy` is the member at the keyboard, and only
 * they may ask to erase themselves: removing somebody else is the ordinary
 * Remove on Settings, which keeps them restorable.
 */
export function requestErasure(
  db: DB,
  input: { scope: ErasureScope; requestedBy: string; resolution?: DepartureResolution | null },
  log: SecurityLog = noSecurityLog,
  now: Date = new Date(),
): ErasureRequest {
  return transact(db, () => {
    const pending = pendingErasures(db);
    if (pending.some((r) => r.scope === "household")) {
      throw new Refusal("The whole household is already due to be erased. Cancel that first if you meant something else.");
    }
    let memberId: string | null = null;
    let resolution: DepartureResolution | null = null;
    if (input.scope === "member") {
      memberId = input.requestedBy;
      if (!getMember(db, memberId)) throw new Missing("That member does not exist.");
      if (pending.some((r) => r.member_id === memberId)) {
        throw new Refusal("You have already asked for this. It is listed below, with a button to cancel it.");
      }
      if (memberCount(db) <= 1) {
        throw new Refusal(
          "You are the only member, so erasing you would leave a household nobody can open. " +
          "Ask for the whole household to be erased instead.",
        );
      }
      const departure = describeDeparture(db, memberId);
      if (departure.standing !== "even") {
        if (!input.resolution || !departure.options.includes(input.resolution)) {
          throw new Refusal(
            "There is money outstanding between you and the household. Choose how it should end before asking.",
          );
        }
        resolution = input.resolution;
      }
    }
    const id = newId();
    const due = new Date(now.getTime() + ERASURE_NOTICE_HOURS * 3_600_000);
    execute(
      db,
      `INSERT INTO erasure_requests (id, scope, member_id, requested_by, requested_at, due_at, resolution)
       VALUES (?,?,?,?,?,?,?)`,
      id, input.scope, memberId, input.requestedBy, at(now), at(due), resolution,
    );
    log.record("erasure-requested", { memberId: input.requestedBy, detail: `${input.scope} ${id}` });
    return getErasure(db, id)!;
  });
}

/**
 * Cancel a request before it runs. A member may cancel their own; a household
 * request can be cancelled by any member, because it erases every one of them.
 */
export function cancelErasure(
  db: DB, id: string, by: string, log: SecurityLog = noSecurityLog, now: Date = new Date(),
): ErasureRequest {
  return transact(db, () => {
    const request = getErasure(db, id);
    if (!request || request.cancelled_at || request.completed_at) {
      throw new Missing("That request is not waiting any more.");
    }
    if (request.scope === "member" && request.member_id !== by) {
      throw new Missing("That request is not waiting any more.");
    }
    execute(db, `UPDATE erasure_requests SET cancelled_at = ?, cancelled_by = ? WHERE id = ?`, at(now), by, id);
    log.record("erasure-cancelled", { memberId: by, detail: `${request.scope} ${id}` });
    return getErasure(db, id)!;
  });
}

/**
 * Run every request whose notice period is over. Called from housekeeping,
 * outside any request: erasing a household switches foreign keys off and
 * vacuums, neither of which can happen inside a transaction.
 */
export function runDueErasures(
  db: DB, log: SecurityLog = noSecurityLog, now: Date = new Date(),
): { completed: number; held: number } {
  let completed = 0;
  let held = 0;
  const due = pendingErasures(db).filter((r) => r.due_at <= at(now));
  // A household request makes any member request moot, so it goes first.
  due.sort((a, b) => (a.scope === b.scope ? 0 : a.scope === "household" ? -1 : 1));
  for (const request of due) {
    if (householdErased(db)) break;
    if (request.scope === "household") {
      eraseHousehold(db);
      markCompleted(db, request.id, now);
      log.record("erasure-completed", { detail: `household ${request.id}` });
      completed++;
      continue;
    }
    const reason = eraseMember(db, request.member_id!, request.resolution);
    if (reason) {
      if (request.held_reason !== reason) {
        execute(db, `UPDATE erasure_requests SET held_reason = ? WHERE id = ?`, reason, request.id);
        log.record("erasure-held", { memberId: request.member_id, detail: `member ${request.id}` });
      }
      held++;
      continue;
    }
    markCompleted(db, request.id, now);
    log.record("erasure-completed", { memberId: request.member_id, detail: `member ${request.id}` });
    completed++;
  }
  return { completed, held };
}

function markCompleted(db: DB, id: string, now: Date): void {
  execute(db, `UPDATE erasure_requests SET completed_at = ?, held_reason = NULL WHERE id = ?`, at(now), id);
}

/**
 * Erase one member. Returns null when done, or the reason it could not run
 * yet, in words for the member. Safe to run twice: a member already erased is
 * left as they are, which is what `reapplyErasures` relies on.
 */
export function eraseMember(db: DB, memberId: string, resolution: DepartureResolution | null): string | null {
  return transact(db, () => {
    const member = getMember(db, memberId);
    if (!member) return null;

    if (!member.removed_at) {
      if (memberCount(db) <= 1) {
        return "Everyone else has left the household since you asked, so erasing you now would leave it with nobody. " +
          "Cancel this and ask for the whole household to be erased instead.";
      }
      /*
       * 15 §6A · Settled exactly as Remove settles it, with the ending they
       * chose. If the balance has moved so that ending no longer fits (they
       * chose "release" and the household has since spent into it), the app
       * does not pick another: it waits for them.
       */
      const departure = describeDeparture(db, memberId);
      if (departure.standing !== "even") {
        if (!resolution || !departure.options.includes(resolution)) {
          return "The money between you and the household has changed since you asked, " +
            "so the way you chose to settle it no longer fits. Cancel this request and ask again to choose afresh.";
        }
        settleDeparture(db, SYSTEM, memberId, resolution);
      }
      removeMember(db, SYSTEM, memberId);
    }

    deletePersonalRows(db, memberId);
    pseudonymise(db, memberId, member.email, member.name);
    return null;
  });
}

/*
 * What is the member's own, and nobody else's, in the order foreign keys need.
 * Ledger rows (transactions, accounts, loans, budgets) are the household's
 * and stay; see the header.
 */
function deletePersonalRows(db: DB, memberId: string): void {
  const run = (sql: string) => execute(db, sql, memberId);
  run(`DELETE FROM sessions WHERE member_id = ? OR impersonating_member_id = ?1`);
  run(`DELETE FROM idempotency_keys WHERE member_id = ?`);
  run(`DELETE FROM ai_access_log WHERE member_id = ?`);
  run(`DELETE FROM ai_suggestions WHERE member_id = ?`);
  run(`DELETE FROM api_tokens WHERE member_id = ?`);
  run(`DELETE FROM oauth_refresh_tokens WHERE grant_id IN (SELECT id FROM oauth_grants WHERE member_id = ?)`);
  run(`DELETE FROM oauth_codes WHERE member_id = ?`);
  run(`DELETE FROM oauth_grants WHERE member_id = ?`);
  run(`DELETE FROM gmail_connections WHERE member_id = ?`);
  run(`DELETE FROM gmail_clients WHERE owner = ?`);
  run(`DELETE FROM statement_identity WHERE member_id = ?`);
  run(`DELETE FROM member_passwords WHERE member_id = ?`);
  run(`DELETE FROM password_setup_links WHERE member_id = ?`);
  run(`DELETE FROM forwarded_statements WHERE member_id = ?`);
  run(`DELETE FROM forwarded_mail WHERE member_id = ?`);
  run(`DELETE FROM forwarding_addresses WHERE member_id = ?`);
  run(`DELETE FROM ais_lines WHERE member_id = ?`);
  run(`DELETE FROM ais_imports WHERE member_id = ?`);
  run(`DELETE FROM tax_declarations WHERE member_id = ?`);
  run(`DELETE FROM tax_payments WHERE member_id = ?`);
  run(`DELETE FROM tax_loss_carry_forward WHERE member_id = ?`);
  run(`DELETE FROM member_stays WHERE member_id = ?`);
  run(`DELETE FROM member_residency WHERE member_id = ?`);
  run(`DELETE FROM digest_mutes WHERE member_id = ?`);
  run(`DELETE FROM review_dismissals WHERE member_id = ?`);
  // FAMILY-1 · Their note to the family in the handbook is their own words.
  run(`DELETE FROM settings_kv WHERE key = 'handbook.note.' || ?`);
  // FORECAST-1 · Their own what-ifs; a shared one stays with the household.
  run(`DELETE FROM forecast_scenarios WHERE member_id = ? AND visibility = 'private'`);
  run(`DELETE FROM import_previews WHERE member_id = ?`);
  /*
   * SEC-P3 (td 03-12) · Lines they imported that never reached the ledger —
   * still waiting in Review, dismissed, or from an import that was undone —
   * came from their mailbox or their uploads and are not yet the household's
   * record, so they go. A line approved or merged is a transaction now, and
   * stays with it (the undo of that import reads it). The batch keeps its
   * counts but loses the file's name, which is often the person's.
   */
  run(`DELETE FROM staged_transactions
        WHERE status IN ('pending', 'rejected')
          AND batch_id IN (SELECT id FROM import_batches WHERE member_id = ?)`);
  run(`UPDATE import_batches SET file_name = NULL WHERE member_id = ?`);
}

function pseudonymise(db: DB, memberId: string, email: string, name: string): void {
  const placeholder = `erased-${memberId}@erased.invalid`;
  if (email === placeholder) return;
  execute(
    db,
    `UPDATE members SET name = ?, email = ?, google_sub = NULL, avatar_url = NULL WHERE id = ?`,
    FORMER_MEMBER_NAME, placeholder, memberId,
  );
  /*
   * SEC-N1 (td 03-12) · A sign-in attempt keeps the address typed, for the
   * lockout count, until the seven-day prune. Theirs is blanked now: the
   * attempt and its outcome stay for the rate limit, without saying whose.
   */
  execute(db, `UPDATE auth_attempts SET detail = NULL WHERE lower(detail) = lower(?)`, email);
  /*
   * SEC-2 (td 03-12) · A personal budget is made under its member's name, and
   * every other member reads that name on the household screen and from the
   * AI. Still called by it, it is renamed with them; a name somebody chose
   * for it is left as it is.
   */
  execute(
    db, `UPDATE budgets SET name = ? WHERE member_id = ? AND name = ?`,
    FORMER_MEMBER_NAME, memberId, name,
  );
  /*
   * The address is distinctive enough to replace wherever it appears. The name
   * is not ("Ravi" is inside "Ravindra"), so it is replaced only in the
   * member's own events, where it is certainly theirs.
   */
  const like = `%${email.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  execute(
    db,
    `UPDATE events SET
       summary = REPLACE(summary, ?1, ?2),
       before_json = REPLACE(before_json, ?1, ?2),
       after_json = REPLACE(after_json, ?1, ?2)
     WHERE summary LIKE ?3 ESCAPE '\\' OR before_json LIKE ?3 ESCAPE '\\' OR after_json LIKE ?3 ESCAPE '\\'`,
    email, placeholder, like,
  );
  const row = JSON.stringify(getMember(db, memberId));
  execute(
    db,
    `UPDATE events SET
       summary = REPLACE(summary, ?1, ?2),
       before_json = CASE WHEN before_json IS NULL THEN NULL ELSE ?3 END,
       after_json = CASE WHEN after_json IS NULL THEN NULL ELSE ?3 END
     WHERE entity = 'member' AND entity_id = ?4`,
    name, FORMER_MEMBER_NAME, row, memberId,
  );
  /*
   * OPS-3 · Removing them wrote "Disconnected <name>'s Gmail" and "Deleted
   * <name>'s own Google keys" under the gmail entity, keyed by their id, so
   * the name there is certainly theirs too.
   */
  execute(
    db,
    `UPDATE events SET summary = REPLACE(summary, ?1, ?2) WHERE entity = 'gmail' AND entity_id = ?3`,
    name, FORMER_MEMBER_NAME, memberId,
  );
}

/** Tables a household erasure keeps: the request itself, the security log, and SQLite's own. */
const KEPT_ON_HOUSEHOLD_ERASURE = new Set([
  "erasure_requests", "security_log", "schema_migrations", "sqlite_sequence",
]);

/**
 * Delete every row of every other table, then vacuum so the pages that held
 * them are rewritten rather than left in the file's free list. The household
 * row is put back empty, because the app expects one to exist.
 */
export function eraseHousehold(db: DB): void {
  const tables = queryAll<{ name: string }>(
    db, `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
  ).map((r) => r.name).filter((name) => !KEPT_ON_HOUSEHOLD_ERASURE.has(name));
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.exec("PRAGMA secure_delete = ON");
    transact(db, () => {
      for (const table of tables) db.exec(`DELETE FROM "${table}"`);
    });
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
  ensureHousehold(db);
  db.exec("VACUUM");
  // In WAL mode the deleted pages can also sit in the journal until a checkpoint.
  try { db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch { /* not in WAL mode (tests) */ }
}

/**
 * After a restore: carry every erasure request, and the security log, across
 * from the database that was replaced, and run again every erasure that had
 * completed. A backup taken before somebody was erased must not bring them
 * back. Returns what it did, for restore.ts to print.
 */
export function reapplyErasures(restored: DB, replacedPath: string): { carried: number; reapplied: number } {
  let source: DatabaseSync;
  try {
    // Not read-only: a read-only connection cannot remove the -wal and -shm it
    // opens, and the replaced copy has to stay one file that stands alone.
    source = new DatabaseSync(replacedPath);
  } catch {
    return { carried: 0, reapplied: 0 };
  }
  let requests: ErasureRequest[] = [];
  let logRows: { at: string; kind: string; member_id: string | null; detail: string | null; ip_hint: string | null }[] = [];
  try {
    const hasTable = source.prepare(
      `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'erasure_requests'`,
    ).get();
    if (hasTable) {
      requests = source.prepare(`SELECT * FROM erasure_requests`).all() as unknown as ErasureRequest[];
      logRows = source.prepare(`SELECT at, kind, member_id, detail, ip_hint FROM security_log ORDER BY id`).all() as never;
    }
  } finally {
    source.close();
  }

  let carried = 0;
  transact(restored, () => {
    for (const r of requests) {
      carried += execute(
        restored,
        `INSERT OR REPLACE INTO erasure_requests
           (id, scope, member_id, requested_by, requested_at, due_at, resolution, cancelled_at, cancelled_by, completed_at, held_reason)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        r.id, r.scope, r.member_id, r.requested_by, r.requested_at, r.due_at, r.resolution,
        r.cancelled_at, r.cancelled_by, r.completed_at, r.held_reason,
      );
    }
    // The log in the backup is a prefix of the replaced one: what is newer than its newest row is what it lacks.
    const newest = queryOne<{ at: string | null }>(restored, `SELECT MAX(at) AS at FROM security_log`)?.at ?? "";
    for (const row of logRows) {
      if (row.at <= newest) continue;
      execute(
        restored,
        `INSERT INTO security_log (at, kind, member_id, detail, ip_hint) VALUES (?,?,?,?,?)`,
        row.at, row.kind, row.member_id, row.detail, row.ip_hint,
      );
    }
  });

  let reapplied = 0;
  const done = requests.filter((r) => r.completed_at);
  if (done.some((r) => r.scope === "household")) {
    eraseHousehold(restored);
    return { carried, reapplied: 1 };
  }
  for (const r of done) {
    const member = getMember(restored, r.member_id!);
    if (!member || member.name === FORMER_MEMBER_NAME && member.email.endsWith("@erased.invalid")) continue;
    /*
     * The settlement it made the first time is in the replaced database, not
     * in this one, so it is made again with the same choice. If it no longer
     * fits, the person is still erased: removed and stripped of everything
     * that is theirs, with the balance left for the household to settle.
     */
    if (eraseMember(restored, r.member_id!, r.resolution) !== null) {
      transact(restored, () => {
        if (!getMember(restored, r.member_id!)!.removed_at && memberCount(restored) > 1) {
          removeMember(restored, SYSTEM, r.member_id!);
        }
        deletePersonalRows(restored, r.member_id!);
        pseudonymise(restored, r.member_id!, member.email, member.name);
      });
    }
    reapplied++;
  }
  return { carried, reapplied };
}
