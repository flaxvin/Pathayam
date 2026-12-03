/**
 * `09` §6.2 · Reconciling a CAS against what is already held.
 *
 * The statement is cumulative. A CAS covering April–July restates every
 * transaction the June one already reported, so the naive import — create a
 * lot per row — doubles the portfolio on the second month. That is the failure
 * mode this file exists to prevent, and it is the same instinct as `04` §4:
 * duplicates destroy trust faster than anything else.
 *
 * A row is matched by a **recorded reference** derived from the row's own
 * content, not by comparing it against the current state of the holding. That
 * distinction is the whole design: R25.4 splits a lot on a partial sale, so
 * last month's 500-unit purchase is a 400-unit residual by the time the next
 * statement arrives. Matching on date and units would call that row new and
 * duplicate it. The reference excludes the NAV, because registrars restate a
 * price to more decimals often enough that matching on it would duplicate over
 * a hundredth of a rupee.
 *
 * Nothing here writes. `planCasImport` returns what *would* happen, and
 * `applyCasPlan` performs only what a human has confirmed (`04` I2).
 */

import type { DB } from "../db/db.ts";
import { transact, queryAll } from "../db/db.ts";
import { createHash } from "node:crypto";
import { appendEvent, type Actor } from "../core/events.ts";
import type { IsoDate } from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import {
  findOrCreateInstrument, recordPurchase, recordSale, recordDividend,
  listAssetAccounts, listHoldings, getInstrument, listInstruments, holdingOf,
} from "../domain/assets.ts";
import { totalUnits, formatUnits } from "../portfolio/holdings.ts";
import { Refusal } from "../core/refusal.ts";
import { memberScope } from "../domain/member-scope.ts";
import type { CasRow, CasScheme, CasStatement } from "./cas.ts";
import { unitsDisagreement, readCasRowAs, CAS_READING } from "./cas.ts";

/**
 * A row's identity, from the row's own content.
 *
 * The scheme identifier is part of it so the same SIP amount on the same date
 * in two different funds does not collide. `occurrence` distinguishes two
 * genuinely identical instalments in one statement, which do happen and must
 * both survive.
 */
function rowRef(scheme: CasScheme, row: CasRow, occurrence: number): string {
  const digest = createHash("sha256")
    .update(`${scheme.isin ?? scheme.name}|${row.date}|${row.kind}|${row.units}|${row.amount}`)
    .digest("hex")
    .slice(0, 16);
  return `cas:${digest}:${occurrence}`;
}

/** What a reference was recorded against: a lot, a sale or a payout, with its figures. */
interface Recorded {
  kind: "lot" | "sale" | "dividend" | "other";
  date: IsoDate;
  units: number | null;
  price: number | null;
  amount: number | null;
}

/** Every CAS reference already recorded against a holding, with what it recorded. */
function recordedRefs(db: DB, holdingId: string): Map<string, Recorded> {
  const refs = queryAll<{ source_ref: string } & Recorded>(
    db,
    `SELECT source_ref, 'lot' AS kind, trade_date AS date, units, price, NULL AS amount
       FROM lots WHERE holding_id = ? AND source_ref IS NOT NULL
     UNION ALL
     SELECT source_ref, CASE WHEN kind IN ('sale','dividend') THEN kind ELSE 'other' END AS kind,
            date, units, price, amount
       FROM holding_events WHERE holding_id = ? AND source_ref IS NOT NULL`,
    holdingId, holdingId,
  );
  return new Map(refs.map((r) => [r.source_ref, r]));
}

/**
 * IMP-13 · Whether what was recorded is what this row, read today, would
 * record: the same kind of entry on the same date, at the same price, and the
 * same units (a lot's may since be fewer — R25.4 rewrites a partly sold one)
 * or, for a payout, the same amount.
 */
function recordsRow(recorded: Recorded, row: CasRow): boolean {
  if (recorded.date !== row.date) return false;
  if (row.kind === "purchase") {
    return recorded.kind === "lot" && recorded.price === row.nav
      && recorded.units !== null && recorded.units > 0 && recorded.units <= Math.abs(row.units);
  }
  if (row.kind === "redemption") {
    return recorded.kind === "sale" && recorded.price === row.nav && recorded.units === Math.abs(row.units);
  }
  if (row.kind === "dividend") {
    return recorded.kind === "dividend" && recorded.amount === Math.abs(row.amount);
  }
  return false;
}

