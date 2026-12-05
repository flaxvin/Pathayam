/**
 * CAS-NPS · An NPS account: one PRAN, several schemes, and the rules for
 * getting the money out.
 *
 * ## One PRAN, several schemes
 *
 * PFRDA's Multiple Scheme Framework (from 01-10-2025) lets a non-government
 * subscriber hold more than one scheme under the same PRAN, in Tier I and in
 * Tier II. Here the PRAN is one 'retirement' tracking account, valued like any
 * other by a dated valuation, and `nps_scheme_balances` says what each scheme
 * in it held on a statement's date. A CAS gives units and NAV, never what they
 * cost, so this is a snapshot and not a set of lots: no gain is invented.
 *
 * ## The exit rules
 *
 * Read 02-12-2026 from PFRDA's press release of 19-12-2025, "Key changes in
 * Exit Regulations" (the PFRDA (Exits and Withdrawals under the National
 * Pension System) (Amendment) Regulations, 2025), as mirrored at
 * https://www.gconnect.in/gc22/wp-content/uploads/2025/12/Press-Release-Key-changes-Exit-Regulations-.pdf
 * and cross-checked against Business Standard, 16-12-2025,
 * https://www.business-standard.com/amp/finance/personal-finance/pfrda-allows-financial-assistance-against-nps-corpus-under-exit-rule-tweaks-125121601190_1.html
 *
 *   · Non-government (All Citizen and Corporate) at normal exit: up to 80% as
 *     a lump sum, at least 20% buys an annuity. It was 60/40.
 *   · Government sector at normal exit: 60/40, unchanged.
 *   · Either sector: a corpus up to ₹8 lakh may be taken 100% as a lump sum.
 *     Above ₹8 lakh and up to ₹12 lakh, up to ₹6 lakh as a lump sum with the
 *     rest under systematic unit redemption over at least six years or an
 *     annuity, or the sector's ordinary split. Above ₹12 lakh, the ordinary
 *     split.
 *   · A regulated lender may mark a lien for up to 25% of the subscriber's own
 *     contribution. Not modelled: see docs/limitations.md.
 *
 * What FIRE takes from this is only the lump-sum share, `npsExitSplit`. The
 * annuity share is real money that becomes a pension, not a corpus anybody
 * can draw down, so it is named on the page and left out of the target.
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import { nowIST, formatDate, type IsoDate } from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { getAccount } from "./accounts.ts";
import { UndoRefused } from "./transactions.ts";
import { recordValuation } from "./assets.ts";

export type NpsSector = "non-government" | "government";
export type NpsTier = "I" | "II";
export type NpsSchemeClass = "E" | "C" | "G" | "A";

export const NPS_SECTOR_LABELS: Record<NpsSector, string> = {
  "non-government": "All Citizen or corporate (non-government)",
  government: "Central or state government",
};

/** PFRDA press release 19-12-2025; see the head of this file. Paise and basis points. */
export const NPS_EXIT_RULES = {
  /** At or below this, the whole corpus may be taken as a lump sum. ₹8,00,000. */
  fullLumpSumUpTo: 8_00_000_00,
  /** Above full, up to this, a fixed lump sum may be taken instead. ₹12,00,000. */
  bandUpTo: 12_00_000_00,
  /** The fixed lump sum in that band. ₹6,00,000. */
  bandLumpSum: 6_00_000_00,
  /** The most of the corpus the ordinary split takes as a lump sum. */
  lumpSumBp: { "non-government": 8_000, government: 6_000 } as Record<NpsSector, number>,
} as const;

export interface NpsExitSplit {
  lumpSum: Paise;
  annuity: Paise;
  /** Which rule gave the split, said for a person. */
  rule: string;
}

/**
 * How much of an NPS Tier I corpus can come out as a lump sum at normal exit,
 * and how much has to buy an annuity.
 *
 * In the ₹8–12 lakh band the subscriber may take ₹6 lakh or the ordinary
 * share, so the larger of the two is what they can have. The balance there
 * may also go to systematic unit redemption rather than an annuity; it is
 * still paid out over six years or more, not available at once, so it is
 * treated like the annuity share: not part of a corpus to draw down.
 */
