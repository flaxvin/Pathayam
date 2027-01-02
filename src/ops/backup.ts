/**
 * R40 · Backup, restore and **verified** recovery.
 *
 * `08` §8 opens with the point of this module: "F15.5 required a backup. That
 * is not the same as being able to recover." So the scheduled job here is not
 * a backup job, it is a *restore verification* job (R40.2) — it restores the
 * most recent backup into a scratch database and compares control totals.
 *
 * Two constraints shape the implementation:
 *
 * - **R40.5** verification runs against a scratch database, never the live
 *   one, and the procedure must make that impossible to get wrong. Here the
 *   scratch handle is opened read-only from a copied file, so a write cannot
 *   reach the live database even by mistake.
 * - **R40.7** a backup must be restorable *without the application*. It is a
 *   plain SQLite file produced by `VACUUM INTO`, readable by the `sqlite3`
 *   CLI, plus a JSON export in an open documented shape.
 *
 * R40.8 (`10` §3.2) adds the failure this module could not otherwise report:
 * if the box is down, no process here is left to fire R40.4's webhook, and the
 * one failure Q24 said must never be silent is silent exactly when it matters.
 * The answer is a heartbeat on *success* to a monitor that alerts on the
 * absence of a ping — see `pingHeartbeat`.
 */

import { DatabaseSync } from "node:sqlite";
import { chmodSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DB } from "../db/db.ts";
import { queryAll, queryOne, queryValue, execute } from "../db/db.ts";
import { nowIST, todayIST } from "../core/dates.ts";
import type { Paise } from "../core/money.ts";
import { formatPaise, allocateByWeight } from "../core/money.ts";
import { isCurrency, exponentOf } from "../core/currency.ts";
import { csvCell } from "../core/csv.ts";

/**
 * R40.2 · What is compared. Record counts per entity plus control totals — if
 * any of these differ, the backup is not a faithful copy and saying "backup
 * succeeded" would be a lie.
 */
export interface ControlTotals {
  counts: Record<string, number>;
  transactionTotal: Paise;
  assignmentTotal: Paise;
  splitTotal: Paise;
  accountOpeningTotal: Paise;
  /** Milliunits across every lot — silent unit loss shows here. */
  lotUnitsTotal: number;
  /** Paise cost basis across every lot. */
  lotCostTotal: Paise;
  /** Paise disbursed across every loan. */
  loanDisbursedTotal: Paise;
  /** Paise across every recorded net-worth snapshot. */
  netWorthSnapshotTotal: Paise;
  /** Q10 · total attachment bytes — a truncated blob shows here. */
  attachmentBytesTotal: number;
  eventCount: number;
  /** Highest event sequence — a truncated log shows up here immediately. */
  maxEventSeq: number;
}

/*
 * Every durable household table.
 *
 * This is the set the export carries (F15) and the set restore-verification
 * counts (R40.2). It was originally the P0 budget engine only; loans, assets,
 * goals, family lending and month-close were added later and — until they were
 * added here — a backup could silently drop the entire portfolio and still pass
 * verification. The seam between "the budget" and "everything the app stores"
 * is exactly where that drift happens, so this list is now the authority.
 *
 * Deliberately absent (see EPHEMERAL below): security, session and operational
 * tables, which legitimately differ between a snapshot and now and are not
 * household data to restore.
 */
export const COUNTED_TABLES = [
  // Budget engine
  "budgets",
  "members", "accounts", "cards", "card_statements", "card_cycle_changes", "category_groups", "categories", "assignments",
  "held_for_next_month", "targets", "payees", "payee_aliases",
  "transactions", "transaction_splits", "tags", "transaction_tags",
  "import_batches", "staged_transactions", "rules", "reconciliations", "schedules",
  "events",
  // Loans (06)
  "loans", "loan_disbursements", "loan_payments", "loan_rates", "loan_statements",
  // Assets & net worth (07)
  "instruments", "holdings", "lots", "holding_events", "prices", "fx_rates",
  "asset_valuations", "net_worth_snapshots",
  // Family lending, goals, month-close, saved state
  "family_loans", "goals", "goal_categories", "month_closes",
  // 15 §4A · Amounts one budget let go. Household data, and the only record of
  // why a balance between two people closed.
  "even_calls",
  "settings_kv", "digest_mutes",
  // Q10 · receipts. The bytes live in this table, so backup covers them.
  "attachments",
  "tax_declarations", "tax_payments",
  // LOSSES-1 · Capital losses brought forward, entered by hand.
  "tax_loss_carry_forward",
  // TAX-AIS · What the member's AIS said, as figures. Parent before lines.
  "ais_imports", "ais_lines",
  "schedule_splits",
  // INSURANCE-1 · The policy register.
  "insurance_policies",
  // DEPOSITS · A deposit's terms; its value is computed from them.
  "deposit_terms",
  // CAS-NPS · Which retirement account is an NPS account, and its schemes.
  "nps_accounts", "nps_scheme_balances",
  // EPF-2 · An EPF's member IDs and the two facts its PF-interest note reads.
  "epf_accounts", "epf_member_ids",
  // NRI-1/2 · NRE/NRO/FCNR tags, and each member's days in India.
  "account_residence_tags", "member_residency", "member_stays",
  // DPDP · What each member agreed to on a hosted instance, and when. The
  // record that the processing was consented to, so it travels and restores.
  "privacy_consents",
  // RSU-1 · Employee share grants, their vests, SBI TT buying rates entered
  // by hand, and each member's choices for the tax estimate.
  "equity_grants", "equity_vests", "tt_buying_rates", "foreign_income_choices",
  // FORECAST-1 · Saved what-if scenarios. Never the ledger, but the
  // household's own planning, so it travels and restores.
  "forecast_scenarios",
  // LEDGERS-1 · Gold rates and jewellery, chits, domestic help and gifts.
  "gold_rates", "jewellery", "chits", "chit_months", "helpers", "helper_entries", "gifts",
];