function describeRecorded(recorded: Recorded): string {
  if (recorded.kind === "lot") {
    return `a purchase of ${formatUnits(recorded.units ?? 0)} units at ${formatNav(recorded.price ?? 0)}`;
  }
  if (recorded.kind === "sale") {
    return `a redemption of ${formatUnits(recorded.units ?? 0)} units at ${formatNav(recorded.price ?? 0)}`;
  }
  if (recorded.kind === "dividend") return `a payout of ${formatPaise((recorded.amount ?? 0) as Paise)}`;
  return "an entry";
}

function describeRow(row: CasRow): string {
  if (row.kind === "dividend") return `a payout of ${formatPaise(Math.abs(row.amount) as Paise)}`;
  return `${row.kind === "redemption" ? "a redemption" : "a purchase"} of ` +
    `${formatUnits(Math.abs(row.units))} units at ${formatNav(row.nav)}`;
}

/** A NAV in micro-rupees, as ₹ to four places. */
function formatNav(micro: number): string {
  return `₹${(micro / 1_000_000).toFixed(4)}`;
}

export type RowStatus =
  /** Not in the ledger: this is what the import will add. */
  | "new"
  /** Already recorded by an earlier statement, matched on its recorded ref. */
  | "already-held"
  /** Recognised but not something this import creates — see `note`. */
  | "skipped"
  /**
   * IMP-13 · Recorded by an import before a fix (CAS-1, CAS-2, IMP-14) changed how the row
   * reads, with figures that differ from today's reading. Not written again —
   * that would be a second entry — but shown for a person to correct.
   */
  | "check";

export interface PlannedRow {
  row: CasRow;
  status: RowStatus;
  note: string | null;
  /** Written alongside the lot or event, so the next statement recognises it. */
  ref: string;
}

export interface PlannedScheme {
  scheme: CasScheme;
  /** The asset account it will land in, and whether that account is new. */
  accountId: string | null;
  instrumentId: string | null;
  instrumentName: string;
  /** True when nothing in the household matches this ISIN yet. */
  newInstrument: boolean;
  rows: PlannedRow[];
  /** R24.3 · the statement's own closing balance versus the sum of its rows. */
  unitsDisagreement: number | null;
  /** What this scheme contributes if confirmed. */
  newLots: number;
  invested: Paise;
}

export interface CasPlan {
  period: CasStatement["period"];
  schemes: PlannedScheme[];
  unparsed: string[];
  totals: { newLots: number; alreadyHeld: number; invested: Paise; toCheck: number };
}

/**
 * Work out what importing this statement would do, against the current ledger.
 *
 * `accountId` is where new holdings land. Existing holdings stay in whichever
 * account already has them, so a household that split its funds across two
 * demat accounts does not get them silently merged.
 */