export function npsExitSplit(corpus: Paise, sector: NpsSector = "non-government"): NpsExitSplit {
  const total = Math.max(0, corpus);
  const bp = NPS_EXIT_RULES.lumpSumBp[sector];
  const pct = `${bp / 100}%`;
  if (total <= NPS_EXIT_RULES.fullLumpSumUpTo) {
    return { lumpSum: total as Paise, annuity: 0 as Paise, rule: "Up to ₹8 lakh can all be taken as a lump sum." };
  }
  const ordinary = Math.floor((total * bp) / 10_000);
  if (total <= NPS_EXIT_RULES.bandUpTo) {
    const lumpSum = Math.max(ordinary, NPS_EXIT_RULES.bandLumpSum);
    return {
      lumpSum: lumpSum as Paise,
      annuity: (total - lumpSum) as Paise,
      rule: lumpSum === ordinary
        ? `Between ₹8 and ₹12 lakh: ${pct} as a lump sum, the rest as a pension or paid out over six years or more.`
        : "Between ₹8 and ₹12 lakh: ₹6 lakh as a lump sum, the rest as a pension or paid out over six years or more.",
    };
  }
  return {
    lumpSum: ordinary as Paise,
    annuity: (total - ordinary) as Paise,
    rule: `Up to ${pct} as a lump sum; at least ${100 - bp / 100}% buys a pension (annuity).`,
  };
}

// ---------------------------------------------------------------------------
// Which accounts are NPS
// ---------------------------------------------------------------------------

export interface NpsAccount {
  accountId: string;
  pranLast4: string | null;
  cra: string | null;
  sector: NpsSector;
}

export function getNpsAccount(db: DB, accountId: string): NpsAccount | null {
  const row = queryOne<{ account_id: string; pran_last4: string | null; cra: string | null; sector: string }>(
    db, `SELECT account_id, pran_last4, cra, sector FROM nps_accounts WHERE account_id = ?`, accountId,
  );
  return row
    ? { accountId: row.account_id, pranLast4: row.pran_last4, cra: row.cra, sector: row.sector as NpsSector }
    : null;
}

/** Open NPS accounts whose PRAN ends in these four digits. */
export function npsAccountsByPran(db: DB, pranLast4: string): NpsAccount[] {
  return queryAll<{ account_id: string; pran_last4: string | null; cra: string | null; sector: string }>(
    db,
    `SELECT n.account_id, n.pran_last4, n.cra, n.sector FROM nps_accounts n
       JOIN accounts a ON a.id = n.account_id
      WHERE n.pran_last4 = ? AND a.closed_at IS NULL`,
    pranLast4,
  ).map((row) => ({
    accountId: row.account_id, pranLast4: row.pran_last4, cra: row.cra, sector: row.sector as NpsSector,
  }));
}

/**
 * A retirement balance somebody typed in by hand that is, by its name, an NPS
 * account. FIRE applies the exit rules to it too, and the CAS import offers to
 * fill it rather than open a second NPS account beside it.
 */
export function looksLikeNps(account: { name: string; nickname?: string | null; institution?: string | null }): boolean {
  const text = `${account.name} ${account.nickname ?? ""} ${account.institution ?? ""}`;
  return /\bNPS\b|national\s+pension|\bPRAN\b/i.test(text);
}

/** Mark a retirement account as NPS, or update what is known about it. */
export function setNpsAccount(
  db: DB, actor: Actor, accountId: string,
  input: { pranLast4?: string | null; cra?: string | null; sector?: NpsSector },
): void {
  const account = getAccount(db, accountId);
  if (!account || account.kind !== "tracking" || account.subtype !== "retirement") {
    throw new Refusal("Only a retirement balance can be an NPS account.");
  }
  if (input.pranLast4 != null && !/^\d{4}$/.test(input.pranLast4)) {
    throw new Refusal("Give the last four digits of the PRAN, and nothing more.");
  }
  if (input.sector !== undefined && input.sector !== "non-government" && input.sector !== "government") {
    throw new Refusal("Say whether this NPS is a government employee's or anybody else's.");
  }
  const before = getNpsAccount(db, accountId);
  const after: NpsAccount = {
    accountId,
    pranLast4: input.pranLast4 !== undefined ? input.pranLast4 : before?.pranLast4 ?? null,
    cra: input.cra !== undefined ? input.cra : before?.cra ?? null,
    sector: input.sector ?? before?.sector ?? "non-government",
  };
  transact(db, () => {
    execute(
      db,
      `INSERT INTO nps_accounts (account_id, pran_last4, cra, sector, created_at) VALUES (?,?,?,?,?)
       ON CONFLICT(account_id) DO UPDATE SET
         pran_last4 = excluded.pran_last4, cra = excluded.cra, sector = excluded.sector`,
      accountId, after.pranLast4, after.cra, after.sector, nowIST(),
    );
    // The last four only, never the PRAN: the event log is kept for ever.
    appendEvent(db, actor, {
      entity: "nps", entityId: accountId, action: "mark",
      before: before ?? undefined, after,
      summary: `Marked "${account.name}" as an NPS account` +
        (after.pranLast4 ? ` (PRAN ending ${after.pranLast4})` : ""),
    });
  });
}

// ---------------------------------------------------------------------------
// What the schemes held
// ---------------------------------------------------------------------------