/**
 * Tables the export and control totals deliberately skip.
 *
 * `NEVER_EXPORTED` (statement identity, Gmail token) are secrets. The rest are
 * ephemeral or operational — a session, a rate-limit attempt, an idempotency
 * key, a job run, a price-fetch log — none of which is household data and all
 * of which legitimately change between a backup and its verification, so
 * counting them would raise false failures.
 */
export const EPHEMERAL = [
  "sessions", "api_tokens", "auth_attempts", "idempotency_keys",
  "job_runs", "price_fetches",
  // A password link (src/auth/setup-links.ts) is a credential like a session:
  // only its hash is stored, it lives 72 hours, and it is nobody's household
  // data. Kept out of the export with sessions and tokens, and not counted —
  // one made or used between a backup and its check is not a lost record.
  "password_setup_links",
  // REVIEW-3 · An upload waiting for its "Import these rows": a day at most,
  // and only its uploader's. Confirmed, its rows are in staged_transactions.
  "import_previews",
  // OAUTH · AI app connections: a registration, an approval and the hashes of
  // its codes and refresh tokens. Credentials like a session, and not
  // household data; a restored copy asks each app to connect again.
  "oauth_clients", "oauth_grants", "oauth_codes", "oauth_refresh_tokens",
  // AI-4 · Which questions an AI connection asked. Operational like
  // request_failures, tied to tokens that are not exported either, and pruned
  // to 90 days; an export that travels should not carry it.
  "ai_access_log",
  // AIW · What an AI connection suggested and a member has not yet decided.
  // Tied to connections, which are not exported; an approved one is in the
  // event log as the change it made, and that is what travels.
  "ai_suggestions",
  // B66 · Operational: a failed request's path and stack. Useful at 2am, not
  // household data, and it would put a stack trace in an export that travels.
  "request_failures",
  // B74 · Derived. The rollup is a summary of the ledger that is already
  // exported, it rebuilds itself on the next read, and it legitimately differs
  // between a backup and its verification — counting it would raise a false
  // failure, and exporting it would ship a cache.
  "month_rollups", "month_rollup_state",
  // DPDP · The operator's security log and the erasure requests. Operational,
  // not household data, and both change between a backup and its check. An
  // export must not carry client addresses; restore.ts carries both across
  // from the database it replaces, so a restore never forgets an erasure.
  "security_log", "erasure_requests",
];

/**
 * OPS-40 · Each magnitude total as the table and column it sums, so the JSON
 * restore can check a file's totals on a database at the file's own schema
 * version (where a table added since may not exist yet) with the same list.
 */
export const CONTROL_SUMS = {
  transactionTotal: ["transactions", "amount"],
  assignmentTotal: ["assignments", "amount"],
  splitTotal: ["transaction_splits", "amount"],
  accountOpeningTotal: ["accounts", "opening_balance"],
  lotUnitsTotal: ["lots", "units"],
  lotCostTotal: ["lots", "cost"],
  loanDisbursedTotal: ["loan_disbursements", "amount"],
  netWorthSnapshotTotal: ["net_worth_snapshots", "net_worth"],
  attachmentBytesTotal: ["attachments", "size"],
} as const satisfies Record<string, readonly [string, string]>;

export function controlTotals(db: DB | DatabaseSync): ControlTotals {
  const handle = db as DB;
  const counts: Record<string, number> = {};
  for (const table of COUNTED_TABLES) {
    counts[table] = queryValue<number>(handle, `SELECT COUNT(*) FROM ${table}`) ?? 0;
  }
  const sums = {} as Record<keyof typeof CONTROL_SUMS, number>;
  for (const [key, [table, column]] of Object.entries(CONTROL_SUMS)) {
    sums[key as keyof typeof CONTROL_SUMS] =
      queryValue<number>(handle, `SELECT COALESCE(SUM(${column}),0) FROM ${table}`) ?? 0;
  }

  return {
    counts,
    ...(sums as unknown as Omit<ControlTotals, "counts" | "eventCount" | "maxEventSeq">),
    eventCount: queryValue<number>(handle, `SELECT COUNT(*) FROM events`) ?? 0,
    maxEventSeq: queryValue<number>(handle, `SELECT COALESCE(MAX(seq),0) FROM events`) ?? 0,
  };
}

