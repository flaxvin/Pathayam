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
import { formatDate, type IsoDate } from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import {
  findOrCreateInstrument, recordPurchase, recordSale, recordDividend, recordMerger,
  listAssetAccounts, listHoldings, getInstrument, listInstruments, holdingOf,
} from "../domain/assets.ts";
import { totalUnits, formatUnits } from "../portfolio/holdings.ts";
import { Refusal } from "../core/refusal.ts";
import { memberScope } from "../domain/member-scope.ts";
import type { CasRow, CasScheme, CasStatement, CasNpsAccount, CasDeposit, CasNotRead } from "./cas.ts";
import { unitsDisagreement, readCasRowAs, CAS_READING } from "./cas.ts";
import { createAccount, updateAccount } from "../domain/accounts.ts";
import { createAssetAccount, recordValuation, latestValuation } from "../domain/assets.ts";
import { getDepositTerms } from "../domain/deposits.ts";
import {
  npsAccountsByPran, getNpsAccount, looksLikeNps, setNpsAccount, hasNpsSnapshot, recordNpsSnapshot,
  latestNpsSnapshot, continueSchemes,
  type NpsSector,
} from "../domain/nps.ts";
import { bankForInstitution } from "./pdf-statements.ts";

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
  | "check"
  /**
   * CASJAN-6 · One side of a scheme merger, paired with the other side in this
   * statement. On the merged scheme's row it carries `merge`, and confirming
   * that scheme moves its lots, with their cost and dates, into the scheme it
   * merged into. Never a sale, never a gain.
   */
  | "merge";

export interface PlannedRow {
  row: CasRow;
  status: RowStatus;
  note: string | null;
  /** Written alongside the lot or event, so the next statement recognises it. */
  ref: string;
  /** CASJAN-6 · On the merged scheme's side: where its units go, and at what ratio. */
  merge?: { intoScheme: number; ratio: number; pairRef: string };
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
  /**
   * CASJAN-4 · The folio closes at no units and this statement adds nothing to
   * it: a fund sold out long ago, still printed every month. The review folds
   * these away by default. A folio emptied by this statement's own rows is not
   * one of them, because those rows are new.
   */
  zeroBalance: boolean;
}

export interface CasPlan {
  period: CasStatement["period"];
  schemes: PlannedScheme[];
  unparsed: string[];
  totals: { newLots: number; alreadyHeld: number; invested: Paise; toCheck: number };
  /** CAS-NPS · One per PRAN in the statement. */
  nps?: PlannedNps[];
  /** CAS-DEP · One per deposit account in the statement. */
  deposits?: PlannedDeposit[];
  /** Lines in those sections that were not read, and why: shown, never guessed. */
  notRead?: CasNotRead[];
}

/**
 * CAS-NPS · Where a PRAN's schemes will land.
 *
 *   new           · no NPS account here yet: one will be made
 *   update        · lands in an existing account (linked by PRAN, or the one
 *                   retirement balance whose name says NPS)
 *   already-held  · that account already has this statement's date
 *   not-imported  · cannot be imported, and `note` says why
 */
export interface PlannedNps {
  account: CasNpsAccount;
  asOn: IsoDate | null;
  status: "new" | "update" | "already-held" | "not-imported";
  accountId: string | null;
  accountName: string | null;
  /** Other retirement balances the person may choose instead. */
  candidates: { id: string; name: string }[];
  sector: NpsSector;
  total: Paise;
  /** The statement's own total minus the schemes', when they differ by more than a rupee. */
  disagreement: Paise | null;
  note: string | null;
  /** CASJAN-2 · Per scheme, the name it had on the last statement recorded here, when PFRDA's renaming changed it. */
  renamedFrom?: (string | null)[];
}

/**
 * CAS-DEP · What a deposit in the statement would do.
 *
 * The household's own statement imports came first, so a deposit already here
 * (the same bank and last four digits, in any account, anybody's) is never
 * added again: net worth would count it twice.
 *
 *   create   · a fixed or recurring deposit not tracked here: a tracking account is made
 *   revalue  · tracked here, valued by hand: a valuation at the statement's balance
 *   link     · CASJAN-1 · probably a deposit already here that was entered without
 *              its account number (typed in, or booked from a bank statement):
 *              the same bank, and the same principal, maturity date or amount.
 *              Ticked, the account is given the last four digits, and valued
 *              at the balance if it is valued by hand. The person may add it
 *              as a new deposit instead.
 *   none     · nothing to write, and `note` says why
 */
