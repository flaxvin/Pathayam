/**
 * DPDP · The consents a member gave on a hosted instance, and their withdrawal.
 *
 * Rule 3 asks for a notice that stands on its own and for consent that can be
 * withdrawn "with the ease of doing so being comparable to that with which
 * such consent was given". Three consents are recorded:
 *
 *   · `notice` · the privacy notice itself, by version. A member who has not
 *     accepted the current version is shown it before anything else, so a new
 *     version asks again.
 *   · `gmail` · reading their mailbox for bank mail. Given on the way to
 *     Google, withdrawn by disconnecting.
 *   · `ai` · sending what an AI app asks for to that app's provider. One per
 *     connection (`ref` names the OAuth grant or the token), given when they
 *     approve it, withdrawn when they disconnect it.
 *
 * A row is only ever inserted, or has `withdrawn_at` set. The table is the
 * record of what was agreed and when, so nothing rewrites it.
 */

import type { DB } from "../db/db.ts";
import { execute, newId, queryAll, queryOne } from "../db/db.ts";
import { nowIST } from "../core/dates.ts";

export type ConsentPurpose = "notice" | "gmail" | "ai";

export interface ConsentRow {
  id: string;
  member_id: string;
  purpose: ConsentPurpose;
  version: string;
  ref: string | null;
  given_at: string;
  withdrawn_at: string | null;
}

/**
 * The privacy notice's version. Change it whenever the notice's substance
 * changes (src/web/pages/privacy-notice.ts), and every member is asked again
 * on their next visit. A date, so the notice can say which one it is.
 */
export const NOTICE_VERSION = "2026-12-04";

/** The wording of the two purpose consents, by version, so a record can say what was agreed to. */
export const PURPOSE_VERSION = "2026-12-02";

export function hasAcceptedNotice(db: DB, memberId: string, version = NOTICE_VERSION): boolean {
  return queryOne(
    db,
    `SELECT 1 FROM privacy_consents
      WHERE member_id = ? AND purpose = 'notice' AND version = ? AND withdrawn_at IS NULL`,
    memberId, version,
  ) !== null;
}

/** When this member accepted this version, if they did. */
export function noticeAcceptance(db: DB, memberId: string, version = NOTICE_VERSION): ConsentRow | null {
  return queryOne<ConsentRow>(
    db,
    `SELECT * FROM privacy_consents
      WHERE member_id = ? AND purpose = 'notice' AND version = ? AND withdrawn_at IS NULL
      ORDER BY given_at DESC LIMIT 1`,
    memberId, version,
  );
}

export function acceptNotice(db: DB, memberId: string, now: Date = new Date()): boolean {
  if (hasAcceptedNotice(db, memberId)) return false;
  execute(
    db,
    `INSERT INTO privacy_consents (id, member_id, purpose, version, ref, given_at) VALUES (?,?,?,?,?,?)`,
    newId(), memberId, "notice", NOTICE_VERSION, null, nowIST(now),
  );
  return true;
}

/** Record a purpose consent. For `gmail` an earlier live one is closed first: there is one mailbox. */
export function giveConsent(
  db: DB, memberId: string, purpose: "gmail" | "ai", ref: string | null = null, now: Date = new Date(),
): void {
  if (purpose === "gmail") withdrawConsent(db, memberId, "gmail", null, now);
  execute(
    db,
    `INSERT INTO privacy_consents (id, member_id, purpose, version, ref, given_at) VALUES (?,?,?,?,?,?)`,
    newId(), memberId, purpose, PURPOSE_VERSION, ref, nowIST(now),
  );
}

/**
 * Close a live consent. `ref` narrows an `ai` withdrawal to one connection;
 * null closes every live one of that purpose. Returns how many were closed, so
 * a caller logs a withdrawal only when there was something to withdraw.
 */
export function withdrawConsent(
  db: DB, memberId: string, purpose: ConsentPurpose, ref: string | null = null, now: Date = new Date(),
): number {
  return ref === null
    ? execute(
        db,
        `UPDATE privacy_consents SET withdrawn_at = ?
          WHERE member_id = ? AND purpose = ? AND withdrawn_at IS NULL`,
        nowIST(now), memberId, purpose,
      )
    : execute(
        db,
        `UPDATE privacy_consents SET withdrawn_at = ?
          WHERE member_id = ? AND purpose = ? AND ref = ? AND withdrawn_at IS NULL`,
        nowIST(now), memberId, purpose, ref,
      );
}

export function liveConsents(db: DB, memberId: string): ConsentRow[] {
  return queryAll<ConsentRow>(
    db,
    `SELECT * FROM privacy_consents WHERE member_id = ? AND withdrawn_at IS NULL ORDER BY given_at`,
    memberId,
  );
}

/**
 * Close any `ai` consent whose connection has ended some other way: the token
 * expired, the app revoked it, or the member was removed. Withdrawal through
 * Settings closes its own row as it happens; this catches the rest, so the
 * record never shows a consent live for a connection that no longer is.
 * Returns the member and connection of each row it closed.
 */
export function closeEndedAiConsents(db: DB, now: Date = new Date()): { member_id: string; ref: string }[] {
  const stamp = nowIST(now);
  const ended = queryAll<{ id: string; member_id: string; ref: string }>(
    db,
    `SELECT c.id, c.member_id, c.ref FROM privacy_consents c
      WHERE c.purpose = 'ai' AND c.withdrawn_at IS NULL AND c.ref IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM oauth_grants g WHERE g.id = c.ref AND g.revoked_at IS NULL)
        AND NOT EXISTS (
          SELECT 1 FROM api_tokens t WHERE t.id = c.ref AND t.revoked_at IS NULL
             AND (t.expires_at IS NULL OR t.expires_at >= ?))`,
    stamp.slice(0, 10),
  );
  for (const row of ended) {
    execute(db, `UPDATE privacy_consents SET withdrawn_at = ? WHERE id = ?`, stamp, row.id);
  }
  return ended.map(({ member_id, ref }) => ({ member_id, ref }));
}