export interface BackupResult {
  path: string;
  bytes: number;
  at: string;
  totals: ControlTotals;
}

/**
 * R40.1 · Take a backup.
 *
 * `VACUUM INTO` writes a consistent snapshot even while the app is serving
 * requests, and produces an ordinary SQLite file with no journal to reassemble
 * — which is what makes R40.7 true rather than aspirational.
 */
export function createBackup(db: DB, backupDir: string, now = new Date()): BackupResult {
  /*
   * WEB-4 · A backup is the whole household — PAN and date of birth from a
   * statement password, card digits, a Gmail refresh token when SECRETS_KEY is
   * unset — and under the usual umask it was written 0644 in a 0755 folder,
   * readable by every account on a shared box. Owner only, as the ACME files
   * already are. A folder that exists keeps the mode its operator gave it.
   */
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });

  const stamp = nowIST(now).replace(/[:.]/g, "-").replace("+05-30", "IST");
  const path = join(backupDir, `budget-${stamp}.sqlite`);

  // The path is interpolated because SQLite does not accept a bound parameter
  // here; it is built from a timestamp and configuration, never user input.
  db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
  chmodSync(path, 0o600);

  return {
    path,
    bytes: statSync(path).size,
    at: nowIST(now),
    totals: controlTotals(db),
  };
}

/**
 * OPS-1 · The names createBackup writes (`budget-<IST stamp>.sqlite`). Only
 * these are backups. Every other *.sqlite was counted once, so a BACKUP_DIR
 * set to the data folder made the live database the newest "backup": "Back up
 * now" was refused for good, pruning could delete it, and `restore --latest`
 * renamed it away and then had nothing to copy. config.ts refuses that layout
 * at startup; this keeps any other stray file out as well.
 */
export const BACKUP_FILE = /^budget-.+\.sqlite$/;

export function listBackups(backupDir: string): { path: string; bytes: number; mtime: Date }[] {
  try {
    return readdirSync(backupDir)
      .filter((f) => BACKUP_FILE.test(f))
      .flatMap((f) => {
        const path = join(backupDir, f);
        const stat = statSync(path);
        return stat.isFile() ? [{ path, bytes: stat.size, mtime: stat.mtime }] : [];
      })
      .sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
  } catch {
    return [];
  }
}

/**
 * Weekly 18-11 #4 · "Back up now" waits ten minutes after the newest backup,
 * scheduled or manual. Each press was a full copy: on self-host fourteen
 * presses pushed out every earlier day (keep newest 14), and on a hosted plan
 * every press inside two days was kept. A copy minutes old already holds what
 * a new one would.
 */
export const MANUAL_BACKUP_GAP_MS = 10 * 60 * 1000;

/** Why a manual backup is not taken now, in plain words, or null when it may be. */
export function manualBackupTooSoon(backupDir: string, now = new Date()): string | null {
  const newest = listBackups(backupDir)[0];
  if (!newest) return null;
  const age = now.getTime() - newest.mtime.getTime();
  // A copy stamped in the future (a clock moved back) does not block for ever.
  if (age < 0 || age >= MANUAL_BACKUP_GAP_MS) return null;
  const minutes = Math.floor(age / 60_000);
  const ago = minutes < 1 ? "less than a minute ago" : minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  const at = nowIST(newest.mtime).slice(11, 16);
  const next = nowIST(new Date(newest.mtime.getTime() + MANUAL_BACKUP_GAP_MS)).slice(11, 16);
  return `No new backup taken: the last one was taken ${ago}, at ${at}, and already holds everything. ` +
    `Another can be taken from ${next}.`;
}

export function pruneBackups(backupDir: string, keep = 14): number {
  const backups = listBackups(backupDir);
  let removed = 0;
  for (const backup of backups.slice(keep)) {
    try {
      unlinkSync(backup.path);
      removed++;
    } catch {
      // A backup that cannot be removed is not a reason to fail the job.
    }
  }
  return removed;
}

/**
 * PLAN-1 · BACKUP_RETENTION_DAYS. The hosted plans promise a point in the past
 * can be restored from up to 30, 90 or 365 days back. A backup is taken every
 * six hours, so keeping all of them for a year is 1,460 copies of the
 * database; instead every backup from the last two days is kept, then the
 * newest of each day (IST) back to the limit. The newest backup is never
 * removed, however old — a box that has been down a month still has one.
 */