export interface PlannedDeposit {
  deposit: CasDeposit;
  asOn: IsoDate | null;
  action: "create" | "revalue" | "link" | "none";
  /** CASJAN-1 · For a link: whether the account it links to is valued by hand, and so takes the balance. */
  revalue?: boolean;
  accountId: string | null;
  accountName: string | null;
  note: string;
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

  const mergers = pairMergers(statement.schemes);

  for (const [schemeIndex, scheme] of statement.schemes.entries()) {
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

    /*
     * CASJAN-6 · A scheme already merged here has no holding of its own: its
     * lots moved, with their references, into the scheme it merged into. The
     * statement still prints its old purchases, and they are found there.
     */
    const mergedInto = holding ? undefined : scheme.rows.flatMap((r, j) => {
      const pair = r.merger === "out" ? mergers.get(`${schemeIndex}:${j}`) : undefined;
      return pair
        ? queryAll<{ holding_id: string }>(db, `SELECT holding_id FROM holding_events WHERE source_ref = ? AND kind = 'merger'`, pair.pairRef)
        : [];
    })[0]?.holding_id;
    const known = holding ? recordedRefs(db, holding.id)
      : mergedInto ? recordedRefs(db, mergedInto) : new Map<string, Recorded>();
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

      if (row.merger) {
        rows.push(planMergerRow(db, statement.schemes, mergers.get(`${schemeIndex}:${scheme.rows.indexOf(row)}`), row, ref));
        if (rows.at(-1)!.status === "already-held") totalHeld++;
        continue;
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

    // CASJAN-6 · The merged scheme's side can only carry across what is held here.
    for (const planned of rows) {
      if (planned.status !== "merge" || !planned.merge) continue;
      const into = statement.schemes[planned.merge.intoScheme]!;
      const lots = holding ? totalUnits(holdingOf(db, holding.id)) : 0;
      // What this statement's own new rows add before the merger, as they will be recorded first.
      const before = rows.filter((r) => r.status === "new" && r.row.date <= planned.row.date && r.row.kind !== "dividend")
        .reduce((t, r) => t + r.row.units, 0);
      const moving = Math.abs(planned.row.units);
      const intoInstrument = into.isin ? instruments.find((i) => i.isin === into.isin) : undefined;
      const clash = holding && intoInstrument &&
        listHoldings(db, holding.account_id).some((h) => h.instrument_id === intoInstrument.id);
      if (!holding && before === 0) {
        Object.assign(planned, {
          status: "skipped", merge: undefined,
          note: `Merged into ${into.name}, but this scheme is not recorded here, so there is nothing to carry ` +
            "across. Add the units in the new scheme by hand, with what they first cost.",
        });
      } else if (lots + before !== moving) {
        Object.assign(planned, {
          status: "check", merge: undefined,
          note: `The statement merges ${formatUnits(moving)} units into ${into.name}, but ` +
            `${formatUnits(lots + before)} are recorded here. Correct the holding first, then read the statement again.`,
        });
        totalCheck++;
      } else if (clash) {
        Object.assign(planned, {
          status: "check", merge: undefined,
          note: `You already hold ${into.name} in the same account, so the two cannot be joined from here. ` +
            "Record the merger on the holding by hand.",
        });
        totalCheck++;
      }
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
      zeroBalance: scheme.closingUnits === 0 && rows.every((r) => r.status === "already-held" || r.status === "skipped"),
    });

    totalNew += schemeNew;
    invested += schemeInvested;
  }

  return {
    period: statement.period,
    schemes,
    unparsed: statement.unparsed,
    totals: { newLots: totalNew, alreadyHeld: totalHeld, invested: invested as Paise, toCheck: totalCheck },
    nps: (statement.nps ?? []).map((account) => planNps(db, account, statement.period?.to ?? null, scope)),
    deposits: planDeposits(db, statement.deposits ?? [], statement.period?.to ?? null, scope),
    notRead: statement.notRead ?? [],
  };
}