export interface NpsSchemeBalance {
  tier: NpsTier;
  scheme: string;
  /** CASJAN-2 · The scheme's identity across statements; see `continueSchemes`. Null on rows from before it. */
  schemeKey?: string | null;
  pfm: string | null;
  schemeClass: NpsSchemeClass | null;
  /** Ten-thousandths of a unit: NPS prints units to four places. */
  units: number;
  /** Micro-rupees, the portfolio's price scale. */
  nav: number;
  value: Paise;
}

export interface NpsSnapshot {
  asOf: IsoDate;
  schemes: NpsSchemeBalance[];
  tierI: Paise;
  tierII: Paise;
}

/** The scheme balances that stood on `asOf`: the latest statement dated on or before it. */
export function latestNpsSnapshot(db: DB, accountId: string, asOf: IsoDate): NpsSnapshot | null {
  const date = queryOne<{ d: string | null }>(
    db, `SELECT MAX(as_of) AS d FROM nps_scheme_balances WHERE account_id = ? AND as_of <= ?`, accountId, asOf,
  )?.d;
  if (!date) return null;
  const schemes = queryAll<{
    tier: string; scheme: string; pfm: string | null; scheme_class: string | null;
    units: number; nav: number; value: number; scheme_key: string | null;
  }>(
    db,
    `SELECT tier, scheme, pfm, scheme_class, units, nav, value, scheme_key FROM nps_scheme_balances
      WHERE account_id = ? AND as_of = ? ORDER BY tier, scheme`,
    accountId, date,
  ).map((r): NpsSchemeBalance => ({
    tier: r.tier as NpsTier, scheme: r.scheme, pfm: r.pfm, schemeClass: r.scheme_class as NpsSchemeClass | null,
    units: r.units, nav: r.nav, value: r.value as Paise, schemeKey: r.scheme_key,
  }));
  const sum = (tier: NpsTier) => schemes.filter((s) => s.tier === tier).reduce((t, s) => t + s.value, 0) as Paise;
  return { asOf: date, schemes, tierI: sum("I"), tierII: sum("II") };
}

// ---------------------------------------------------------------------------
// CASJAN-2 · Which scheme is which, across a rename
// ---------------------------------------------------------------------------

/** A scheme's key from its first name, when nothing better is known. */
export function schemeKeyOf(s: { tier: NpsTier; scheme: string; schemeKey?: string | null }): string {
  return s.schemeKey ?? `name:${s.tier}:${s.scheme.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim()}`;
}

export interface SchemeContinuity {
  /** What to record as the scheme's key. */
  key: string;
  /** The name it had on the statement before, when that differs. */
  renamedFrom: string | null;
}

/** "ALPHA PENSION FUND MANAGEMENT LIMITED" and "ALPHA" are one fund manager: the first word decides. */
function pfmWord(pfm: string | null, scheme: string): string {
  const text = (pfm ?? scheme).toUpperCase().replace(/^NPS\s+TRUST\W*(?:A\/C\s+)?/, "");
  return /[A-Z0-9&]+/.exec(text)?.[0] ?? "";
}

/**
 * CASJAN-2 · Each scheme in a new statement, matched to the one it continues
 * in the statement before, so a scheme PFRDA renamed (from 01-12-2026) is the
 * same scheme under its new name, not a new one beside the old.
 *
 * In order: the scheme ID, when the statement prints one; the same name in
 * the same tier; then, among what is left in a tier, the one scheme of the
 * same fund manager, or the one scheme left at all. Two left on each side
 * with nothing to tell them apart are not guessed: each starts a key of its
 * own, and nothing is lost but the link between names.
 */
export function continueSchemes(
  previous: readonly NpsSchemeBalance[],
  next: readonly { tier: NpsTier; scheme: string; pfm: string | null; schemeId?: string | null }[],
): SchemeContinuity[] {
  const out: (SchemeContinuity | null)[] = next.map(() => null);
  const taken = new Set<number>();
  const norm = (t: string) => t.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

  next.forEach((n, i) => {
    if (n.schemeId) {
      const j = previous.findIndex((p, k) => !taken.has(k) && p.schemeKey === n.schemeId);
      if (j >= 0) {
        taken.add(j);
        out[i] = { key: n.schemeId, renamedFrom: norm(previous[j]!.scheme) === norm(n.scheme) ? null : previous[j]!.scheme };
        return;
      }
    }
    const j = previous.findIndex((p, k) => !taken.has(k) && p.tier === n.tier && norm(p.scheme) === norm(n.scheme));
    if (j >= 0) {
      taken.add(j);
      // A printed ID is better than a name-made key, and is kept from now on.
      out[i] = { key: n.schemeId ?? schemeKeyOf(previous[j]!), renamedFrom: null };
    }
  });

  for (const tier of ["I", "II"] as const) {
    const left = next.map((n, i) => ({ n, i })).filter(({ n, i }) => out[i] === null && n.tier === tier);
    const before = previous.map((p, k) => ({ p, k })).filter(({ p, k }) => !taken.has(k) && p.tier === tier);
    for (const { n, i } of left) {
      const word = pfmWord(n.pfm, n.scheme);
      const samePfm = before.filter(({ p, k }) => !taken.has(k) && pfmWord(p.pfm, p.scheme) === word);
      const stillLeft = before.filter(({ k }) => !taken.has(k));
      const pick = samePfm.length === 1 && left.filter(({ n: m }) => pfmWord(m.pfm, m.scheme) === word).length === 1
        ? samePfm[0]
        : stillLeft.length === 1 && left.length === 1 ? stillLeft[0] : undefined;
      if (pick) {
        taken.add(pick.k);
        out[i] = { key: n.schemeId ?? schemeKeyOf(pick.p), renamedFrom: pick.p.scheme };
      }
    }
  }

  return next.map((n, i) => out[i] ?? { key: n.schemeId ?? schemeKeyOf({ tier: n.tier, scheme: n.scheme }), renamedFrom: null });
}