export function pruneBackupsByAge(backupDir: string, retentionDays: number, now = new Date()): number {
  const backups = listBackups(backupDir); // newest first
  const DAY = 24 * 60 * 60 * 1000;
  const recent = now.getTime() - 2 * DAY;
  const oldest = now.getTime() - retentionDays * DAY;
  const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const daysKept = new Set<string>();
  let removed = 0;
  backups.forEach((backup, i) => {
    const t = backup.mtime.getTime();
    let keep: boolean;
    if (i === 0) keep = true;
    else if (t < oldest) keep = false;
    else if (t >= recent) keep = true;
    else keep = !daysKept.has(istDay(backup.mtime));
    if (keep) {
      daysKept.add(istDay(backup.mtime));
      return;
    }
    try {
      unlinkSync(backup.path);
      removed++;
    } catch {
      // A backup that cannot be removed is not a reason to fail the job.
    }
  });
  return removed;
}

export interface VerificationResult {
  ok: boolean;
  at: string;
  backupPath: string | null;
  /** R40.3: "14 entities, all control totals matched." */
  entitiesChecked: number;
  mismatches: string[];
  live: ControlTotals | null;
  restored: ControlTotals | null;
  summary: string;
}

/**
 * R40.2 · Restore the most recent backup into a scratch database and compare.
 *
 * The scratch handle is opened **read-only**, so nothing this function does
 * can reach the live database — R40.5 asks for a procedure that is impossible
 * to get wrong, and the safest way to guarantee that is to make the write
 * impossible rather than merely unlikely.
 */
export function verifyRestore(db: DB, backupDir: string): VerificationResult {
  const at = nowIST();
  const backups = listBackups(backupDir);
  const latest = backups[0];

  if (!latest) {
    return {
      ok: false, at, backupPath: null, entitiesChecked: 0,
      mismatches: ["There is no backup to restore."],
      live: null, restored: null,
      summary: "No backup found. Nothing has been verified.",
    };
  }

  const live = controlTotals(db);
  // The handle opens lazily, so corruption surfaces on the first query rather
  // than on construction — both have to be inside the guard, or a truncated
  // file would take the job down instead of being reported as a bad backup.
  let scratch: DatabaseSync | null = null;
  try {
    scratch = new DatabaseSync(latest.path, { readOnly: true });
    const restored = controlTotals(scratch);
    const mismatches: string[] = [];

    for (const table of COUNTED_TABLES) {
      const a = live.counts[table] ?? 0;
      const b = restored.counts[table] ?? 0;
      // A backup is taken before later writes land, so the restored copy may
      // legitimately hold *fewer* rows. More rows means something is wrong.
      if (b > a) mismatches.push(`${table}: backup has ${b} rows, live has ${a}`);
    }

    const compare = (name: string, liveValue: number, restoredValue: number) => {
      if (liveValue === restoredValue) return;
      // Only flag a control total that cannot be explained by writes since the
      // snapshot; an equal row count with a different sum cannot.
      if (live.counts.transactions === restored.counts.transactions) {
        mismatches.push(
          `${name}: backup ${formatPaise(restoredValue)}, live ${formatPaise(liveValue)}` +
            ` with the same row count — the copy is not faithful`,
        );
      }
    };
    compare("sum of all transactions", live.transactionTotal, restored.transactionTotal);
    compare("sum of all splits", live.splitTotal, restored.splitTotal);
    if (live.counts.assignments === restored.counts.assignments) {
      compare("sum of all assignments", live.assignmentTotal, restored.assignmentTotal);
    }

    // The portfolio and loan magnitudes, guarded on their own row counts so a
    // lot or disbursement written after the snapshot cannot raise a false
    // failure. Without these, a restore that kept every lot row but zeroed its
    // units would pass.
    const totalIf = (
      countTable: string, name: string, liveValue: number, restoredValue: number,
    ) => {
      if ((live.counts[countTable] ?? 0) === (restored.counts[countTable] ?? 0)
          && liveValue !== restoredValue) {
        mismatches.push(
          `${name}: backup and live differ with the same ${countTable} count — the copy is not faithful`,
        );
      }
    };
    totalIf("lots", "total units held", live.lotUnitsTotal, restored.lotUnitsTotal);
    totalIf("lots", "total cost basis", live.lotCostTotal, restored.lotCostTotal);
    totalIf("loan_disbursements", "total loan disbursed", live.loanDisbursedTotal, restored.loanDisbursedTotal);
    totalIf("net_worth_snapshots", "net-worth history", live.netWorthSnapshotTotal, restored.netWorthSnapshotTotal);
    totalIf("attachments", "receipt bytes", live.attachmentBytesTotal, restored.attachmentBytesTotal);

    // Event log integrity: no event may be lost, or R37.3's replay guarantee
    // no longer holds.
    const gaps = queryValue<number>(
      scratch as unknown as DB,
      `SELECT COUNT(*) FROM (SELECT seq FROM events) WHERE seq < 1`,
    ) ?? 0;
    if (gaps > 0) mismatches.push("the event log contains invalid sequence numbers");
    /*
     * SECURITY-OPS-23 · This read `maxEventSeq < eventCount`, which unique
     * positive sequence numbers can never satisfy — a lost event makes the
     * maximum *larger* than the count — so a backup missing events passed as
     * "all control totals matched", and the row-count rule excused it as
     * writes since the snapshot. Nothing deletes an event, so every event live
     * holds up to the backup's highest seq must be in the backup too. Measured
     * against live rather than against 1..max, so it is the copy being judged,
     * not the history.
     */
    if (restored.eventCount > 0) {
      const liveThrough = queryValue<number>(
        db, `SELECT COUNT(*) FROM events WHERE seq <= ?`, restored.maxEventSeq,
      ) ?? 0;
      if (restored.eventCount < liveThrough) {
        mismatches.push(
          `the event log: backup holds ${restored.eventCount} events through seq ` +
            `${restored.maxEventSeq}, live holds ${liveThrough} — events are missing from the copy`,
        );
      }
    }

    const ok = mismatches.length === 0;
    return {
      ok, at, backupPath: latest.path,
      entitiesChecked: COUNTED_TABLES.length,
      mismatches, live, restored,
      summary: ok
        ? `Restored ${latest.path.split("/").pop()}, ${COUNTED_TABLES.length} entities, all control totals matched.`
        : `Restore verification FAILED: ${mismatches.join("; ")}`,
    };
  } catch (err) {
    return {
      ok: false, at, backupPath: latest.path, entitiesChecked: 0,
      mismatches: [`The backup could not be read: ${(err as Error).message}`],
      live, restored: null,
      summary:
        `The most recent backup could not be read — treat it as unusable. ` +
        `${(err as Error).message}`,
    };
  } finally {
    scratch?.close();
  }
}