interface MergerPair { side: "out" | "in"; other: { scheme: number; row: number }; pairRef: string; ratio: number }

/**
 * CASJAN-6 · Each merger row matched with the other side: units leaving one
 * scheme and arriving in another, within a week of each other, at the same
 * fund house. When more than one could be the other side, the same amount
 * decides; when that still leaves more than one, nothing is paired.
 */
function pairMergers(schemes: CasScheme[]): Map<string, MergerPair> {
  const sides = { out: [] as { scheme: number; row: number }[], in: [] as { scheme: number; row: number }[] };
  schemes.forEach((s, i) => s.rows.forEach((r, j) => { if (r.merger) sides[r.merger].push({ scheme: i, row: j }); }));
  const rowOf = (x: { scheme: number; row: number }) => schemes[x.scheme]!.rows[x.row]!;
  const days = (a: IsoDate, b: IsoDate) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
  const pairs = new Map<string, MergerPair>();
  const used = new Set<string>();
  for (const out of sides.out) {
    const o = rowOf(out);
    let fits = sides.in.filter((i) =>
      !used.has(`${i.scheme}:${i.row}`) && i.scheme !== out.scheme && days(rowOf(i).date, o.date) <= 7 &&
      (schemes[i.scheme]!.amc === "" || schemes[out.scheme]!.amc === "" || schemes[i.scheme]!.amc === schemes[out.scheme]!.amc));
    if (fits.length > 1) fits = fits.filter((i) => Math.abs(rowOf(i).amount) === Math.abs(o.amount));
    if (fits.length !== 1) continue;
    const into = fits[0]!;
    const n = rowOf(into);
    if (o.units === 0 || n.units === 0) continue;
    used.add(`${into.scheme}:${into.row}`);
    const pairRef = `cas-merge:${createHash("sha256").update(
      `${schemes[out.scheme]!.isin ?? schemes[out.scheme]!.name}|${o.date}|${o.units}|` +
      `${schemes[into.scheme]!.isin ?? schemes[into.scheme]!.name}|${n.date}|${n.units}`,
    ).digest("hex").slice(0, 16)}`;
    const ratio = Math.abs(n.units) / Math.abs(o.units);
    pairs.set(`${out.scheme}:${out.row}`, { side: "out", other: into, pairRef, ratio });
    pairs.set(`${into.scheme}:${into.row}`, { side: "in", other: out, pairRef, ratio });
  }
  return pairs;
}

/** CASJAN-6 · One merger row, planned. The merged side is checked against the holding afterwards. */
function planMergerRow(db: DB, schemes: CasScheme[], pair: MergerPair | undefined, row: CasRow, ref: string): PlannedRow {
  if (!pair) {
    return {
      row, ref, status: "skipped",
      note: "One side of a scheme merger, with no row for the other scheme in this statement. Nothing is recorded; check it by hand.",
    };
  }
  const recorded = queryAll<{ n: number }>(
    db, `SELECT COUNT(*) AS n FROM holding_events WHERE source_ref = ?`, pair.pairRef,
  )[0]!.n > 0;
  if (recorded) return { row, ref, status: "already-held", note: "This merger is already recorded." };
  const other = schemes[pair.other.scheme]!;
  if (pair.side === "in") {
    return {
      row, ref, status: "merge",
      note: `Arrives from ${other.name}: carried across with the merger on that scheme, not bought.`,
    };
  }
  return {
    row, ref, status: "merge",
    merge: { intoScheme: pair.other.scheme, ratio: pair.ratio, pairRef: pair.pairRef },
    note: `Merged into ${other.name}: ${formatUnits(Math.abs(row.units))} units become ` +
      `${formatUnits(Math.abs(other.rows[pair.other.row]!.units))}, keeping what they cost and when they were bought. ` +
      "Not a sale, so no gain. A merger cannot be undone once recorded.",
  };
}