export function planCasImport(
  db: DB, statement: CasStatement, accountId: string | null,
  /**
   * 15 · Who is importing. An existing holding in an account they cannot see
   * is somebody else's: Ravi's folio of a fund Priya holds privately went into
   * her account, where he had put lots he could no longer see. Undefined is
   * the whole household, for the simulation and nothing else.
   */
  viewerMemberId?: string | null,
): CasPlan {
  const instruments = listInstruments(db);
  const scope = viewerMemberId === undefined ? null : memberScope(db, viewerMemberId);
  const schemes: PlannedScheme[] = [];
  let totalNew = 0;
  let totalHeld = 0;
  let totalCheck = 0;
  let invested = 0;

  for (const scheme of statement.schemes) {
    // R24.6: ISIN first. It is the one identifier that survives a change of
    // price provider, a renamed plan, or a merged scheme.
    const instrument =
      (scheme.isin ? instruments.find((i) => i.isin === scheme.isin) : undefined) ??
      instruments.find((i) => i.name.toLowerCase() === scheme.name.toLowerCase());

    // The destination's own holding first, then one elsewhere the importer
    // can see.
    const held = instrument
      ? listHoldings(db).filter((h) => h.instrument_id === instrument.id && !scope?.hides(h.account_id))
      : [];
    const holding = held.find((h) => h.account_id === accountId) ?? held[0];

    const known = holding ? recordedRefs(db, holding.id) : new Map<string, Recorded>();
    const seen = new Map<string, number>();
    // IMP-13 · Occurrences counted per earlier reading, as that reading counted them.
    const seenBefore = Array.from({ length: CAS_READING }, () => new Map<string, number>());

    const rows: PlannedRow[] = [];
    let schemeNew = 0;
    let schemeInvested = 0;

    for (const row of scheme.rows) {
      const base = rowRef(scheme, row, 0);
      const occurrence = seen.get(base) ?? 0;
      seen.set(base, occurrence + 1);
      const ref = rowRef(scheme, row, occurrence);

      /*
       * IMP-13 · The reference each earlier reading of this row would have
       * recorded. CAS-1 and CAS-2 changed the kind, units or amount of some
       * rows, so a statement imported before them recorded a different
       * reference, and the row was offered again as new — a second lot. IMP-14
       * did the same for systematic withdrawals and transfers.
       */
      let earlier: Recorded | undefined;
      for (let reading = 0; reading < CAS_READING; reading++) {
        const old = readCasRowAs(row.raw, reading);
        if (!old) continue;
        const oldBase = rowRef(scheme, old, 0);
        const oldOccurrence = seenBefore[reading]!.get(oldBase) ?? 0;
        seenBefore[reading]!.set(oldBase, oldOccurrence + 1);
        const oldRef = rowRef(scheme, old, oldOccurrence);
        if (oldRef !== ref && !earlier) earlier = known.get(oldRef);
      }

      if (!known.has(ref) && earlier) {
        if (recordsRow(earlier, row)) {
          rows.push({
            row, ref, status: "already-held",
            note: "An earlier statement already recorded this.",
          });
          totalHeld++;
        } else {
          rows.push({
            row, ref, status: "check",
            note: `Imported earlier with different figures — check. Recorded as ${describeRecorded(earlier)}; ` +
              `this statement reads ${describeRow(row)}. Not imported again: correct the recorded entry by hand.`,
          });
          totalCheck++;
        }
        continue;
      }

      if (row.kind === "other") {
        rows.push({
          row, ref, status: "skipped",
          note: "Not a purchase, sale or payout — confirm it by hand if it matters.",
        });
        continue;
      }

      if (known.has(ref)) {
        rows.push({
          row, ref, status: "already-held",
          note: "An earlier statement already recorded this.",
        });
        totalHeld++;
        continue;
      }

      rows.push({ row, ref, status: "new", note: null });
      schemeNew++;
      if (row.kind === "purchase") schemeInvested += Math.abs(row.amount);
    }

    schemes.push({
      scheme,
      accountId: holding?.account_id ?? accountId,
      instrumentId: instrument?.id ?? null,
      instrumentName: instrument?.name ?? scheme.name,
      newInstrument: !instrument,
      rows,
      unitsDisagreement: unitsDisagreement(scheme),
      newLots: schemeNew,
      invested: schemeInvested as Paise,
    });

    totalNew += schemeNew;
    invested += schemeInvested;
  }

  return {
    period: statement.period,
    schemes,
    unparsed: statement.unparsed,
    totals: { newLots: totalNew, alreadyHeld: totalHeld, invested: invested as Paise, toCheck: totalCheck },
  };
}

export interface CasApplyResult {
  lots: number;
  sales: number;
  dividends: number;
  instruments: number;
}

/**
 * Apply a plan the household has confirmed.
 *
 * Only rows marked `new` are written, and only for schemes the caller passed
 * in `schemeIndexes` — so a statement covering four funds can be imported for
 * three of them, which matters when one has a disagreement worth resolving
 * first.
 *
 * The whole statement is one event batch, so it undoes as one action.
 */
