/**
 * T31-18 / W30-7 · Rows written onto an account in another currency before
 * that was refused.
 *
 * A transaction takes its amount in its account's own currency. Until
 * ENGINE-80 and ENGINE-90..93, five kinds of screen handed such an account a
 * figure worked out in another currency and it was read as the account's:
 * a ₹1,00,000 loan draw landed in a dollar account as $1,00,000 (₹85,00,000
 * in the budget at 85), a ₹3,98,500 chit prize as $3,98,500, ₹10,000 of
 * shares as $10,000 out, a ₹10,00,000 plot as $10,00,000 out, ₹50,000 lent to
 * family as $50,000 out. Those screens refuse now, so nothing new is written,
 * but what was written stays as it is: re-pricing it would be a guess at what
 * the bank really moved. This finds those rows so Health can list them to be
 * corrected by hand. It reads only; it changes nothing.
 *
 * A row is found by what wrote it (the loan payment, lot or sale it is linked
 * from, the loan draw it credits, the other leg of its transfer with a family
 * arrangement, or the memo those screens write), on an
 * account whose currency differs from the figure's. A row edited since it was
 * written is taken as corrected and only counted.
 */

import type { DB } from "../db/db.ts";
import { queryAll } from "../db/db.ts";
import type { IsoDate } from "../core/dates.ts";
import { baseCurrency } from "./fx.ts";
import { hiddenTransactionSql } from "./member-scope.ts";
import { ASSET_SUBTYPES } from "./assets.ts";

export type ForeignFigureKind = "loan" | "family-loan" | "chit-prize" | "portfolio" | "asset";

export const FOREIGN_FIGURE_LABELS: Record<ForeignFigureKind, string> = {
  loan: "loan money",
  "family-loan": "family lending",
  "chit-prize": "a chit prize",
  portfolio: "a portfolio purchase, sale or dividend",
  asset: "a hand-valued asset bought, added to or sold",
};

export interface ForeignFigureRow {
  transactionId: string;
  kind: ForeignFigureKind;
  date: IsoDate;
  accountId: string;
  accountName: string;
  /** The account's currency, which the figure was read in. */
  currency: string;
  /** The currency the figure was worked out in. */
  figureCurrency: string;
  /** Signed minor units of the account's currency, as the row stands. */
  native: number;
  memo: string | null;
}

export interface ForeignFigureRows {
  /** Still as written. */
  rows: ForeignFigureRow[];
  /** Edited since they were written, so taken as corrected. */
  edited: number;
}

export function foreignFigureRows(db: DB, viewerMemberId: string | null): ForeignFigureRows {
  const base = baseCurrency(db);
  const hidden = hiddenTransactionSql("t", viewerMemberId);
  const columns =
    `t.id AS transactionId, t.date AS date, a.id AS accountId, COALESCE(a.nickname, a.name) AS accountName,
     a.currency AS currency, t.native_amount AS native, t.memo AS memo,
     (t.updated_at <> t.created_at) AS edited`;
  const live = `t.deleted_at IS NULL AND t.native_amount IS NOT NULL AND NOT ${hidden.sql}`;
  type Found = Omit<ForeignFigureRow, "kind" | "figureCurrency"> & { edited: number; figureCurrency?: string };
  const found = new Map<string, ForeignFigureRow & { edited: number }>();
  const take = (kind: ForeignFigureKind, rows: Found[]) => {
    for (const r of rows) {
      if (found.has(r.transactionId)) continue;
      found.set(r.transactionId, { ...r, kind, figureCurrency: r.figureCurrency ?? base });
    }
  };

  // A loan's instalment, prepayment or charge paid from the account.
  take("loan", queryAll<Found>(
    db,
    `SELECT ${columns}, la.currency AS figureCurrency
       FROM loan_payments p
       JOIN loans l ON l.id = p.loan_id
       JOIN accounts la ON la.id = l.account_id
       JOIN transactions t ON t.id = p.transaction_id
       JOIN accounts a ON a.id = t.account_id
      WHERE a.currency <> la.currency AND ${live}`,
    ...hidden.params,
  ));
  // A loan's draw credited to the account.
  take("loan", queryAll<Found>(
    db,
    `SELECT ${columns}, la.currency AS figureCurrency
       FROM loan_disbursements d
       JOIN loans l ON l.id = d.loan_id
       JOIN accounts la ON la.id = l.account_id
       JOIN transactions t ON t.id = d.transaction_id
       JOIN accounts a ON a.id = t.account_id
      WHERE a.currency <> la.currency AND ${live}`,
    ...hidden.params,
  ));
  // Money lent to or repaid by family: the other leg of a transfer with the
  // arrangement's own account.
  take("family-loan", queryAll<Found>(
    db,
    `SELECT ${columns}, oa.currency AS figureCurrency
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       JOIN transactions o ON o.transfer_pair_id = t.transfer_pair_id AND o.id <> t.id AND o.deleted_at IS NULL
       JOIN accounts oa ON oa.id = o.account_id
      WHERE t.transfer_pair_id IS NOT NULL
        AND oa.id IN (SELECT account_id FROM family_loans)
        AND a.currency <> oa.currency AND ${live}`,
    ...hidden.params,
  ));
  // What a lot cost, what a sale brought in, a dividend.
  take("portfolio", queryAll<Found>(
    db,
    `SELECT ${columns}
       FROM transactions t JOIN accounts a ON a.id = t.account_id
      WHERE (t.id IN (SELECT transaction_id FROM lots WHERE transaction_id IS NOT NULL)
          OR t.id IN (SELECT transaction_id FROM holding_events WHERE transaction_id IS NOT NULL))
        AND a.currency <> ? AND ${live}`,
    base, ...hidden.params,
  ));
  // A chit's prize: the memo the prize form writes.
  take("chit-prize", queryAll<Found>(
    db,
    `SELECT ${columns}
       FROM transactions t JOIN accounts a ON a.id = t.account_id
      WHERE t.amount > 0 AND t.transfer_pair_id IS NULL
        AND (t.memo LIKE 'Chit prize, month %' OR t.memo LIKE 'Chit prize: %, month %')
        AND a.currency <> ? AND ${live}`,
    base, ...hidden.params,
  ));
  // A hand-valued asset's cash leg: the memo its three forms write, naming an asset account.
  take("asset", queryAll<Found>(
    db,
    `SELECT ${columns}
       FROM transactions t JOIN accounts a ON a.id = t.account_id
      WHERE t.transfer_pair_id IS NULL
        AND EXISTS (SELECT 1 FROM accounts x
                     WHERE x.kind = 'tracking' AND x.subtype IN (${ASSET_SUBTYPES.map(() => "?").join(",")})
                       AND t.memo IN ('Bought ' || x.name, 'Added to ' || x.name, 'Sold ' || x.name))
        AND a.currency <> ? AND ${live}`,
    ...ASSET_SUBTYPES, base, ...hidden.params,
  ));

  const all = [...found.values()].sort((x, y) => x.date.localeCompare(y.date) || x.transactionId.localeCompare(y.transactionId));
  return {
    rows: all.filter((r) => !r.edited).map(({ edited: _edited, ...row }) => row),
    edited: all.filter((r) => r.edited).length,
  };
}
