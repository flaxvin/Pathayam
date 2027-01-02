/**
 * F15 / 15 · The export a member downloads, which is not the operator's backup.
 *
 * There are two ways the household's data leaves the database, and they had
 * been one function:
 *
 * - **The operator's backup** (`createBackup`, `exportEverything`,
 *   `writeExport`, `restore.ts`) — the whole household, every member's private
 *   budget included, because a backup that silently left out somebody's
 *   accounts would restore a household missing its money. It runs on the
 *   server, from the scheduled job or the command line, and never through a
 *   member's browser.
 * - **A member's export** (`/export.json`, `/export.csv`) — what one signed-in
 *   person can carry off. It called `exportEverything(db)` too, so Priya's
 *   download held Ravi's private ₹3,00,000 savings account, his personal
 *   budget's envelopes, all four of his therapy-clinic payments, his private
 *   subscription, goal and demat — and control totals over the whole household,
 *   so even with the rows removed his balance fell out by subtraction.
 *
 * This is the second, and only the second: the same file shape, filtered to
 * what the member could read on screen, with control totals recomputed over
 * what is actually in the file. The backup is untouched.
 */

import type { DB } from "../db/db.ts";
import { exportEverything, exportTransactionsCsv } from "./backup.ts";
import { memberScope, type MemberScope } from "../domain/member-scope.ts";
import { eventVisibility } from "../domain/event-visibility.ts";
import { visiblePayeeIds } from "../domain/transactions.ts";
import { getEvent } from "../core/events.ts";
import { buildHandbook } from "../domain/handbook.ts";

type Row = Record<string, unknown>;

/*
 * References that are incidental to a row the member may otherwise see. A
 * household loan repaid from a private account is still the household's loan,
 * and a household payee whose default account is somebody's private one is
 * still the household's DMart — so the reference is blanked rather than the
 * row dropped. Every other reference to something hidden drops the row.
 */
const REDACT: Record<string, string[]> = {
  payees: ["default_account_id"],
  /*
   * WEB-30 · An account a member shares with the household while it sits in
   * their own budget: everyone sees it and its transactions on screen, but its
   * row named that hidden budget and was dropped, so the file held the
   * transactions of an account it did not hold. Likewise a household loan paid
   * from somebody's private envelope.
   */
  accounts: ["budget_id"],
  loans: ["repayment_account_id", "payment_category_id"],
  /*
   * WEB-31 · The household leg of a transfer with somebody's private account
   * is on every member's register and in their CSV; its pair id is hidden, and
   * the leg was left out of their JSON, so the shared account did not balance.
   */
  transactions: ["transfer_pair_id"],
  loan_disbursements: ["destination_account_id", "transaction_id"],
  // WEB-32 · A household loan's instalments, listed on its page to everyone,
  // were dropped when paid from somebody's private account.
  loan_payments: ["transaction_id"],
  even_calls: ["giving_category_id", "giving_budget_id"],
  categories: ["commits_to_budget_id"],
  reconciliations: ["adjustment_transaction_id"],
  asset_valuations: ["proceeds_transaction_id"],
};

/** Rows that belong to one member, whatever they reference. */
const PER_MEMBER: Record<string, string> = {
  tax_declarations: "member_id",
  tax_payments: "member_id",
  // LOSSES-1 · Losses brought forward, as the member entered them.
  tax_loss_carry_forward: "member_id",
  ais_imports: "member_id",
  ais_lines: "member_id",
  digest_mutes: "member_id",
  review_dismissals: "member_id",
  // DPDP · Their own consents, not another member's.
  privacy_consents: "member_id",
  // RSU-1 · Whether their own tax estimate adds the perquisite and dividends.
  foreign_income_choices: "member_id",
  // NRI-2 · Their own days in India and the facts the residence test reads.
  member_residency: "member_id",
  member_stays: "member_id",
};

