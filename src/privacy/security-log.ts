/**
 * DPDP · The operator's security log on a hosted instance.
 *
 * Rule 6(1)(c) asks for "visibility on the accessing of such personal data,
 * through appropriate logs, monitoring and review", and 6(1)(e) and 8(3) for
 * those logs to be kept for a year (see settings.ts for the source). This is
 * that log for the events that matter to an investigation: who signed in and
 * from where, failed password sign-ins and lockouts (by client address only:
 * the address typed may be anybody's, so it is never written here), consents
 * given and withdrawn, every export and CSV download, erasure requests and
 * their outcome, and AI connections made and ended.
 *
 * What it is not: a record of every page a member read. Ordinary reads by a
 * member are not logged here or anywhere else, and nothing that describes this
 * log may say they are. Reads by an AI connection have their own log
 * (ai/access-log.ts).
 *
 * Rows carry an event kind, a member id, a short detail and a client address.
 * Never an amount, a form body, a query string or a name: the log has to be
 * safe to hand to the person investigating a breach, and it outlives the
 * erasure of the member it mentions, so it holds nothing that would undo that
 * erasure. Written only when HOSTED is on; `noSecurityLog` is the self-hosted
 * stand-in, which records nothing.
 */

import type { DB } from "../db/db.ts";
import { execute, queryAll } from "../db/db.ts";
import { nowIST } from "../core/dates.ts";

export const SECURITY_EVENTS = [
  "sign-in",
  /** SEC-P2 · A wrong password, or an address with none; by client address only. */
  "sign-in-failed",
  /** SEC-P2 · A password sign-in refused because the account is locked. */
  "locked",
  "sign-out",
  "notice-accepted",
  "consent-given",
  "consent-withdrawn",
  "export",
  "erasure-requested",
  /** SEC-P4 · Members emailed about a household erasure, or why they were not. */
  "erasure-notified",
  "erasure-cancelled",
  "erasure-held",
  "erasure-completed",
  "ai-connected",
  "ai-disconnected",
] as const;
export type SecurityEvent = (typeof SECURITY_EVENTS)[number];

export interface SecurityLogRow {
  id: number;
  at: string;
  kind: SecurityEvent;
  member_id: string | null;
  detail: string | null;
  ip_hint: string | null;
}

export interface SecurityLog {
  record(kind: SecurityEvent, entry?: { memberId?: string | null; detail?: string | null; ip?: string | null }): void;
}

/** Details are labels ("password", "gmail"), so anything long is a mistake and is cut. */
const MAX_DETAIL = 200;

export function securityLog(db: DB, now: () => Date = () => new Date()): SecurityLog {
  return {
    record(kind, entry = {}) {
      execute(
        db,
        `INSERT INTO security_log (at, kind, member_id, detail, ip_hint) VALUES (?,?,?,?,?)`,
        nowIST(now()), kind, entry.memberId ?? null,
        entry.detail ? entry.detail.slice(0, MAX_DETAIL) : null,
        entry.ip ? entry.ip.slice(0, 64) : null,
      );
    },
  };
}

/** Self-hosted: the household is its own fiduciary, and nothing is written. */
export const noSecurityLog: SecurityLog = { record() {} };

/** Newest first, for the operator (scripts and the runbook read the table directly too). */
export function listSecurityLog(db: DB, opts: { memberId?: string; limit?: number } = {}): SecurityLogRow[] {
  const limit = opts.limit ?? 200;
  return opts.memberId
    ? queryAll<SecurityLogRow>(db, `SELECT * FROM security_log WHERE member_id = ? ORDER BY id DESC LIMIT ?`, opts.memberId, limit)
    : queryAll<SecurityLogRow>(db, `SELECT * FROM security_log ORDER BY id DESC LIMIT ?`, limit);
}

/**
 * Drop rows older than `retentionDays`. Rule 8(3) asks for a year "after which
 * the Data Fiduciary shall cause such personal data and logs to be erased", so
 * this runs with housekeeping rather than letting the table grow for ever.
 */
export function pruneSecurityLog(db: DB, retentionDays: number, now: Date = new Date()): number {
  const cutoff = nowIST(new Date(now.getTime() - retentionDays * 86_400_000));
  return execute(db, `DELETE FROM security_log WHERE at < ?`, cutoff);
}