type Scope = ReturnType<typeof memberScope> | null;

function accountLabel(row: { name: string; nickname: string | null }): string {
  return row.nickname || row.name;
}

function planNps(db: DB, account: CasNpsAccount, periodEnd: IsoDate | null, scope: Scope): PlannedNps {
  const total = account.schemes.reduce((t, s) => t + s.value, 0) as Paise;
  const asOn = account.asOn ?? periodEnd;
  const difference = account.reportedValue === null ? 0 : account.reportedValue - total;
  const base: PlannedNps = {
    account, asOn, status: "new", accountId: null, accountName: null, candidates: [],
    sector: "non-government", total,
    disagreement: Math.abs(difference) > 100 ? difference as Paise : null,
    note: null,
  };
  if (account.schemes.length === 0) {
    return { ...base, status: "not-imported", note: "No scheme in this NPS section could be read." };
  }
  if (!asOn) {
    return { ...base, status: "not-imported", note: "The statement gives no date for this holding." };
  }

  const retirement = queryAll<{ id: string; name: string; nickname: string | null; institution: string | null }>(
    db,
    `SELECT id, name, nickname, institution FROM accounts
      WHERE kind = 'tracking' AND subtype = 'retirement' AND closed_at IS NULL ORDER BY name`,
  );
  const visible = retirement.filter((a) => !scope?.hides(a.id));
  const candidates = visible.map((a) => ({ id: a.id, name: accountLabel(a) }));

  const linked = account.pranLast4 ? npsAccountsByPran(db, account.pranLast4) : [];
  const mine = linked.find((n) => visible.some((a) => a.id === n.accountId));
  if (!mine && linked.length > 0) {
    // Somebody else's private NPS: making a second one would count it twice.
    return {
      ...base, status: "not-imported",
      note: "This PRAN is already tracked in the household, in an account you cannot see.",
    };
  }

  // Linked by PRAN; else the one hand-entered retirement balance that says NPS
  // and is not another PRAN's.
  const target = mine
    ? visible.find((a) => a.id === mine.accountId)!
    : (() => {
        const named = visible.filter((a) => looksLikeNps(a) && !getNpsAccount(db, a.id)?.pranLast4);
        return named.length === 1 ? named[0]! : null;
      })();
  if (!target) return { ...base, candidates };

  const sector = getNpsAccount(db, target.id)?.sector ?? "non-government";
  if (hasNpsSnapshot(db, target.id, asOn)) {
    return {
      ...base, status: "already-held", accountId: target.id, accountName: accountLabel(target), candidates, sector,
      note: "This statement's NPS holding is already recorded.",
    };
  }
  const previous = latestNpsSnapshot(db, target.id, asOn)?.schemes ?? [];
  const renamedFrom = continueSchemes(
    previous, account.schemes.map((s) => ({ tier: s.tier, scheme: s.name, pfm: s.pfm, schemeId: s.schemeId ?? null })),
  ).map((c) => c.renamedFrom);
  return {
    ...base, status: "update", accountId: target.id, accountName: accountLabel(target), candidates, sector,
    note: mine ? null : `Your "${accountLabel(target)}" will be linked to this PRAN and valued from it.`,
    ...(renamedFrom.some((r) => r !== null) ? { renamedFrom } : {}),
  };
}

/**
 * A bank, reduced to what two spellings of it share: the statement parser's
 * own bank ids first ("HDFC BANK LTD" and "HDFC Bank" are both hdfc), else the
 * name without the words every bank's name carries.
 */
export function bankKey(text: string | null | undefined): string | null {
  if (!text || text.trim() === "") return null;
  const known = bankForInstitution(text);
  if (known) return known;
  const words = text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/)
    .filter((w) => w !== "" && !["the", "bank", "ltd", "limited", "co", "india"].includes(w));
  return words.length > 0 ? words.join(" ") : null;
}

const DEPOSIT_SUBTYPE = { fd: "fixed-deposit", rd: "recurring-deposit", savings: "savings", current: "current" } as const;
const DEPOSIT_WORD = { fd: "FD", rd: "RD", savings: "savings", current: "current" } as const;