export function applyCasPlan(
  db: DB, actor: Actor, plan: CasPlan, schemeIndexes: number[],
): CasApplyResult {
  return transact(db, () => {
    const result: CasApplyResult = { lots: 0, sales: 0, dividends: 0, instruments: 0 };

    // Each chosen scheme's holding's references as they stand before this
    // apply, counted; schemes sharing a holding share one tally.
    const tallies = new Map<string, Map<string, number>>();
    const recordedBefore = new Map<number, Map<string, number>>();
    const instruments = listInstruments(db);
    for (const index of new Set(schemeIndexes)) {
      const planned = plan.schemes[index];
      if (!planned || !planned.accountId || recordedBefore.has(index)) continue;
      const instrumentId = planned.instrumentId
        ?? (planned.scheme.isin ? instruments.find((i) => i.isin === planned.scheme.isin)?.id : undefined)
        ?? instruments.find((i) => i.name.toLowerCase() === planned.scheme.name.toLowerCase())?.id;
      const holding = instrumentId
        ? listHoldings(db, planned.accountId).find((h) => h.instrument_id === instrumentId)
        : undefined;
      const key = holding?.id ?? `none:${index}`;
      let tally = tallies.get(key);
      if (!tally) {
        tally = new Map();
        if (holding) {
          for (const { source_ref } of queryAll<{ source_ref: string }>(
            db,
            `SELECT source_ref FROM lots WHERE holding_id = ? AND source_ref IS NOT NULL
             UNION ALL
             SELECT source_ref FROM holding_events WHERE holding_id = ? AND source_ref IS NOT NULL`,
            holding.id, holding.id,
          )) tally.set(source_ref, (tally.get(source_ref) ?? 0) + 1);
        }
        tallies.set(key, tally);
      }
      recordedBefore.set(index, tally);
    }

    for (const index of new Set(schemeIndexes)) {
      const planned = plan.schemes[index];
      if (!planned || !planned.accountId) continue;

      let instrumentId = planned.instrumentId;
      if (!instrumentId) {
        const created = findOrCreateInstrument(db, actor, {
          name: planned.scheme.name,
          kind: "mutual-fund",
          isin: planned.scheme.isin,
          // R26.6 / §6.2: MFAPI is keyed by scheme code, which the CAS does not
          // carry. The instrument starts on manual pricing and the household
          // links it to a provider when they want live NAVs.
          provider: "manual",
        });
        instrumentId = created.id;
        result.instruments++;
      }

      // What was recorded before this confirmation, not when the plan was
      // made: two reviews of one statement are both confirmable, and the
      // second must add nothing the first already did (as REV-2 for SafeGold).
      // Counted, and taken before this apply writes: two folios of one fund
      // share a holding and give an identical SIP the same reference.
      const before = recordedBefore.get(index)!;

      // Oldest first, so FIFO lots exist before any sale consumes them.
      const rows = planned.rows
        .filter((r) => {
          if (r.status !== "new") return true;
          const left = before.get(r.ref) ?? 0;
          if (left === 0) return true;
          before.set(r.ref, left - 1);
          return false;
        })
        .filter((r) => r.status === "new")
        .sort((a, b) => a.row.date.localeCompare(b.row.date));

      for (const { row, ref } of rows) {
        if (row.kind === "purchase") {
          recordPurchase(db, actor, {
            accountId: planned.accountId,
            instrumentId,
            tradeDate: row.date,
            price: row.nav,
            units: row.units,
            // FW4's budget transfer is deliberately not created here: the
            // money left a bank account months ago and is already in the
            // ledger from the statement import. Creating it again would
            // double-count the spending.
            fromAccountId: null,
            sourceRef: ref,
          });
          result.lots++;
          continue;
        }

        const holding = listHoldings(db, planned.accountId)
          .find((h) => h.instrument_id === instrumentId);

        if (row.kind === "redemption") {
          /*
           * Units sold that this ledger never bought — held from before the
           * statement's period. FIFO refused them with a RangeError (a server
           * error, the plan lost), or with no holding the sale was dropped
           * unsaid. Refused here, by name, before anything is kept.
           */
          const held = holding ? totalUnits(holdingOf(db, holding.id)) : 0;
          if (Math.abs(row.units) > held) {
            throw new Refusal(
              `${planned.instrumentName}: the statement redeems ${formatUnits(Math.abs(row.units))} units ` +
              `on ${row.date}, but only ${formatUnits(held)} are recorded here. Record the earlier ` +
              `purchases first, or leave this scheme unticked.`,
            );
          }
        }
        if (!holding) continue;

        if (row.kind === "redemption") {
          recordSale(db, actor, {
            holdingId: holding.id,
            units: Math.abs(row.units),
            price: row.nav,
            date: row.date,
            toAccountId: null,
            sourceRef: ref,
          });
          result.sales++;
        } else if (row.kind === "dividend") {
          // R27.5: payouts are tracked separately and never fold into cost.
          recordDividend(db, actor, {
            holdingId: holding.id,
            amount: Math.abs(row.amount) as Paise,
            date: row.date,
            toAccountId: null,
            sourceRef: ref,
          });
          result.dividends++;
        }
      }
    }

    appendEvent(db, actor, {
      entity: "cas-import", entityId: `${plan.period?.from ?? "?"}:${plan.period?.to ?? "?"}`,
      action: "import",
      after: result,
      summary:
        `Imported a CAS: ${result.lots} ${result.lots === 1 ? "lot" : "lots"}` +
        (result.sales > 0
          ? `, ${result.sales} ${result.sales === 1 ? "redemption" : "redemptions"}` : "") +
        (result.dividends > 0
          ? `, ${result.dividends} ${result.dividends === 1 ? "payout" : "payouts"}` : "") +
        (result.instruments > 0
          ? `, ${result.instruments} new ${result.instruments === 1 ? "scheme" : "schemes"}` : "") +
        `, ${formatPaise(plan.totals.invested)} invested`,
    });

    return result;
  });
}