/**
 * R40.8 · The dead-man's switch.
 *
 * Pings an external monitor **only on success**. The monitor alerts on the
 * *absence* of a ping, which is what makes this cover the failure R40.4
 * cannot: a box that is down, a tunnel that dropped, or a job that never ran
 * has no process left to report itself.
 *
 * R40.8.2: the alerting path must not depend on any component of this
 * deployment being alive — so nothing here is retried, queued or persisted. A
 * ping that does not arrive *is* the alert.
 *
 * R40.8.4: the monitor's expected interval is the verification schedule plus
 * slack, configured at the monitor rather than here, so one slow run does not
 * page anyone at 2am.
 */
export async function pingHeartbeat(
  heartbeatUrl: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; at: string }> {
  const at = nowIST();
  if (!heartbeatUrl) return { ok: false, at };
  try {
    const response = await fetchImpl(heartbeatUrl, { method: "POST" });
    return { ok: response.ok, at };
  } catch {
    // A missed ping is the signal, so failing to send one is not an error
    // worth escalating here — the monitor will notice.
    return { ok: false, at };
  }
}

/**
 * R40.4 · A failed or skipped verification alerts through the configured
 * channel, not merely a log line. Q24 narrowed outbound alerts to exactly this
 * one failure class, because it is the one where silence loses data.
 */