function planDeposits(db: DB, deposits: CasDeposit[], periodEnd: IsoDate | null, scope: Scope): PlannedDeposit[] {
  const accounts = queryAll<{
    id: string; name: string; nickname: string | null; kind: string; subtype: string;
    institution: string | null; last4: string | null;
  }>(
    db,
    `SELECT id, name, nickname, kind, subtype, institution, last4 FROM accounts
      WHERE closed_at IS NULL AND last4 IS NOT NULL AND last4 <> ''`,
  );
  const seen = new Set<string>();

  const planned = deposits.map((deposit): PlannedDeposit => {
    const asOn = deposit.asOn ?? periodEnd;
    const key = bankKey(deposit.bank);
    const base = { deposit, asOn, accountId: null, accountName: null };
    const identity = `${key}|${deposit.last4}`;
    if (seen.has(identity)) {
      return { ...base, action: "none", note: "Listed twice in this statement; counted once." };
    }
    seen.add(identity);

    const match = accounts.find((a) =>
      a.last4!.replace(/\D/g, "").endsWith(deposit.last4) &&
      key !== null && (bankKey(a.institution) === key || bankKey(a.name) === key));

    if (match && scope?.hides(match.id)) {
      return { ...base, action: "none", note: "Already tracked in the household, in an account you cannot see." };
    }
    if (match) {
      const named = { ...base, accountId: match.id, accountName: accountLabel(match) };
      const handValued = match.kind === "tracking" &&
        ["fixed-deposit", "recurring-deposit", "asset"].includes(match.subtype) && !getDepositTerms(db, match.id);
      if (!handValued || !asOn) {
        return {
          ...named, action: "none",
          note: `Already here as ${accountLabel(match)}. Its balance comes from what you record there, so nothing is added.`,
        };
      }
      const latest = latestValuation(db, match.id, asOn);
      if (latest && latest.asOf >= asOn) {
        return { ...named, action: "none", note: `Already here as ${accountLabel(match)}, valued on or after this date.` };
      }
      return { ...named, action: "revalue", note: `Already here as ${accountLabel(match)}: valued at this balance.` };
    }

    if (deposit.type === "savings" || deposit.type === "current") {
      return {
        ...base, action: "none",
        note: `Not tracked here. Add it under Accounts, with its last four digits ${deposit.last4}, ` +
          "and the next statement will recognise it.",
      };
    }

    // CASJAN-1 · Not by its number: perhaps by what it is.
    const likely = likelySameDeposit(db, deposit, key, accounts, scope);
    if (likely.length > 1) {
      return {
        ...base, action: "none",
        note: `Could be ${likely.map((l) => `"${l.name}"`).join(" or ")}: same bank, and ${likely[0]!.why}. ` +
          `Add the last four digits ${deposit.last4} to the right one under Accounts, and read the statement again.`,
      };
    }
    if (likely.length === 1) {
      const [l] = likely as [LikelyDeposit];
      const revalue = l.handValued && asOn !== null &&
        !((latestValuation(db, l.id, asOn)?.asOf ?? "") >= asOn);
      return {
        ...base, action: "link", accountId: l.id, accountName: l.name, revalue,
        note: `Looks like your "${l.name}": same bank, and ${l.why}. It will be given the last four digits ` +
          `${deposit.last4}${revalue ? " and valued at this balance" : ""}, not added a second time.`,
      };
    }

    if (!asOn) return { ...base, action: "none", note: "The statement gives no date for this balance." };
    return { ...base, action: "create", note: `A new ${DEPOSIT_WORD[deposit.type]} account will be added.` };
  });

  /*
   * td 06-12 · Two of the statement's deposits that both look like the one
   * account here (two ₹1,00,000 FDs at one bank, one typed in without its
   * number): linking both gave the account one last four, then the other,
   * and added neither, so a deposit went missing from net worth. Neither is
   * guessed, as when two accounts fit one deposit.
   */
  const links = new Map<string, number>();
  for (const p of planned) if (p.action === "link" && p.accountId) links.set(p.accountId, (links.get(p.accountId) ?? 0) + 1);
  return planned.map((p) => {
    if (p.action !== "link" || !p.accountId || (links.get(p.accountId) ?? 0) < 2) return p;
    const others = planned.filter((o) => o !== p && o.action === "link" && o.accountId === p.accountId)
      .map((o) => o.deposit.last4);
    return {
      deposit: p.deposit, asOn: p.asOn, accountId: null, accountName: null, action: "none",
      note: `Your "${p.accountName}" looks like this deposit and also the one ending ${others.join(", ")}. ` +
        `Add the last four digits to the right account under Accounts, and read the statement again.`,
    };
  });
}