export function exportForMember(db: DB, memberId: string): Record<string, unknown> {
  const full = exportEverything(db) as Record<string, unknown> & { data: Record<string, Row[]> };
  const scope = memberScope(db, memberId);
  const canSeeEvent = eventVisibility(db, memberId);
  const payees = visiblePayeeIds(db, memberId);
  /*
   * WEB-3 · A tag, like a payee, is a household-wide name that says where
   * somebody spent when it has only ever been on rows the member cannot see.
   * Its row names no hidden id, so the rule below kept every one: a tag used
   * only on Ravi's private account was in Priya's file. Kept when it is used
   * nowhere, or on at least one row this member may see.
   */
  const tagged = new Map<string, boolean>();
  for (const link of full.data.transaction_tags ?? []) {
    const tag = String(link.tag_id);
    const seen = !scope.transactions.has(String(link.transaction_id));
    tagged.set(tag, (tagged.get(tag) ?? false) || seen);
  }

  const data: Record<string, Row[]> = {};
  for (const [table, rows] of Object.entries(full.data)) {
    data[table] = rows.filter((row) => table !== "tags" || tagged.get(String(row.id)) !== false)
      .filter((row) => keep(db, table, row, scope, memberId, payees, canSeeEvent))
      .map((row) => redact(table, row, scope));
  }

  return {
    ...full,
    scope: {
      member: memberId,
      note:
        "One member's export: the household's shared budget and this member's own. " +
        "Other members' private accounts and budgets are not in it, and the control " +
        "totals are over what is in this file. The operator's backup is the complete copy.",
    },
    controlTotals: totalsOf(data),
    /*
     * FAMILY-1 · The family handbook as this member reads it on screen: the
     * same rows are in `data`, but this is the list somebody left behind can
     * read without knowing the schema.
     */
    familyHandbook: buildHandbook(db, memberId),
    data,
  };
}

function keep(
  db: DB, table: string, row: Row, scope: MemberScope, memberId: string,
  payees: Set<string>, canSeeEvent: (e: NonNullable<ReturnType<typeof getEvent>>) => boolean,
): boolean {
  const owner = PER_MEMBER[table];
  if (owner) return row[owner] === null || row[owner] === memberId;
  if (table === "settings_kv" && typeof row.key === "string" && row.key.startsWith("budget.last.")) {
    return row.key === `budget.last.${memberId}`;
  }
  // FORECAST-1 · Somebody else's private what-if is theirs alone.
  if (table === "forecast_scenarios" && row.visibility === "private" && row.member_id !== memberId) return false;
  if (table === "events") {
    const event = getEvent(db, String(row.id));
    return event !== null && canSeeEvent(event);
  }
  if (table === "payees") {
    // A merged-away name travels with the payee it was merged into.
    if (!payees.has(String(row.merged_into_id ?? row.id))) return false;
  }
  if (table === "payee_aliases" && !payees.has(String(row.payee_id))) return false;

  const blanked = new Set(REDACT[table] ?? []);
  for (const [column, value] of Object.entries(row)) {
    if (blanked.has(column)) continue;
    if (column.endsWith("_json") && typeof value === "string") {
      try {
        if (scope.mentionsHidden(JSON.parse(value))) return false;
      } catch { /* not JSON after all; judged as a plain string below */ }
    }
    if (typeof value === "string" && scope.hides(value)) return false;
  }
  return true;
}

function redact(table: string, row: Row, scope: MemberScope): Row {
  const columns = REDACT[table];
  if (!columns) return row;
  const out = { ...row };
  for (const column of columns) {
    if (typeof out[column] === "string" && scope.hides(out[column] as string)) out[column] = null;
  }
  return out;
}

/** The same totals `controlTotals` reports, over the rows in this file only. */
function totalsOf(data: Record<string, Row[]>): Record<string, unknown> {
  const sum = (table: string, column: string): number =>
    (data[table] ?? []).reduce((n, r) => n + (typeof r[column] === "number" ? r[column] as number : 0), 0);
  const counts: Record<string, number> = {};
  for (const [table, rows] of Object.entries(data)) counts[table] = rows.length;
  const events = data.events ?? [];
  return {
    counts,
    transactionTotal: sum("transactions", "amount"),
    assignmentTotal: sum("assignments", "amount"),
    splitTotal: sum("transaction_splits", "amount"),
    accountOpeningTotal: sum("accounts", "opening_balance"),
    lotUnitsTotal: sum("lots", "units"),
    lotCostTotal: sum("lots", "cost"),
    loanDisbursedTotal: sum("loan_disbursements", "amount"),
    netWorthSnapshotTotal: sum("net_worth_snapshots", "net_worth"),
    attachmentBytesTotal: sum("attachments", "size"),
    eventCount: events.length,
    maxEventSeq: events.reduce((n, e) => Math.max(n, Number(e.seq ?? 0)), 0),
  };
}

/** F15.3 · The transactions CSV, holding only what the member can see. */
export function exportTransactionsCsvForMember(db: DB, memberId: string): string {
  const scope = memberScope(db, memberId);
  return exportTransactionsCsv(db, (id) => !scope.transactions.has(id), (id) => !scope.accounts.has(id));
}