export async function reportFailure(
  webhookUrl: string | null,
  result: VerificationResult,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (!webhookUrl) return false;
  try {
    const response = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // No financial values in the payload beyond the totals that are the
      // point of the alert; nothing identifying a payee or a person.
      body: JSON.stringify({
        event: "restore-verification-failed",
        at: result.at,
        backup: result.backupPath,
        mismatches: result.mismatches,
        summary: result.summary,
      }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Job bookkeeping, for the health page (F27.1)
// ---------------------------------------------------------------------------

export function recordJobRun(
  db: DB, job: string, status: "ok" | "failed" | "skipped", detail: string,
): void {
  const now = nowIST();
  execute(
    db,
    `INSERT INTO job_runs (job, started_at, finished_at, status, detail) VALUES (?,?,?,?,?)`,
    job, now, now, status, detail,
  );
}

export interface JobStatus {
  job: string;
  lastRun: string | null;
  status: string | null;
  detail: string | null;
}

export function lastJobRun(db: DB, job: string): JobStatus {
  const row = queryOne<{ started_at: string; status: string; detail: string | null }>(
    db, `SELECT * FROM job_runs WHERE job = ? ORDER BY started_at DESC LIMIT 1`, job,
  );
  return {
    job,
    lastRun: row?.started_at ?? null,
    status: row?.status ?? null,
    detail: row?.detail ?? null,
  };
}

/** How often the housekeeping tick backs up and verifies: every six hours. */
export const BACKUP_EVERY_MS = 6 * 60 * 60 * 1000;

/**
 * TD3-1 · Whether the scheduled backup is due: no restore verification that
 * passed in the last six hours. The housekeeping tick runs a minute after
 * every start (B51), and an on-demand instance is now woken every hour, so
 * backing up on every start wrote twenty-four copies a day, each kept for the
 * plan's whole retention. A start within six hours of a verified backup skips
 * it; a failed or missing one is still retried at once.
 */
export function backupDue(db: DB, now: Date = new Date(), everyMs: number = BACKUP_EVERY_MS): boolean {
  const last = queryOne<{ started_at: string }>(
    db,
    `SELECT started_at FROM job_runs WHERE job = 'restore-verification' AND status = 'ok'
      ORDER BY started_at DESC LIMIT 1`,
  );
  if (!last) return true;
  const at = new Date(last.started_at).getTime();
  if (Number.isNaN(at)) return true;
  // A clock that went backwards (a stamp in the future) is not a reason to
  // stop backing up. The quarter-hour of slack keeps the six-hourly interval,
  // which starts a minute before the leading tick, from skipping its own turn.
  return at > now.getTime() || now.getTime() - at >= everyMs - 15 * 60 * 1000;
}

/** The whole scheduled job: back up, verify, prune, alert on failure. */
export async function runBackupJob(
  db: DB,
  opts: {
    backupDir: string;
    webhookUrl: string | null;
    /** R40.8: external monitor pinged on success. */
    heartbeatUrl?: string | null;
    keep?: number;
    /** PLAN-1 · When set, prune by age instead of by count. */
    retentionDays?: number | null;
    fetchImpl?: typeof fetch;
  },
): Promise<VerificationResult> {
  let backup: BackupResult;
  try {
    backup = createBackup(db, opts.backupDir);
    recordJobRun(db, "backup", "ok", `${backup.path} (${backup.bytes} bytes)`);
  } catch (err) {
    const message = `Backup failed: ${(err as Error).message}`;
    recordJobRun(db, "backup", "failed", message);
    const result: VerificationResult = {
      ok: false, at: nowIST(), backupPath: null, entitiesChecked: 0,
      mismatches: [message], live: null, restored: null, summary: message,
    };
    await reportFailure(opts.webhookUrl, result, opts.fetchImpl);
    return result;
  }

  const verification = verifyRestore(db, opts.backupDir);
  recordJobRun(db, "restore-verification", verification.ok ? "ok" : "failed", verification.summary);

  if (verification.ok) {
    // R40.8.1: the heartbeat goes out only when the restore actually verified.
    // Pinging on a failed run would tell the monitor everything is fine.
    const beat = await pingHeartbeat(opts.heartbeatUrl ?? null, opts.fetchImpl);
    recordJobRun(
      db, "heartbeat",
      beat.ok ? "ok" : opts.heartbeatUrl ? "failed" : "skipped",
      beat.ok
        ? "Acknowledged by the external monitor."
        : opts.heartbeatUrl
          ? "The monitor could not be reached. It will alert on the missing ping."
          : "No heartbeat monitor configured.",
    );
  } else {
    await reportFailure(opts.webhookUrl, verification, opts.fetchImpl);
  }

  /*
   * WEB-5 · Only after a backup that restored. Pruning counts every file, so a
   * run of unverifiable backups (a full disk, a corrupt copy) pushed the last
   * good ones out: fourteen failed runs, three and a half days, left nothing
   * that restores. Until one verifies, nothing is deleted; the failure has
   * already been reported above.
   */
  if (verification.ok) pruneForRetention(opts.backupDir, opts.retentionDays ?? null, opts.keep);
  return verification;
}

/**
 * The one pruning rule, for the scheduled job and "Back up now" alike: by age
 * when the plan sets BACKUP_RETENTION_DAYS, else the newest `keep`.
 */
export function pruneForRetention(backupDir: string, retentionDays: number | null, keep?: number): number {
  return retentionDays ? pruneBackupsByAge(backupDir, retentionDays) : pruneBackups(backupDir, keep);
}

// ---------------------------------------------------------------------------
// F15 · Export
// ---------------------------------------------------------------------------

/**
 * F15.1 · The complete budget in one action, in an open documented format, and
 * re-importable into this app (F15.2): `restore.ts --from-json <file>` loads a
 * household export into a fresh database (src/ops/restore-json.ts). Includes
 * the event log (R37.5).
 */
/**
 * `10` §3.6 · Never exported, whatever else is.
 *
 * F15 exports the whole budget in one action so it can be carried elsewhere,
 * and that is exactly why this table must not be in it: a PAN and a date of
 * birth are not budget data, and an export travels — to another machine, a
 * cloud drive, an email. The values stay on the server that needs them.
 *
 * `member_passwords` is here for the same reason and a sharper one. A scrypt
 * hash is not a password, but it is an offline guessing target, and an export
 * is the most portable thing this app produces. It is also simply not budget
 * data: restoring somebody's ledger on a new machine should not carry their
 * credentials along with it.
 */
// IMP-18 · `card_number_digits` holds up to eight of a card's trailing digits,
// a statement-password ingredient like the identity: kept on the server only.
export const NEVER_EXPORTED = [
  "statement_identity", "gmail_connections", "member_passwords", "card_number_digits",
  // GMAIL-BYO · a household's own Google client secret, sealed but still a credential.
  "gmail_clients",
  // FWD · the address's token lets mail into Review; and forwarded mail, even
  // its subject lines and a sealed locked statement, is held 90 days at most
  // and is not budget data. A restored copy makes a new address.
  "forwarding_addresses", "forwarded_mail", "forwarded_statements",
];

export function exportEverything(db: DB): Record<string, unknown> {
  const tables = [...COUNTED_TABLES, "household", "import_profiles", "rule_applications", "review_dismissals"]
    .filter((table) => !NEVER_EXPORTED.includes(table));
  const data: Record<string, unknown> = {};
  for (const table of tables) {
    const rows = queryAll<Record<string, unknown>>(db, `SELECT * FROM ${table}`);
    // Q10 / F15.1 · attachments are part of the export, but their bytes are a
    // BLOB — base64 it so the JSON is valid and portable rather than a raw byte
    // array. Everything else is scalar already.
    if (table === "attachments") {
      for (const row of rows) {
        if (row.bytes instanceof Uint8Array) {
          row.bytes = Buffer.from(row.bytes).toString("base64");
        }
      }
    }
    data[table] = rows;
  }

  return {
    format: "pathayam-export",
    version: 1,
    /*
     * OPS-40 · The database's schema version (PRAGMA user_version), so a
     * restore loads the rows into the schema they were written under and then
     * migrates them forward, as it would a backup.
     */
    schemaVersion: queryValue<number>(db, "PRAGMA user_version") ?? 0,
    exportedAt: nowIST(),
    exportedOn: todayIST(),
    // Documented inline so the file explains itself years later, without this
    // codebase to hand — the point of F15.2 and R40.7.
    notes: {
      amounts: "Integer paise. 100 paise = 1 rupee. Never floating point.",
      dates: "Civil dates as YYYY-MM-DD, evaluated in IST.",
      months: "Budget months as YYYY-MM.",
      transactionAmounts:
        "Signed relative to their own account. Negative means money left that account.",
      creditAccounts:
        "A credit account's balance is negative while money is owed. Its payment " +
        "category's activity is the negation of the sum of its transactions.",
      events: "Append-only. The current state of every record is reproducible by replaying these.",
    },
    controlTotals: controlTotals(db),
    data,
  };
}

export function writeExport(db: DB, path: string): { path: string; bytes: number } {
  const payload = JSON.stringify(exportEverything(db), null, 2);
  writeFileSync(path, payload, { encoding: "utf8", mode: 0o600 });
  return { path, bytes: Buffer.byteLength(payload) };
}

/** A ledger amount in minor units as a decimal of its currency: -45000 paise is "-450.00". */
function majorUnits(minor: number, code: string): string {
  const exponent = isCurrency(code) ? exponentOf(code) : 2;
  const abs = Math.abs(minor);
  const scale = 10 ** exponent;
  const whole = Math.floor(abs / scale);
  const fraction = exponent === 0 ? "" : `.${String(abs % scale).padStart(exponent, "0")}`;
  return `${minor < 0 ? "-" : ""}${whole}${fraction}`;
}

interface CsvCurrency { ledger: string; account: string; native: number | null; rate: number | null }

/**
 * FX-8 · For each transaction (by id) and each account's opening balance (by
 * "opening:<account id>"), its currencies and the bank's figure. Null when
 * every budget and every budget account is in rupees.
 */
function foreignCurrencyColumns(db: DB): Map<string, CsvCurrency> | null {
  let rows: { id: string; ledger: string; currency: string; native_amount: number | null; fx_rate: number | null }[];
  try {
    const any = queryAll<{ n: number }>(db,
      `SELECT COUNT(*) AS n FROM budgets WHERE currency <> 'INR'
        UNION ALL
       SELECT COUNT(*) FROM transactions WHERE native_amount IS NOT NULL`);
    if (any.every((r) => r.n === 0)) return null;
    rows = queryAll(db,
      `SELECT t.id, CASE WHEN a.kind = 'tracking' OR b.id IS NULL THEN a.currency ELSE b.currency END AS ledger,
              a.currency, COALESCE(t.native_amount, t.amount) AS native_amount, t.fx_rate
         FROM transactions t JOIN accounts a ON a.id = t.account_id
         LEFT JOIN budgets b ON b.id = a.budget_id
        WHERE t.deleted_at IS NULL
        UNION ALL
       SELECT 'opening:' || a.id, CASE WHEN a.kind = 'tracking' OR b.id IS NULL THEN a.currency ELSE b.currency END,
              a.currency, COALESCE(a.opening_balance_native, a.opening_balance), a.opening_fx_rate
         FROM accounts a LEFT JOIN budgets b ON b.id = a.budget_id`);
  } catch (e) {
    // A database from before migrations 0079/0080 is rupees throughout.
    if (/no such column/.test(String(e))) return null;
    throw e;
  }
  return new Map(rows.map((r) => [r.id, {
    ledger: r.ledger, account: r.currency, native: r.native_amount, rate: r.fx_rate,
  }]));
}

/**
 * F15.3 · CSV of transactions, including the raw imported values.
 *
 * Made to open in a spreadsheet and agree with the app: "amount" is in rupees
 * with two decimals (-450.00), a split transaction is one row per envelope
 * line with that line's amount and category, and each account's opening
 * balance is a row of its own at the top (source "opening"), so a column sum
 * per account is the balance the app shows. It used to write integer paise
 * under the header "amount" (a ₹1,20,000 salary as 12000000), one row for a
 * split with no category, and no openings.
 *
 * Whole-household unless `keep` narrows it — a member's download goes through
 * `exportTransactionsCsvForMember` in member-export.ts, which does.
 */
export function exportTransactionsCsv(
  db: DB,
  keep: (transactionId: string) => boolean = () => true,
  keepAccount: (accountId: string) => boolean = () => true,
): string {
  const openings = queryAll<Record<string, string | number | null>>(
    db,
    `SELECT 'opening:' || a.id AS id, a.id AS account_id, a.opening_date AS date, a.name AS account,
            a.opening_balance AS amount
       FROM accounts a
      WHERE a.opening_balance <> 0
      ORDER BY a.opening_date, a.name`,
  ).filter((row) => keepAccount(String(row.account_id)))
    .map((row): Record<string, string | number | null> => (
      { ...row, memo: "Opening balance", cleared: 1, source: "opening" }
    ));

  const transactions = queryAll<Record<string, string | number | null>>(
    db,
    `SELECT t.id, t.date, a.name AS account, p.name AS payee, c.name AS category,
            t.amount, t.memo, t.cleared, m.name AS owner, t.source, t.is_split,
            t.raw_payee, t.raw_amount, t.raw_date, t.raw_narration
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN payees p ON p.id = t.payee_id
       LEFT JOIN categories c ON c.id = t.category_id
       LEFT JOIN members m ON m.id = t.owner_member_id
      WHERE t.deleted_at IS NULL
      ORDER BY t.date, t.created_at`,
  ).filter((row) => keep(String(row.id)));

  const splitLines = new Map<string, { category: string | null; amount: number; memo: string | null }[]>();
  for (const line of queryAll<{ transaction_id: string; category: string | null; amount: number; memo: string | null }>(
    db,
    `SELECT s.transaction_id, c.name AS category, s.amount, s.memo
       FROM transaction_splits s LEFT JOIN categories c ON c.id = s.category_id
      ORDER BY s.transaction_id, s.sort, s.id`,
  )) {
    const list = splitLines.get(line.transaction_id) ?? [];
    list.push(line);
    splitLines.set(line.transaction_id, list);
  }

  const headers = [
    "date", "account", "payee", "category", "amount", "memo", "cleared", "owner",
    "source", "raw_payee", "raw_amount", "raw_date", "raw_narration",
  ];

  /*
   * FX-8 · A household with anything in another currency gets four more
   * columns: the currency "amount" is in (the budget's), the account's own,
   * the bank's figure in it and the rate fixed on the date. A rupee-only
   * household's file has none of them.
   */
  const currencies = foreignCurrencyColumns(db);
  if (currencies) headers.push("currency", "account_currency", "account_amount", "fx_rate");

  const out: Record<string, string | number | null>[] = [];
  const emit = (row: Record<string, string | number | null>, ledgerMinor: number, nativeMinor: number | null) => {
    const fx = currencies?.get(String(row.id));
    out.push({
      ...row,
      amount: majorUnits(ledgerMinor, fx?.ledger ?? "INR"),
      ...(fx ? {
        currency: fx.ledger, account_currency: fx.account,
        account_amount: nativeMinor === null ? null : majorUnits(nativeMinor, fx.account),
        fx_rate: fx.rate,
      } : {}),
    });
  };
  for (const row of [...openings, ...transactions]) {
    const id = String(row.id);
    const amount = Number(row.amount);
    const native = currencies?.get(id)?.native ?? null;
    const lines = row.is_split ? splitLines.get(id) ?? [] : [];
    const sum = lines.reduce((n, l) => n + l.amount, 0);
    /*
     * One row per envelope line. The lines are kept in the budget's currency
     * and add up to the transaction; in a foreign account the bank's figure
     * is shared between them in proportion, to the last unit. Lines that do
     * not add up to either figure are not guessed at: the transaction is
     * written whole, with no category, as it always was.
     */
    const inLedger = lines.length > 0 && sum === amount;
    const inNative = !inLedger && lines.length > 0 && native !== null && sum === native;
    if (!inLedger && !inNative) {
      emit(row, amount, native);
      continue;
    }
    const weights = lines.map((l) => Math.abs(l.amount));
    const other = inLedger
      ? (native === null ? null : allocateByWeight(native as Paise, weights))
      : allocateByWeight(amount as Paise, weights);
    lines.forEach((line, i) => emit(
      { ...row, category: line.category, memo: line.memo ?? row.memo ?? null },
      inLedger ? line.amount : other![i]!,
      inLedger ? (other ? other[i]! : null) : line.amount,
    ));
  }

  return [
    headers.join(","),
    ...out.map((row) => headers.map((h) => csvCell(row[h])).join(",")),
  ].join("\n");
}