interface LikelyDeposit { id: string; name: string; why: string; handValued: boolean }

/**
 * CASJAN-1 · Fixed and recurring deposits here, at the same bank, without
 * these last four digits, that agree with the statement on the principal,
 * the maturity date, or the amount. A deposit with some other last four is a
 * different deposit and is never offered; one whose figures agree on nothing
 * is not offered either, because two FDs at one bank are common.
 */
function likelySameDeposit(
  db: DB, deposit: CasDeposit, key: string | null, withLast4: { id: string }[], scope: Scope,
): LikelyDeposit[] {
  if (key === null || (deposit.type !== "fd" && deposit.type !== "rd")) return [];
  const numbered = new Set(withLast4.map((a) => a.id));
  const rows = queryAll<{
    id: string; name: string; nickname: string | null; subtype: string; institution: string | null;
    last4: string | null; opening_balance: number;
  }>(
    db,
    `SELECT id, name, nickname, subtype, institution, last4, opening_balance FROM accounts
      WHERE closed_at IS NULL AND kind = 'tracking' AND subtype IN ('fixed-deposit', 'recurring-deposit')`,
  );
  const wanted = deposit.type === "fd" ? "fixed-deposit" : "recurring-deposit";
  const out: LikelyDeposit[] = [];
  for (const a of rows) {
    if (a.subtype !== wanted || scope?.hides(a.id)) continue;
    if (numbered.has(a.id) && a.last4 && !a.last4.replace(/\D/g, "").endsWith(deposit.last4)) continue;
    if (bankKey(a.institution) !== key && bankKey(a.name) !== key) continue;
    const terms = getDepositTerms(db, a.id);
    const reasons: string[] = [];
    if (deposit.maturity && terms?.maturityDate === deposit.maturity) reasons.push(`it matures on ${formatDate(deposit.maturity)}`);
    if (deposit.principal !== null && terms?.principal === deposit.principal) {
      reasons.push(`it was opened with ${formatPaise(deposit.principal)}`);
    } else if (deposit.principal !== null && a.opening_balance === deposit.principal) {
      reasons.push(`it was opened with ${formatPaise(deposit.principal)}`);
    }
    if (reasons.length === 0 && a.opening_balance === deposit.balance) {
      reasons.push(`it holds ${formatPaise(deposit.balance)}`);
    }
    if (reasons.length === 0) continue;
    out.push({ id: a.id, name: accountLabel(a), why: reasons.join(" and "), handValued: !terms });
  }
  return out;
}

export interface CasApplyResult {
  lots: number;
  sales: number;
  dividends: number;
  instruments: number;
  /** CAS-NPS · PRANs whose schemes were recorded, and how many schemes. */
  npsAccounts?: number;
  npsSchemes?: number;
  /** CAS-DEP · Deposit accounts added, and hand-valued ones revalued. */
  depositsAdded?: number;
  depositsRevalued?: number;
  /** CASJAN-1 · Deposits already here, given their last four digits. */
  depositsLinked?: number;
  /** CASJAN-6 · Scheme mergers carried across. */
  mergers?: number;
}