/** The note on the valuation a CAS's NPS schemes record, so undo can find it. */
const NPS_VALUATION_NOTE = "NPS schemes, from a CAS";

/** Whether a statement dated `asOf` has already been recorded for this account. */
export function hasNpsSnapshot(db: DB, accountId: string, asOf: IsoDate): boolean {
  return (queryOne<{ n: number }>(
    db, `SELECT COUNT(*) AS n FROM nps_scheme_balances WHERE account_id = ? AND as_of = ?`, accountId, asOf,
  )?.n ?? 0) > 0;
}

/**
 * Record what every scheme held on a statement's date, and value the account
 * at their total on that date.
 *
 * The valuation is what net worth, the allocation and FIRE read, exactly as
 * for a balance typed in by hand; the schemes say how it splits by tier.
 */
export function recordNpsSnapshot(
  db: DB, actor: Actor, accountId: string, asOf: IsoDate, schemes: NpsSchemeBalance[],
): Paise {
  if (schemes.length === 0) throw new Refusal("There are no schemes to record.");
  if (hasNpsSnapshot(db, accountId, asOf)) {
    throw new Refusal(`The NPS statement as on ${formatDate(asOf)} is already recorded.`);
  }
  return transact(db, () => {
    for (const s of schemes) {
      execute(
        db,
        `INSERT INTO nps_scheme_balances
           (id, account_id, as_of, tier, scheme, pfm, scheme_class, units, nav, value, created_at, created_by, scheme_key)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        newId(), accountId, asOf, s.tier, s.scheme, s.pfm, s.schemeClass, s.units, s.nav, s.value,
        nowIST(), actor.memberId, s.schemeKey ?? schemeKeyOf(s),
      );
    }
    const total = schemes.reduce((t, s) => t + s.value, 0) as Paise;
    recordValuation(db, actor, { accountId, value: total, asOf, note: NPS_VALUATION_NOTE });
    appendEvent(db, actor, {
      entity: "nps", entityId: accountId, action: "schemes",
      after: { asOf, schemes: schemes.length, total },
      summary: `Recorded ${schemes.length} NPS ${schemes.length === 1 ? "scheme" : "schemes"} ` +
        `worth ${formatPaise(total)} as on ${formatDate(asOf)}`,
    });
    return total;
  });
}

/*
 * Undo. A statement's schemes go with the valuation they recorded; marking an
 * account as NPS goes back to what was known before, or to not being NPS.
 */
registerUndoHandler("nps", (db, event) => {
  const accountId = event.entityId!;
  if (event.action === "schemes") {
    const asOf = (event.after as { asOf: IsoDate }).asOf;
    execute(db, `DELETE FROM nps_scheme_balances WHERE account_id = ? AND as_of = ?`, accountId, asOf);
    execute(
      db, `DELETE FROM asset_valuations WHERE account_id = ? AND as_of = ? AND note = ?`,
      accountId, asOf, NPS_VALUATION_NOTE,
    );
    return `Removed the NPS schemes recorded as on ${formatDate(asOf)}`;
  }
  const before = event.before as NpsAccount | null;
  if (!before) {
    if ((queryOne<{ n: number }>(
      db, `SELECT COUNT(*) AS n FROM nps_scheme_balances WHERE account_id = ?`, accountId,
    )?.n ?? 0) > 0) {
      throw new UndoRefused("NPS schemes are recorded against it. Undo those first.");
    }
    execute(db, `DELETE FROM nps_accounts WHERE account_id = ?`, accountId);
    return "The account is no longer marked as NPS";
  }
  execute(
    db, `UPDATE nps_accounts SET pran_last4 = ?, cra = ?, sector = ? WHERE account_id = ?`,
    before.pranLast4, before.cra, before.sector, accountId,
  );
  return "Put back what was known about the NPS account";
}, ["schemes", "mark"]);
