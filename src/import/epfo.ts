/**
 * RATES-4 · Money from EPFO is the household's own provident fund coming out,
 * not income.
 *
 * A PF withdrawal or final settlement lands in the bank by NEFT (and, as
 * EPFO's UPI withdrawals arrive, by UPI) with "EPFO" or "EPF WITHDRAWAL" in
 * the narration. Imported as it stood, it was new money in Ready to Assign
 * and income in every report, while the EPF it came out of kept its full
 * balance: counted twice in net worth until somebody noticed.
 *
 * When the household tracks one EPF account the importer can see, such a
 * credit is staged as a proposed transfer from it. It is only a proposal:
 * a proposed transfer is never auto-approved (IMPORT-1), so it waits in
 * Review, saying why, and approving it or choosing otherwise is the
 * household's call. With no EPF account, or more than one, nothing is
 * guessed and the row is staged as before.
 */

import type { DB } from "../db/db.ts";
import { queryAll } from "../db/db.ts";
import { DERIVED_VALUE_SUBTYPES, hiddenAccountIds } from "../domain/accounts.ts";

/*
 * What banks write for money from EPFO. "EPFO" alone, or EPF followed by a
 * claim word. A bare "EPF" is not enough: it is also the start of other words
 * in an upper-case narration, and an employer's payroll line may mention it.
 */
const EPFO_NARRATION = new RegExp(
  [
    String.raw`\bEPFO\b`,
    String.raw`\bEPF[\s/_-]*(?:WITHDRAWAL|WDL|SETTLEMENT|SETTL|CLAIM|ADVANCE|FINAL|TRANSFER)`,
    String.raw`EMPLOYEES?'?\s*PROVIDENT\s*FUND\s*ORG`,
    String.raw`PROVIDENT\s*FUND\s*ORGANI[SZ]ATION`,
  ].join("|"),
  "i",
);

/** Whether a credit's narration says it came from EPFO. Money out never does. */
export function isEpfoCredit(narration: string | null | undefined, amount: number): boolean {
  return amount > 0 && EPFO_NARRATION.test(narration ?? "");
}

/**
 * The one EPF account a credit into `intoAccountId` can be a transfer from,
 * for this member, or null. An EPF is an open account with deposit terms of
 * kind 'epf', or one named as an EPF / provident fund, that can take a
 * transfer (not one valued only from holdings).
 */
export function epfAccountFor(db: DB, memberId: string | null, intoAccountId: string): string | null {
  const hidden = hiddenAccountIds(db, memberId);
  const candidates = queryAll<{ id: string; name: string; subtype: string; epf_terms: number }>(
    db,
    `SELECT a.id, a.name, a.subtype,
            CASE WHEN d.kind = 'epf' THEN 1 ELSE 0 END AS epf_terms
       FROM accounts a LEFT JOIN deposit_terms d ON d.account_id = a.id
      WHERE a.closed_at IS NULL AND a.id <> ?`,
    intoAccountId,
  ).filter((a) => !hidden.has(a.id) && !DERIVED_VALUE_SUBTYPES.has(a.subtype)
    && (a.epf_terms === 1 || /\bEPF\b|provident\s*fund/i.test(a.name))
    && !/\bPPF\b|public\s*provident/i.test(a.name));
  return candidates.length === 1 ? candidates[0]!.id : null;
}