/** CAS-NPS / CAS-DEP · Which of a plan's NPS and deposit lines the person ticked, and their choices. */
export interface CasSectionChoices {
  nps?: number[];
  /** Per NPS index: an existing retirement account's id, or "new". */
  npsTarget?: Record<number, string>;
  npsSector?: Record<number, NpsSector>;
  deposits?: number[];
  /** CASJAN-1 · Deposits offered as a link that the person would rather add as new. */
  depositsAsNew?: number[];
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
  db: DB, actor: Actor, plan: CasPlan, schemeIndexes: number[], choices: CasSectionChoices = {},
): CasApplyResult {
  return transact(db, () => {
    const result: CasApplyResult = { lots: 0, sales: 0, dividends: 0, instruments: 0 };
    applySections(db, actor, plan, choices, result);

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

    // CASJAN-6 · A merged scheme before the one it merged into, so the lots
    // are carried across before anything new lands in the new scheme.
    const merging = (i: number) => plan.schemes[i]?.rows.some((r) => r.status === "merge" && r.merge) ? 0 : 1;
    const order = [...new Set(schemeIndexes)].sort((a, b) => merging(a) - merging(b));

    for (const index of order) {
      const planned = plan.schemes[index];
      if (!planned || !planned.accountId) continue;

      let instrumentId = planned.instrumentId
        // A merger earlier in this confirmation may have made it.
        ?? (planned.scheme.isin ? listInstruments(db).find((i) => i.isin === planned.scheme.isin)?.id ?? null : null);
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

      // CASJAN-6 · The lots move into the scheme it merged into, cost and dates kept.
      for (const { row, merge } of planned.rows) {
        if (!merge) continue;
        if (queryAll(db, `SELECT 1 FROM holding_events WHERE source_ref = ?`, merge.pairRef).length > 0) continue;
        const holding = listHoldings(db, planned.accountId).find((h) => h.instrument_id === instrumentId);
        if (!holding) continue;
        const into = plan.schemes[merge.intoScheme]!.scheme;
        const intoId = (into.isin ? listInstruments(db).find((i) => i.isin === into.isin)?.id : undefined) ?? (() => {
          result.instruments++;
          return findOrCreateInstrument(db, actor, { name: into.name, kind: "mutual-fund", isin: into.isin, provider: "manual" }).id;
        })();
        recordMerger(db, actor, {
          holdingId: holding.id, date: row.date, ratio: merge.ratio, intoInstrumentId: intoId, sourceRef: merge.pairRef,
        });
        result.mergers = (result.mergers ?? 0) + 1;
      }
    }

    // ISS-05 · What was invested in the schemes ticked, not the whole statement.
    let investedApplied = 0;
    for (const index of new Set(schemeIndexes)) investedApplied += plan.schemes[index]?.invested ?? 0;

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
        `, ${formatPaise(investedApplied as Paise)} invested` +
        (result.npsSchemes ? `, ${result.npsSchemes} NPS ${result.npsSchemes === 1 ? "scheme" : "schemes"}` : "") +
        (result.depositsAdded ? `, ${result.depositsAdded} ${result.depositsAdded === 1 ? "deposit" : "deposits"} added` : "") +
        (result.depositsRevalued ? `, ${result.depositsRevalued} revalued` : "") +
        (result.depositsLinked ? `, ${result.depositsLinked} linked` : "") +
        (result.mergers ? `, ${result.mergers} ${result.mergers === 1 ? "scheme merger" : "scheme mergers"}` : ""),
    });

    return result;
  });
}