/**
 * Asset accounts a CAS can land in, for the import form.
 *
 * Only the two subtypes that hold units: a fixed deposit or a flat cannot
 * receive a mutual-fund lot, and offering them invites a mistake that R30
 * would not catch because it is a perfectly valid write.
 */
export function casDestinations(
  db: DB,
  /**
   * 15 · Who is importing. The picker listed every demat in the household, so
   * Priya's CAS form offered Ravi's private "Quokka Private Demat" by name —
   * an account she cannot open, offered as a place to put her statement.
   */
  viewerMemberId: string | null,
): { id: string; name: string }[] {
  return listAssetAccounts(db, { viewerMemberId })
    .filter((a) => a.subtype === "investment" || a.subtype === "retirement")
    .map((a) => ({ id: a.id, name: a.name }));
}

// ---------------------------------------------------------------------------
// Holding a plan between the review screen and the confirmation
// ---------------------------------------------------------------------------

/**
 * The review screen renders a plan; the next request confirms it. Something
 * has to hold it in between.
 *
 * It is kept in memory, never on disk, and expires. That is not laziness: the
 * plan is derived from a password-protected statement, and R35 keeps household
 * data on the server, so the one place it must not go is a hidden form field
 * round-tripping through the browser. Re-asking for the file and the password
 * would be the alternative, and it would teach the household to retype a
 * password they should type once.
 */
const PLAN_TTL_MS = 30 * 60 * 1000;
const stash = new Map<string, { plan: CasPlan; memberId: string | null; at: number }>();

export function stashPlan(token: string, plan: CasPlan, memberId: string | null): void {
  const now = Date.now();
  for (const [key, entry] of stash) {
    if (now - entry.at > PLAN_TTL_MS) stash.delete(key);
  }
  stash.set(token, { plan, memberId, at: now });
}

/**
 * The stashed plan, left in place: a confirmation that is refused (a scheme
 * redeeming units never bought) can be retried with that scheme unticked.
 * Wrong member, expired, or already used: null.
 */
export function peekPlan(token: string, memberId: string | null): CasPlan | null {
  const entry = stash.get(token);
  if (!entry || entry.memberId !== memberId || Date.now() - entry.at > PLAN_TTL_MS) return null;
  return entry.plan;
}

/** Read a stashed plan once. Wrong member, expired, or already used: null. */
export function takePlan(token: string, memberId: string | null): CasPlan | null {
  const entry = stash.get(token);
  if (!entry) return null;
  stash.delete(token);
  if (entry.memberId !== memberId) return null;
  if (Date.now() - entry.at > PLAN_TTL_MS) return null;
  return entry.plan;
}

export type { CasRow, CasScheme };