/** CAS-NPS / CAS-DEP · Write the ticked NPS holdings and deposits. Inside applyCasPlan's transaction. */
function applySections(
  db: DB, actor: Actor, plan: CasPlan, choices: CasSectionChoices, result: CasApplyResult,
): void {
  for (const index of choices.nps ?? []) {
    const planned = plan.nps?.[index];
    if (!planned || planned.status === "not-imported" || planned.status === "already-held" || !planned.asOn) continue;
    const chosen = choices.npsTarget?.[index];
    let accountId = chosen === "new" ? null : chosen ?? planned.accountId;
    if (accountId && !planned.candidates.some((c) => c.id === accountId) && accountId !== planned.accountId) {
      throw new Refusal("That retirement balance is not one this statement can go into.");
    }
    /*
     * td 03-12 · The plan was made before this confirmation. A second review
     * of the same CAS, confirmed after the first, would make a second account
     * for the PRAN (and double the NPS in net worth): the account the first
     * one made is used, and a holding already recorded for the date is skipped.
     */
    if (!accountId && planned.account.pranLast4) {
      accountId = npsAccountsByPran(db, planned.account.pranLast4)[0]?.accountId ?? null;
    }
    if (accountId && hasNpsSnapshot(db, accountId, planned.asOn)) continue;
    if (!accountId) {
      accountId = createAssetAccount(db, actor, {
        name: planned.account.pranLast4 ? `NPS · PRAN ending ${planned.account.pranLast4}` : "NPS",
        subtype: "retirement",
        institution: planned.account.cra ? `NPS (${planned.account.cra})` : "NPS",
        holderMemberId: actor.memberId,
        asOf: planned.asOn,
      }).id;
    }
    setNpsAccount(db, actor, accountId, {
      ...(planned.account.pranLast4 ? { pranLast4: planned.account.pranLast4 } : {}),
      ...(planned.account.cra ? { cra: planned.account.cra } : {}),
      sector: choices.npsSector?.[index] ?? planned.sector,
    });
    // CASJAN-2 · Each scheme keeps the key of the one it continues, under a new name or not.
    const keys = continueSchemes(
      latestNpsSnapshot(db, accountId, planned.asOn)?.schemes ?? [],
      planned.account.schemes.map((s) => ({ tier: s.tier, scheme: s.name, pfm: s.pfm, schemeId: s.schemeId ?? null })),
    );
    recordNpsSnapshot(db, actor, accountId, planned.asOn, planned.account.schemes.map((s, i) => ({
      tier: s.tier, scheme: s.name, pfm: s.pfm, schemeClass: s.schemeClass,
      units: s.units, nav: s.nav, value: s.value, schemeKey: keys[i]!.key,
    })));
    result.npsAccounts = (result.npsAccounts ?? 0) + 1;
    result.npsSchemes = (result.npsSchemes ?? 0) + planned.account.schemes.length;
  }

  for (const index of choices.deposits ?? []) {
    const planned = plan.deposits?.[index];
    if (!planned || !planned.asOn) continue;
    const d = planned.deposit;
    const asNew = (choices.depositsAsNew ?? []).includes(index);
    if (planned.action === "link" && planned.accountId && !asNew) {
      // A second review of the same CAS, confirmed after the first, links nothing new and values once.
      updateAccount(db, actor, planned.accountId, { last4: d.last4 });
      if (planned.revalue && !((latestValuation(db, planned.accountId, planned.asOn)?.asOf ?? "") >= planned.asOn)) {
        recordValuation(db, actor, {
          accountId: planned.accountId, value: d.balance, asOf: planned.asOn, note: "From a CAS",
        });
      }
      result.depositsLinked = (result.depositsLinked ?? 0) + 1;
    } else if (planned.action === "revalue" && planned.accountId) {
      recordValuation(db, actor, {
        accountId: planned.accountId, value: d.balance, asOf: planned.asOn, note: "From a CAS",
      });
      result.depositsRevalued = (result.depositsRevalued ?? 0) + 1;
    } else if ((planned.action === "create" || (planned.action === "link" && asNew)) && (d.type === "fd" || d.type === "rd")) {
      // td 03-12 · Added since the plan was made (a second review of the same
      // CAS confirmed after the first): not added again.
      const key = bankKey(d.bank);
      const added = queryAll<{ institution: string | null; name: string; last4: string | null }>(db,
        `SELECT institution, name, last4 FROM accounts WHERE closed_at IS NULL AND last4 IS NOT NULL AND last4 <> ''`,
      ).some((a) => a.last4!.replace(/\D/g, "").endsWith(d.last4) && key !== null &&
        (bankKey(a.institution) === key || bankKey(a.name) === key));
      if (added) continue;
      createAccount(db, actor, {
        name: `${d.bank} ${DEPOSIT_WORD[d.type]} ${d.last4}`,
        kind: "tracking", subtype: DEPOSIT_SUBTYPE[d.type],
        institution: d.bank, last4: d.last4,
        openingBalance: d.balance, openingDate: planned.asOn,
        holderMemberId: actor.memberId,
      });
      result.depositsAdded = (result.depositsAdded ?? 0) + 1;
    }
  }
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
