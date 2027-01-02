/**
 * F19 · Asset accounts, holdings and lots — the database side of `07`.
 *
 * The maths lives in `portfolio/holdings.ts` and knows nothing about storage.
 *
 * ## R30, the firewall
 *
 * `07` §1: "The firewall is the whole design." `05` §5 excluded net worth
 * because every budgeting app that added it became a dashboard; the exclusion
 * was reversed, and R30 is the containment that makes the reversal safe.
 *
 * Two of its invariants are structural here rather than enforced:
 *
 * - **FW1** — an asset account is a Tracking account, and `to_budget` only
 *   ever counts Budget accounts (`docs/dev/01-engine-derivation.md` §3). No
 *   code path exists that could put market value into Ready to Assign.
 * - **FW7** — a price refresh writes to `prices`, which the budget engine
 *   never reads. It cannot create, modify or delete a transaction because it
 *   has no access to that table from here.
 *
 * The rest are enforced explicitly, and `assets.test.ts` asserts all ten.
 * Q15 declined making R30 a build gate, so these are tests and a review item,
 * not a blocker — see `09` §7 for the accepted risk.
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { Refusal, Missing } from "../core/refusal.ts";
import { appendEvent, registerUndoHandler, type Actor, type LoggedEvent } from "../core/events.ts";
import { nowIST, todayIST, formatDate, daysBetween, addDays, type IsoDate } from "../core/dates.ts";
import { allocateByWeight, formatPaise, type Paise } from "../core/money.ts";
import { convertMinor, isCurrency } from "../core/currency.ts";
import { SIMPLE_TRACKING_SUBTYPES, createAccount, getAccount } from "./accounts.ts";
import { createTransaction, UndoRefused } from "./transactions.ts";
import { dependantsOf } from "./dependants.ts";
import { baseCurrency, refuseFigureInOtherCurrency } from "./fx.ts";
import { parseIdentifier } from "../portfolio/bhavcopy.ts";
import { computedDepositValue } from "./deposits.ts";
import { undoHandbookDetails } from "./handbook-fields.ts";
import {
  makeLot, previewSale, totalUnits, costBasis, averageCost, averageUnitPrice, marketValue,
  unrealisedGain, absoluteReturn, xirr, holdingCashFlows, decomposeGain, heldSince, oldEnoughForXirr,
  applySplit, bonusLot, applyMerger, applyReturnOfCapital, formatUnits, valueOf,
  type Lot, type Holding, type Milliunits, type MicroRupees,
  type SalePreview, type GainDecomposition, type CashFlow,
} from "../portfolio/holdings.ts";
import { csvCell } from "../core/csv.ts";

export const INSTRUMENT_KINDS = ["mutual-fund", "equity", "etf", "bond", "commodity", "other", "business-trust"] as const;
export type InstrumentKind = (typeof INSTRUMENT_KINDS)[number];

/**
 * TAX-65 · Kinds traded on an exchange and priced from its closing files: a
 * share, an ETF, and a REIT or InvIT unit (a business trust, migration 0097).
 */
export function exchangeTraded(kind: string): boolean {
  return kind === "equity" || kind === "etf" || kind === "business-trust";
}

/**
 * WEALTH-39 · The dearest a single unit of anything is allowed to be, in
 * rupees. The costliest listed shares trade in lakhs; a hundred crore a unit is
 * a slipped key, and 1e30 put a holding worth 1e31 rupees into net worth.
 */
export const MAX_UNIT_PRICE_RUPEES = 1_000_000_000;

/** F19.11 · The allocation buckets, in the sense Indian investing uses. */
export const ASSET_CLASSES = ["equity", "debt", "hybrid", "gold", "cash", "real-estate", "other"] as const;
export type AssetClass = (typeof ASSET_CLASSES)[number];

export const ASSET_CLASS_LABELS: Record<AssetClass, string> = {
  equity: "Equity",
  debt: "Debt",
  hybrid: "Hybrid",
  gold: "Gold",
  cash: "Cash & deposits",
  "real-estate": "Real estate",
  other: "Other",
};

export type Region = "domestic" | "international";

/** The class a kind unambiguously implies; null where it does not (a fund). */
export function classFromKind(kind: InstrumentKind): AssetClass | null {
  switch (kind) {
    case "equity":
    case "etf": return "equity";
    case "bond": return "debt";
    case "commodity": return "gold";
    // mutual-fund, other — the household classifies these; and a business
    // trust, which may be property (a REIT) or roads and power lines (an InvIT).
    default: return null;
  }
}
export type PriceProvider = "mfapi" | "alphavantage" | "manual";

export interface Instrument {
  id: string;
  name: string;
  kind: InstrumentKind;
  symbol: string | null;
  isin: string | null;
  currency: string;
  provider: PriceProvider;
  manual_only: number;
  refresh: "daily" | "weekly" | "never";
  /** F19.11 · null until classified; a fund's kind cannot imply it. */
  asset_class: AssetClass | null;
  region: Region | null;
  /**
   * BONDS-1 · A bond listed on an exchange (1), or not (0); null when nobody
   * has said. Only a bond's is read: its tax turns on it, under s112 or s50AA.
   */
  listed: number | null;
  /**
   * WEALTH-40 · The highest price quoted on the exchange on 31-01-2018 (the
   * NAV that day for a fund unit), in millionths per unit as quoted then,
   * before any later split or bonus; null until entered. See
   * `setGrandfatheredPrice`.
   */
  gf_price: number | null;
  /** WEALTH-40 · The day `gf_price` was quoted: 31-01-2018, or the trading day before. */
  gf_price_date: IsoDate | null;
}

export interface HoldingRecord {
  id: string;
  account_id: string;
  instrument_id: string;
  note: string | null;
  closed_at: string | null;
  /** BUDGET26-1 · Migration 0081: a Sovereign Gold Bond bought at issue or on the exchange; null otherwise. */
  sgb_origin?: "issue" | "exchange" | null;
}

export const ASSET_SUBTYPES = [
  "investment", "retirement", "physical", "commodity",
] as const;
export type AssetSubtype = (typeof ASSET_SUBTYPES)[number];

export const ASSET_LABELS: Record<AssetSubtype, string> = {
  investment: "Investment account",
  retirement: "Retirement balance",
  physical: "Physical asset",
  commodity: "Commodity holding",
};

/** R23.3 · A manual valuation goes stale, and says so. */
export const VALUATION_STALE_DAYS = 180;
/** R32.4 · A rate older than this is flagged wherever a converted figure shows. */
export const FX_STALE_DAYS = 5;

// ---------------------------------------------------------------------------
// R23 · Asset accounts
// ---------------------------------------------------------------------------

export function createAssetAccount(
  db: DB, actor: Actor,
  input: {
    name: string;
    subtype: AssetSubtype;
    institution?: string | null;
    currency?: string;
    /** H2 · Whose asset this is. Null means the household's. */
    holderMemberId?: string | null;
    /** H2.2 · Private assets are visible only to their holder. */
    visibility?: "household" | "private";
    /** For a manually valued asset — R23.2 records it as dated history. */
    openingValue?: Paise;
    asOf?: IsoDate;
  },
) {
  /*
   * WEBUX-9 · The route passes the form's subtype through a cast, so a value
   * outside the list ("gold", "abc") reached ASSET_LABELS[subtype].toLowerCase()
   * and answered 500. It is the domain's list, so the domain refuses it.
   */
  if (!(ASSET_SUBTYPES as readonly string[]).includes(input.subtype)) {
    throw new Refusal(
      `Pick a kind of asset: ${ASSET_SUBTYPES.map((s) => ASSET_LABELS[s].toLowerCase()).join(", ")}.`,
    );
  }
  return transact(db, () => {
    // FW1: a Tracking account, so it can never fund the budget.
    const account = createAccount(db, actor, {
      name: input.name,
      kind: "tracking",
      holderMemberId: input.holderMemberId,
      visibility: input.visibility,
      subtype: "asset",
      institution: input.institution ?? null,
      openingBalance: 0,
      openingDate: input.asOf ?? todayIST(),
    });

    execute(
      db, `UPDATE accounts SET subtype = ?, currency = ? WHERE id = ?`,
      input.subtype, input.currency ?? "INR", account.id,
    );

    if (input.openingValue !== undefined && input.openingValue > 0) {
      recordValuation(db, actor, {
        accountId: account.id,
        value: input.openingValue,
        asOf: input.asOf ?? todayIST(),
      });
    }

    appendEvent(db, actor, {
      entity: "asset-account", entityId: account.id, action: "create",
      after: { name: input.name, subtype: input.subtype },
      summary: `Added ${ASSET_LABELS[input.subtype].toLowerCase()} "${input.name}"`,
    });

    return getAccount(db, account.id)!;
  });
}

export function listAssetAccounts(
  db: DB,
  opts: { includeClosed?: boolean; viewerMemberId?: string | null } = {},
) {
  return queryAll<{
    id: string; name: string; nickname: string | null; subtype: string; currency: string;
    institution: string | null; closed_at: string | null;
  }>(
    db,
    `SELECT id, name, nickname, subtype, currency, institution, closed_at FROM accounts
      WHERE kind = 'tracking' AND subtype IN (${ASSET_SUBTYPES.map(() => "?").join(",")})
      ${opts.includeClosed ? "" : "AND closed_at IS NULL"}
      ${opts.viewerMemberId !== undefined
        ? "AND (visibility = 'household' OR holder_member_id IS ?)" : ""}
      ORDER BY name`,
    ...ASSET_SUBTYPES,
    ...(opts.viewerMemberId !== undefined ? [opts.viewerMemberId ?? null] : []),
  );
}

/**
 * Every tracking account whose worth a person can state directly.
 *
 * Two kinds of asset used to live side by side and never meet: one created on
 * the accounts form, valued by whatever its register added up to, and one
 * created in Portfolio, valued by dated valuations. Only the second appeared
 * on the valuations screen or answered the revalue route, so a PPF or a fixed
 * deposit entered through the obvious door could never be marked to its real
 * worth — the demo household's own PPF sat at its opening figure for
 * thirty-six months.
 *
 * They are one thing now, under one rule: a tracking account is worth its
 * balance unless somebody has said otherwise, and a dated valuation is how you
 * say otherwise.
 */
export function listValuableAccounts(
  db: DB,
  opts: { includeClosed?: boolean; viewerMemberId?: string | null } = {},
) {
  const subtypes = [...ASSET_SUBTYPES, ...SIMPLE_TRACKING_SUBTYPES];
  return queryAll<{
    id: string; name: string; nickname: string | null; subtype: string; currency: string;
    institution: string | null; closed_at: string | null;
  }>(
    db,
    `SELECT id, name, nickname, subtype, currency, institution, closed_at FROM accounts
      WHERE kind = 'tracking' AND subtype IN (${subtypes.map(() => "?").join(",")})
      ${opts.includeClosed ? "" : "AND closed_at IS NULL"}
      ${opts.viewerMemberId !== undefined
        ? "AND (visibility = 'household' OR holder_member_id IS ?)" : ""}
      ORDER BY name`,
    ...subtypes,
    ...(opts.viewerMemberId !== undefined ? [opts.viewerMemberId ?? null] : []),
  );
}

/**
 * The sign a stated valuation must carry, given what kind of account it is.
 *
 * Net worth decides which side of the statement a tracking account lands on by
 * the sign of its value: positive is an asset, negative a liability. The
 * revalue-everything screen stored `Math.abs`, so revaluing an "other
 * liability" filed a debt as an asset and net worth moved by twice it — up by
 * the amount instead of down.
 *
 * A person typing a figure for a loan they still owe will write it positive,
 * and they are not wrong to. So the sign comes from the subtype rather than
 * from what they typed, and neither screen has to ask.
 */
export function signedValuation(subtype: string, value: Paise): Paise {
  const magnitude = Math.abs(value);
  return (subtype === "liability" ? -magnitude : magnitude) as Paise;
}

/** R23.2 · A dated valuation, never a mutable single number. */
export function recordValuation(
  db: DB, actor: Actor,
  input: {
    accountId: string; value: Paise; asOf: IsoDate; note?: string | null;
    /** ENG-23 · On a sale, the money it brought into a budget account. Not income. */
    proceedsTransactionId?: string | null;
  },
): void {
  transact(db, () => {
    const id = newId();
    execute(
      db,
      `INSERT INTO asset_valuations (id,account_id,as_of,value,note,created_at,created_by)
       VALUES (?,?,?,?,?,?,?)`,
      id, input.accountId, input.asOf, input.value, input.note ?? null,
      nowIST(), actor.memberId,
    );
    if (input.proceedsTransactionId) {
      execute(db, `UPDATE asset_valuations SET proceeds_transaction_id = ? WHERE id = ?`,
        input.proceedsTransactionId, id);
    }
    appendEvent(db, actor, {
      entity: "asset-account", entityId: input.accountId, action: "value",
      after: { value: input.value, asOf: input.asOf },
      summary: `Valued at ${formatPaise(input.value)} as of ${formatDate(input.asOf)}`,
    });
  });
}

/**
 * R32 · A hand-valued account's worth in the base currency.
 *
 * A valuation is a number somebody typed for an account, and an account has a
 * currency. The unit-holding path has always converted — a USD instrument is
 * priced in dollars and carried at the dated rate — but this one summed the
 * number in as it stood, so an overseas account worth $40,000 was counted as
 * ₹40,000 in net worth and labelled "USD" in the allocation beside it. The two
 * paths disagreed and only one of them was ever exercised.
 *
 * Missing rate: the same convention the holdings path uses — carry it at 1 and
 * mark it stale, rather than dropping an asset out of net worth silently.
 */
/**
 * Money that has moved through a tracking account since its stated valuation.
 *
 * B56 settled that a stated figure beats the running balance, because that is
 * the only way to say what a PPF or a fixed deposit has actually grown to. What
 * it did not settle is what happens when somebody then *contributes* — pays
 * ₹10,000 into that PPF from the Accounts screen. The stated value keeps
 * winning, the contribution vanishes from net worth and the portfolio, and
 * nothing says why.
 *
 * Resolving it by adding the movements would be wrong for a revalued flat,
 * where the stated figure already includes everything. Resolving it by ignoring
 * them is what produces the missing ₹10,000. So neither: the divergence is
 * reported, and the person decides — which is what this app already does when a
 * statement and the ledger disagree, rather than silently adopting either.
 */
export function movementSinceValuation(
  db: DB, accountId: string, asOf = todayIST(),
): { since: IsoDate; amount: Paise } | null {
  const valuation = queryOne<{ as_of: string }>(
    db,
    `SELECT as_of FROM asset_valuations WHERE account_id = ?
      ORDER BY as_of DESC, created_at DESC LIMIT 1`,
    accountId,
  );
  if (!valuation) return null;

  const row = queryOne<{ total: number }>(
    db,
    `SELECT COALESCE(SUM(amount), 0) AS total FROM transactions
      WHERE account_id = ? AND deleted_at IS NULL
        AND date > ? AND date <= ?`,
    accountId, valuation.as_of, asOf,
  );
  const amount = (row?.total ?? 0) as Paise;
  return amount === 0 ? null : { since: valuation.as_of as IsoDate, amount };
}

export interface AssetEvent {
  asOf: IsoDate;
  value: Paise;
  /** Movement from the previous entry, so the page does not do arithmetic. */
  change: Paise;
  note: string | null;
  recordedAt: string;
  recordedBy: string | null;
}

/**
 * Everything that has happened to a hand-valued asset, oldest first.
 *
 * The history was always recorded — `asset_valuations` is a dated series with
 * a note on each row, which is what R23.2 insisted on instead of one mutable
 * number. Nothing displayed it. So buying gold, adding to it and selling half
 * produced three rows nobody could see, and the screen showed only the latest
 * figure: a ledger keeping a history and then behaving as though it had not.
 *
 * The change between entries is computed here rather than in the template,
 * because it is arithmetic on money and belongs where money arithmetic lives.
 */
export function assetHistory(db: DB, accountId: string): AssetEvent[] {
  const rows = queryAll<{
    as_of: string; value: number; note: string | null;
    created_at: string; member_name: string | null;
  }>(
    db,
    `SELECT v.as_of, v.value, v.note, v.created_at, m.name AS member_name
       FROM asset_valuations v
       LEFT JOIN members m ON m.id = v.created_by
      WHERE v.account_id = ?
      ORDER BY v.as_of, v.created_at`,
    accountId,
  );

  let previous = 0;
  return rows.map((row) => {
    const change = (row.value - previous) as Paise;
    previous = row.value;
    return {
      asOf: row.as_of as IsoDate,
      value: row.value as Paise,
      change,
      note: row.note,
      recordedAt: row.created_at,
      recordedBy: row.member_name,
    };
  });
}

export function valuationInBase(
  db: DB,
  account: { id: string; currency: string },
  asOf = todayIST(),
  baseCurrency = "INR",
): (StandingValuation & { fx: FxQuote | null }) | null {
  const valuation = standingValuation(db, account.id, asOf);
  if (!valuation) return null;
  if (account.currency === baseCurrency) return { ...valuation, fx: null };

  /*
   * The rate as of the date being asked about, not the date of the valuation —
   * the same way a holding is converted. "Net worth as of today" means today's
   * rate applied to the latest known balance; the alternative freezes a figure
   * at the rate of the day somebody happened to type it in.
   */
  const fx = fxRate(db, account.currency, baseCurrency, asOf);
  /*
   * ENGINE-1 (weekly 09-12-2026) · A figure computed from a deposit's terms is
   * in the account's own minor units, like its opening balance and register
   * (fils, yen), so it is converted as a balance is. Multiplying it as if it
   * were hundredths counted a KWD 1,000 deposit at 275 as ₹27,50,000 and
   * ¥10,00,000 at 0.56 as ₹5,600. A hand valuation keeps its reading.
   */
  const value = valuation.source === "terms" && isCurrency(account.currency) && isCurrency(baseCurrency)
    ? convertMinor(valuation.value, account.currency, baseCurrency, fx?.rate ?? 1)
    : Math.round(valuation.value * (fx?.rate ?? 1));
  return {
    ...valuation,
    value: value as Paise,
    stale: valuation.stale || fx === null || fx.stale,
    fx,
  };
}

export interface Valuation {
  value: Paise;
  asOf: IsoDate;
  /** R23.3 · Flagged after the configured interval, never silently trusted. */
  stale: boolean;
  ageDays: number;
}

/** A valuation, and whether it was typed by hand or computed from deposit terms. */
export interface StandingValuation extends Valuation {
  source: "hand" | "terms";
}

/**
 * DEPOSITS · What an account is worth on `asOf`, by whichever figure stands.
 *
 * Without deposit terms, the latest hand valuation, as it always was. With
 * them, the figure the terms compute for that day — unless a hand valuation is
 * dated on or after the computed figure's basis date (the latest of the day
 * the terms were saved, the start date and, for a kind that reads the
 * register, the last contribution). That valuation is newer information than
 * the arithmetic, so it wins; an older one has been superseded by the terms.
 * See `deposits.ts`.
 */
export function standingValuation(
  db: DB, accountId: string, asOf = todayIST(),
): StandingValuation | null {
  const hand = latestValuation(db, accountId, asOf);
  const computed = computedDepositValue(db, accountId, asOf);
  if (!computed) return hand ? { ...hand, source: "hand" } : null;
  if (hand && hand.asOf >= computed.basisDate) return { ...hand, source: "hand" };
  return { value: computed.value, asOf, stale: false, ageDays: 0, source: "terms" };
}

export function latestValuation(
  db: DB, accountId: string, today = todayIST(),
): Valuation | null {
  /*
   * WEALTH-15 · For a past day, the valuation that stood on that day. Every
   * valuation was read regardless of date, so a flat revalued in September
   * carried September's figure into June's snapshot. Today's reading is
   * unchanged: the latest, whatever its date, like a future-dated transaction.
   */
  const row = queryOne<{ value: number; as_of: string }>(
    db,
    `SELECT value, as_of FROM asset_valuations WHERE account_id = ? AND as_of <= ?
      ORDER BY as_of DESC, created_at DESC LIMIT 1`,
    accountId, today < todayIST() ? today : "9999-12-31",
  );
  if (!row) return null;

  const ageDays = daysBetween(row.as_of, today);
  return {
    value: row.value,
    asOf: row.as_of,
    stale: ageDays > VALUATION_STALE_DAYS,
    ageDays,
  };
}

// ---------------------------------------------------------------------------
// R24 · Instruments and holdings
// ---------------------------------------------------------------------------

export function findOrCreateInstrument(
  db: DB, actor: Actor,
  input: {
    name: string; kind: InstrumentKind; symbol?: string | null; isin?: string | null;
    currency?: string; provider?: PriceProvider; manualOnly?: boolean;
    /**
     * BONDS-1 · A bond's listing, when the person has said. ENG-15 · A share's
     * too; null on a share is taxed as listed. Ignored for any other kind.
     */
    listed?: boolean | null;
  },
  /**
   * The viewer's hidden instruments (memberScope().instruments), when a
   * member typed the ISIN or symbol. One held only in another member's
   * private accounts is never matched — attaching to it would show its name,
   * kind and prices — and a new instrument is made instead (review 3).
   */
  hidden?: ReadonlySet<string>,
): Instrument {
  // WEALTH-39 · An unknown kind reached the table's CHECK and answered 500.
  if (!(INSTRUMENT_KINDS as readonly string[]).includes(input.kind)) {
    throw new Refusal(`"${input.kind}" is not a kind of holding this knows — pick one from the list.`);
  }
  return transact(db, () => {
    // R24.6: match on ISIN first — it survives a change of price provider.
    const visible = (rows: Instrument[]): Instrument | null =>
      rows.find((i) => !hidden?.has(i.id)) ?? null;
    const existing =
      (input.isin
        ? visible(queryAll<Instrument>(
            db, `SELECT * FROM instruments WHERE isin = ? ORDER BY created_at, id`, input.isin,
          ))
        : null) ??
      (input.symbol
        ? visible(queryAll<Instrument>(
            db, `SELECT * FROM instruments WHERE symbol = ? AND provider = ? ORDER BY created_at, id`,
            input.symbol, input.provider ?? "manual",
          ))
        : null);
    if (existing) return existing;

    const id = newId();
    execute(
      db,
      `INSERT INTO instruments
         (id,name,kind,symbol,isin,currency,provider,manual_only,refresh,asset_class,region,listed,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, input.name, input.kind, input.symbol ?? null, input.isin ?? null,
      input.currency ?? "INR", input.provider ?? "manual",
      input.manualOnly ? 1 : 0,
      // P4: equities burn a scarce daily quota; funds do not.
      input.kind === "equity" || input.kind === "etf" ? "daily" : "daily",
      // F19.11: seed the class the kind decides; leave a fund's null (N9).
      classFromKind(input.kind),
      // F20: a non-INR instrument is international by default.
      (input.currency ?? "INR") === "INR" ? "domestic" : "international",
      listedKind(input.kind) && input.listed != null ? (input.listed ? 1 : 0) : null,
      nowIST(),
    );

    const instrument = queryOne<Instrument>(db, `SELECT * FROM instruments WHERE id = ?`, id)!;
    appendEvent(db, actor, {
      entity: "instrument", entityId: id, action: "create", after: instrument,
      summary: `Added the instrument "${input.name}"`,
    });
    return instrument;
  });
}

/**
 * F19.11 · Set an instrument's class and region.
 *
 * A fund's kind cannot imply its class — the household is the authority — so
 * this is how "Unclassified" gets emptied. Logged, because a reclassification
 * changes what every allocation report shows.
 */
export function classifyInstrument(
  db: DB, actor: Actor, instrumentId: string,
  input: { assetClass: AssetClass | null; region?: Region | null },
): void {
  transact(db, () => {
    const before = getInstrument(db, instrumentId);
    if (!before) throw new Missing("That instrument does not exist.");

    execute(
      db, `UPDATE instruments SET asset_class = ?, region = ? WHERE id = ?`,
      input.assetClass,
      input.region ?? before.region ?? (before.currency === "INR" ? "domestic" : "international"),
      instrumentId,
    );

    appendEvent(db, actor, {
      entity: "instrument", entityId: instrumentId, action: "classify",
      before: { asset_class: before.asset_class, region: before.region },
      after: { asset_class: input.assetClass, region: input.region ?? before.region },
      summary: input.assetClass
        ? `Classified ${before.name} as ${ASSET_CLASS_LABELS[input.assetClass]}`
        : `Cleared the class on ${before.name}`,
    });
  });
}

/**
 * WEALTH-11 · An instrument typed by hand before, found again by what was
 * typed: the same name (ignoring case and surrounding spaces), kind and
 * currency, with no symbol or ISIN to go by. The by-hand form has neither, so
 * `findOrCreateInstrument` never matched and a second purchase of "Fictional
 * Co" became a second instrument and holding — FIFO could not see across the
 * two and a price entered on one was not seen by the other.
 *
 * `hidden` is the viewer's member-scope set: an instrument only another
 * member's private accounts hold is never matched, so typing its name does
 * not attach to it (and reveal its prices).
 */
export function findManualInstrument(
  db: DB, input: { name: string; kind: string; currency: string }, hidden: ReadonlySet<string>,
): Instrument | null {
  const candidates = queryAll<Instrument>(
    db,
    `SELECT * FROM instruments
      WHERE provider = 'manual' AND symbol IS NULL AND isin IS NULL
        AND kind = ? AND currency = ? AND lower(trim(name)) = lower(trim(?))
      ORDER BY created_at, id`,
    input.kind, input.currency, input.name,
  );
  return candidates.find((i) => !hidden.has(i.id)) ?? null;
}

/**
 * The kinds whose listing changes their tax: a bond (s112 or s50AA) and,
 * ENG-15, a share (s111A/s112A or s112 and slab). Null means "not recorded":
 * a bond is then taxed as unlisted and a share as listed — the rate each was
 * taxed at before the question was asked.
 */
export function listedKind(kind: string): boolean {
  return kind === "bond" || kind === "equity";
}

/**
 * BONDS-1 · Say whether a bond is listed on an exchange.
 *
 * A listed bond held over 12 months is long-term under s112; an unlisted one
 * is slab-rated under s50AA however long it is held. Logged, because it moves
 * a gain from one rate to another. ENG-15 · A share likewise: an unlisted one
 * is 24 months and s112, not 12 and s112A.
 */
export function setInstrumentListed(
  db: DB, actor: Actor, instrumentId: string, listed: boolean | null,
): void {
  transact(db, () => {
    const before = getInstrument(db, instrumentId);
    if (!before) throw new Missing("That instrument does not exist.");
    if (!listedKind(before.kind)) {
      throw new Refusal("Only a bond or a share is recorded as listed or not — the rest are taxed by their kind.");
    }
    const value = listed === null ? null : listed ? 1 : 0;
    if (before.listed === value) return;

    execute(db, `UPDATE instruments SET listed = ? WHERE id = ?`, value, instrumentId);
    appendEvent(db, actor, {
      entity: "instrument", entityId: instrumentId, action: "listed",
      before: { listed: before.listed }, after: { listed: value },
      summary: value === 1
        ? `Recorded ${before.name} as listed on an exchange`
        : value === 0
          ? `Recorded ${before.name} as not listed`
          : `Cleared whether ${before.name} is listed`,
    });
  });
}

/**
 * WEALTH-40 · The fair market value on 31-01-2018 that s112A grandfathering
 * uses, kept apart from the price history.
 *
 * Section 55(2)(ac) of the Income-tax Act, 1961, inserted by the Finance Act
 * 2018 (incometaxindia.gov.in/Acts/Finance Acts/2018/102120000000071888.htm,
 * read 08-12-2026 and again 11-12-2026), Explanation (a): for a listed asset
 * "the highest price of the capital asset quoted on such exchange on the said
 * date"; proviso: where there was no trading that day, "the highest price of
 * such asset on such exchange on a date immediately preceding" it on which it
 * was traded; (b) for a unit not listed, "the net asset value of such unit as
 * on the said date".
 *
 * The price history keeps one price a day, which for a share is the exchange's
 * close (or what somebody typed), so a close could stand in for the high and
 * the gain came out too large. This field holds only the figure the law names,
 * as quoted that day; `date` is 31-01-2018, or for a listed asset the earlier
 * trading day when there was no trade on the 31st. A fund's NAV is the NAV on
 * 31-01-2018 itself. Null `price` clears it.
 */
export function setGrandfatheredPrice(
  db: DB, actor: Actor, instrumentId: string, input: { price: number; date: IsoDate } | null,
): void {
  transact(db, () => {
    const before = getInstrument(db, instrumentId);
    if (!before) throw new Missing("That instrument does not exist.");
    if (before.kind === "bond" || before.kind === "commodity") {
      throw new Refusal(
        "Only a share, an equity fund's units or a business trust's units are grandfathered under s112A.",
      );
    }
    let price: number | null = null;
    let date: IsoDate | null = null;
    if (input) {
      if (!Number.isSafeInteger(input.price) || input.price <= 0
        || input.price > MAX_UNIT_PRICE_RUPEES * 1_000_000) {
        throw new Refusal(
          `A price has to be above zero and no more than ₹${MAX_UNIT_PRICE_RUPEES.toLocaleString("en-IN")} a unit.`,
        );
      }
      if (input.date > "2018-01-31") {
        throw new Refusal(
          "The price has to be from 31-01-2018, or from the trading day before it when there was no trade that day.",
        );
      }
      if (before.kind === "mutual-fund" && input.date !== "2018-01-31") {
        throw new Refusal("A fund unit's value is its NAV on 31-01-2018 itself.");
      }
      if (input.date < "2017-01-01") {
        throw new Refusal(
          `${formatDate(input.date)} is too far back to be the trading day before 31-01-2018.`,
        );
      }
      price = input.price;
      date = input.date;
    }
    if (before.gf_price === price && before.gf_price_date === date) return;
    execute(db, `UPDATE instruments SET gf_price = ?, gf_price_date = ? WHERE id = ?`, price, date, instrumentId);
    appendEvent(db, actor, {
      entity: "instrument", entityId: instrumentId, action: "grandfathered-price",
      before: { gf_price: before.gf_price, gf_price_date: before.gf_price_date },
      after: { gf_price: price, gf_price_date: date },
      summary: date
        ? `Recorded ${before.name}'s ${before.kind === "mutual-fund" ? "NAV" : "highest price"} on ${formatDate(date)} for s112A`
        : `Cleared ${before.name}'s 31-01-2018 price for s112A`,
    });
  });
}

/**
 * BUDGET26-1 · Record whether a holding is a Sovereign Gold Bond and how it
 * was bought: at issue from the RBI, or on the exchange. Null clears it. From
 * 1 April 2026 only a bond bought at issue and redeemed at maturity is exempt
 * (capital-gains-tax.ts, `SGB_RULE_FROM`), so this decides the tax on its
 * redemption. Only a bond or a gold holding can be one; a gold ETF or fund is
 * not a bond.
 */
export function setHoldingSgbOrigin(
  db: DB, actor: Actor, holdingId: string, origin: "issue" | "exchange" | null,
): void {
  transact(db, () => {
    const before = queryOne<HoldingRecord>(db, `SELECT * FROM holdings WHERE id = ?`, holdingId);
    if (!before) throw new Missing("That holding does not exist.");
    const instrument = getInstrument(db, before.instrument_id)!;
    if (origin !== null && !sgbKind(instrument)) {
      throw new Refusal("Only a bond or a gold holding can be a Sovereign Gold Bond. A gold ETF or fund is not one.");
    }
    const was = before.sgb_origin ?? null;
    if (was === origin) return;
    execute(db, `UPDATE holdings SET sgb_origin = ? WHERE id = ?`, origin, holdingId);
    appendEvent(db, actor, {
      entity: "holding", entityId: holdingId, action: "sgb-origin",
      before: { sgb_origin: was }, after: { sgb_origin: origin },
      summary: origin === "issue"
        ? `Recorded ${instrument.name} as a Sovereign Gold Bond bought at issue`
        : origin === "exchange"
          ? `Recorded ${instrument.name} as a Sovereign Gold Bond bought on the exchange`
          : `Recorded ${instrument.name} as not a Sovereign Gold Bond`,
    });
  });
}

/** BUDGET26-1 · Whether an instrument could be a Sovereign Gold Bond: a bond, or gold that is not a fund or ETF. */
export function sgbKind(i: { kind: string; asset_class?: string | null }): boolean {
  return i.kind === "bond" || i.kind === "commodity"
    || (i.asset_class === "gold" && i.kind !== "etf" && i.kind !== "mutual-fund");
}

/** The one refusal for an ISIN already in use, whoever holds it. */
const ISIN_TAKEN =
  "Another instrument already has that ISIN, and two cannot share one. If it is yours, buy more of it instead of a second instrument.";

/** Whether an instrument other than `exceptId` already has `isin`. */
function isinTaken(db: DB, isin: string, exceptId: string): boolean {
  return queryOne<{ x: number }>(
    db, `SELECT 1 AS x FROM instruments WHERE isin = ? AND id <> ? LIMIT 1`, isin, exceptId,
  ) !== null;
}

/** Any ISIN's shape: country, nine characters, a check digit. */
const ISIN_SHAPE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;

/**
 * PRICES-1 · What a share or ETF is known by on the exchanges: its ISIN and
 * its NSE symbol or BSE scrip code. Either is enough for the evening's
 * closing price to be fetched (portfolio/bhavcopy.ts); a blank clears it.
 *
 * Refused for any other kind: a fund's scheme code and ISIN come from the
 * scheme search, and changing them by hand would detach it from its NAV.
 */
export function setInstrumentIdentifier(
  db: DB, actor: Actor, instrumentId: string,
  input: { isin: string | null; symbol: string | null },
): void {
  transact(db, () => {
    const before = getInstrument(db, instrumentId);
    if (!before) throw new Missing("That instrument does not exist.");
    if (!exchangeTraded(before.kind)) {
      throw new Refusal("Only a share, an ETF or a REIT/InvIT unit is looked up on the exchanges by its ISIN or symbol.");
    }
    const isin = (input.isin ?? "").trim().toUpperCase() || null;
    let symbol = (input.symbol ?? "").trim().toUpperCase() || null;
    if (isin && !ISIN_SHAPE.test(isin)) {
      throw new Refusal(`"${isin}" is not an ISIN: two letters, nine letters or digits, then a digit (INE002A01018).`);
    }
    if (symbol) {
      const id = parseIdentifier(null, symbol);
      if (!id.symbol && !id.bseCode && !id.isin) {
        throw new Refusal(`"${symbol}" is not an exchange symbol (RELIANCE, NSE:RELIANCE) or a BSE scrip code (500325).`);
      }
      /*
       * Review 6 · An Alpha Vantage share's symbol is also what the refresh
       * asks Alpha Vantage for when the exchange files cannot price it, in
       * Alpha Vantage's own form (RELIANCE.BSE) — which the files read too,
       * as a BSE ticker. A ticker typed bare or as BSE:… is kept in that
       * form, so the fallback still asks for the right one; an NSE name or a
       * scrip code is one Alpha Vantage would not know, so it is refused
       * rather than saved over the symbol the fallback uses. A foreign share
       * (AAPL) is not on the exchange files and is left as typed.
       */
      if (before.provider === "alphavantage" && before.currency === "INR") {
        if (!id.symbol || id.symbolExchange === "NSE") {
          throw new Refusal(
            `${before.name} is also priced from Alpha Vantage, which knows it by its BSE ticker (RELIANCE or RELIANCE.BSE), not "${symbol}".`,
          );
        }
        symbol = `${id.symbol}.BSE`;
      }
    }
    if (isin && isin !== before.isin) {
      // R24.6 · The ISIN is how an instrument is found again; two cannot share one.
      // Review 3: the refusal names nothing — the other may be held only in
      // another member's private account, and its name is theirs.
      if (isinTaken(db, isin, instrumentId)) throw new Refusal(ISIN_TAKEN);
    }
    if (before.isin === isin && before.symbol === symbol) return;

    execute(db, `UPDATE instruments SET isin = ?, symbol = ? WHERE id = ?`, isin, symbol, instrumentId);
    appendEvent(db, actor, {
      entity: "instrument", entityId: instrumentId, action: "identify",
      before: { isin: before.isin, symbol: before.symbol }, after: { isin, symbol },
      summary: isin || symbol
        ? `Recorded ${before.name} as ${[isin, symbol].filter(Boolean).join(" / ")}`
        : `Cleared ${before.name}'s ISIN and symbol`,
    });
  });
}

export function getInstrument(db: DB, id: string): Instrument | null {
  return queryOne<Instrument>(db, `SELECT * FROM instruments WHERE id = ?`, id);
}

export function listInstruments(db: DB): Instrument[] {
  return queryAll<Instrument>(db, `SELECT * FROM instruments ORDER BY name`);
}

/**
 * R33 · The rate a foreign trade converts at: the one the person gave, else the
 * stored rate for the trade date, else a refusal.
 *
 * The forms offered "$ US dollar" and then never asked for a rate, and nothing
 * looked one up, so a $1,000 purchase went into the books — and out of the bank
 * — as ₹1,000, and selling half of it credited ₹500. The holding page then
 * valued the same units at today's rate and reported an ₹82,000 unrealised gain
 * that never happened. A trade with no rate cannot be booked honestly, so it is
 * not booked at all rather than being booked at 1.
 */
export function tradeFxRate(
  db: DB, instrumentId: string, date: IsoDate, given?: number | null,
): number | null {
  const instrument = getInstrument(db, instrumentId);
  if (!instrument || instrument.currency === "INR") return given ?? null;
  if (given !== undefined && given !== null) {
    if (!(Number.isFinite(given) && given > 0)) {
      throw new Refusal("The exchange rate has to be a number above zero — rupees for one unit of the currency.");
    }
    return given;
  }
  const stored = fxRate(db, instrument.currency, "INR", date);
  if (!stored) {
    throw new Refusal(
      `${instrument.name} is priced in ${instrument.currency}, and no ${instrument.currency}→INR rate is ` +
      `recorded on or before ${formatDate(date)}. Enter the rate you were charged, so the cost is in rupees.`,
    );
  }
  return stored.rate;
}

/**
 * W23-7 · The rate a foreign instrument's sale is turned into rupees at, and
 * where it came from.
 *
 * A capital gain in a foreign currency is converted at SBI's telegraphic
 * transfer buying rate on the last day of the month before the month the asset
 * is transferred: Income-tax Rules 1962 r.115(1) with Explanation (2)(f), and
 * Income-tax Rules 2026 r.206 (Table, Sl. 6) in the same words; "telegraphic
 * transfer buying rate" is SBI's (r.207(3)(b)). Read on 01-01-2027 at
 * incometaxindia.gov.in/w/rule-115-2, /w/rule-206-1 and /w/rule-207-1.
 *
 * A vest and a dividend already used that rate (equity-comp.ts `rupeeRate`),
 * while a sale took the stored reference rate of the sale date, so an RSU
 * lot's cost and its sale's proceeds came from two sources. A sale now looks
 * for SBI's rate first (entered by hand at /portfolio/rates/sbi, that day or
 * up to a week before it, as for a vest), then the reference rate on or before
 * the sale date as before, and says which it used. A typed rate still wins.
 * Lots keep the rate they were booked at.
 */
export interface SaleRate {
  rate: number;
  source: "given" | "sbi-tt" | "reference";
  /** The date the rate is for; the sale date for a typed one. */
  asOf: IsoDate;
}

/** Days before the specified date an SBI rate is still taken from (a bank holiday). */
const SALE_TT_LOOKBACK_DAYS = 7;

export function saleFxRate(
  db: DB, instrumentId: string, date: IsoDate, given?: number | null,
): SaleRate | null {
  const instrument = getInstrument(db, instrumentId);
  if (!instrument || instrument.currency === "INR") return null;
  if (given !== undefined && given !== null) {
    return { rate: tradeFxRate(db, instrumentId, date, given)!, source: "given", asOf: date };
  }
  // The last day of the month before the month of the sale.
  const specified = addDays(`${date.slice(0, 8)}01` as IsoDate, -1);
  const tt = queryOne<{ rate: number; as_of: IsoDate }>(
    db,
    `SELECT rate, as_of FROM tt_buying_rates WHERE currency = ? AND as_of <= ? AND as_of >= ?
      ORDER BY as_of DESC LIMIT 1`,
    instrument.currency, specified, addDays(specified, -SALE_TT_LOOKBACK_DAYS),
  );
  if (tt) return { rate: tt.rate, source: "sbi-tt", asOf: tt.as_of };
  const stored = fxRate(db, instrument.currency, "INR", date);
  if (!stored) {
    tradeFxRate(db, instrumentId, date, null); // refuses, naming the currency and date
    return null;
  }
  return { rate: stored.rate, source: "reference", asOf: stored.asOf };
}

/** W23-7 · The sentence the sale form and the saved message carry. */
export function describeSaleRate(r: SaleRate, currency: string): string {
  const rate = `₹${r.rate.toFixed(4)} per ${currency}`;
  switch (r.source) {
    case "given": return `${rate}, the rate you entered`;
    case "sbi-tt":
      return `${rate}, SBI's TT buying rate of ${formatDate(r.asOf)} ` +
        `(the last day of the month before the sale, as the Income-tax Rules convert a capital gain)`;
    case "reference":
      return `${rate}, the reference rate of ${formatDate(r.asOf)}, not SBI's TT buying rate: ` +
        `none is entered for the last day of the month before the sale`;
  }
}

/**
 * W23-6 · The rate typed on a foreign purchase or sale is kept as that day's
 * rate when none is stored within a few days of it.
 *
 * The typed rate was frozen into the lot and nowhere else. With no rate stored
 * for the currency (the first foreign share, before any fetch, or a currency
 * the daily job does not carry) the holding was then valued 1:1: 10 shares at
 * $100 bought at ₹83 cost ₹83,000 and read ₹1,000 in net worth until a rate
 * arrived. A rate the person was charged on the day is a fair rate for the
 * day, so it is stored, marked as from a trade. Never over a stored rate, and
 * not when it is more than half as far again from the nearest stored one (a
 * slipped digit).
 */
function keepTypedRate(db: DB, instrumentId: string, date: IsoDate, given: number | null | undefined): void {
  if (given === undefined || given === null || !(Number.isFinite(given) && given > 0)) return;
  const currency = getInstrument(db, instrumentId)?.currency;
  if (!currency || currency === "INR") return;
  const near = queryOne(
    db,
    `SELECT 1 FROM fx_rates WHERE base = ? AND quote = 'INR' AND as_of BETWEEN ? AND ?`,
    currency, addDays(date, -FX_STALE_DAYS), addDays(date, FX_STALE_DAYS),
  );
  if (near) return;
  const nearest = queryOne<{ rate: number }>(
    db,
    `SELECT rate FROM fx_rates WHERE base = ? AND quote = 'INR'
      ORDER BY ABS(julianday(as_of) - julianday(?)) LIMIT 1`,
    currency, date,
  );
  if (nearest && nearest.rate > 0 && Math.abs(given / nearest.rate - 1) > 0.5) return;
  recordFxRate(db, { base: currency, quote: "INR", rate: given, asOf: date, source: "trade" });
}

/**
 * FW4 · Buying an investment is money **leaving the budget**: a transfer from
 * a Budget account, consuming a savings/investment category, so envelope
 * arithmetic stays whole and reports do not count it as consumption.
 */
/**
 * W30-3 · What a purchase dated before a split or bonus already recorded on its
 * instrument is held as today.
 *
 * recordSplit rescales the lots that exist when the split is entered, and a
 * bonus is sized from the units held then. A purchase entered afterwards but
 * dated before it was stored as typed: 10 bought, a 2-for-1 split recorded,
 * then a forgotten 10 dated before the split read 20 + 10 = 30 units where 40
 * are held (₹15,000 in net worth at ₹500 where ₹20,000 is held). So the later
 * actions are walked in date order: a split multiplies the lot's units and
 * divides its price (the cost stays, as WEALTH-5 treats every lot held before
 * a split), and a bonus adds this lot's bonus units as a lot of its own at nil
 * cost dated the bonus, as `bonusLot` does for the units held then.
 */
interface LaterAction { date: IsoDate; kind: "split" | "bonus"; ratio: number }

function actionsAfter(db: DB, instrumentId: string, date: IsoDate): LaterAction[] {
  return queryAll<LaterAction>(
    db,
    `SELECT e.date AS date, e.kind AS kind, MAX(e.ratio) AS ratio
       FROM holding_events e JOIN holdings h ON h.id = e.holding_id
      WHERE h.instrument_id = ? AND e.kind IN ('split','bonus') AND e.date > ? AND e.ratio > 0
      GROUP BY e.kind, e.date ORDER BY e.date, e.kind DESC`,
    instrumentId, date,
  );
}

/** A lot as recordPurchase stored it, with what it was typed as when that differs. */
export interface PurchasedLot extends Lot {
  /** Units and price as typed, before any later split already recorded. */
  typedUnits: Milliunits;
  typedPrice: MicroRupees;
  /**
   * The price to seed the price history with on the trade date: the typed
   * price over every later split and bonus ratio, as the history before them
   * was divided when they were recorded.
   */
  historyPrice: MicroRupees;
  /** Bonus units added for this lot, one lot per bonus already recorded after its date. */
  bonusLots: { id: string; date: IsoDate; units: Milliunits }[];
  /** A sentence for the person when the lot is held as something other than typed. */
  heldNote: string | null;
}

export function recordPurchase(
  db: DB, actor: Actor,
  input: {
    accountId: string;
    instrumentId: string;
    tradeDate: IsoDate;
    price: MicroRupees;
    units?: Milliunits;
    amount?: Paise;
    fees?: Paise;
    capitaliseFees?: boolean;
    fxRate?: number | null;
    /** The Budget account the money left, and the category it consumed. */
    fromAccountId?: string | null;
    categoryId?: string | null;
    /**
     * Where this lot came from, when it came from a statement. Recorded so a
     * re-issued statement recognises it even after R25.4 has split it — see
     * migration 0006.
     */
    sourceRef?: string | null;
  },
): PurchasedLot {
  /*
   * A purchase of nothing, or of less than nothing, is refused here rather
   * than reaching makeLot: 0 units made an empty lot, and −5 units a lot that
   * subtracted from the holding with a negative cost that paid money INTO the
   * bank account.
   */
  if (input.units !== undefined && !(Number.isFinite(input.units) && input.units > 0)) {
    throw new Refusal("Say how many units were bought — a number above zero.");
  }
  if (input.amount !== undefined && !(Number.isFinite(input.amount) && input.amount > 0)) {
    throw new Refusal("Say what the purchase cost — an amount above zero.");
  }
  if (!(Number.isFinite(input.price) && input.price > 0)) {
    throw new Refusal("The purchase price has to be a number above zero.");
  }
  // Fees add to what a lot cost; negative ones knocked it down, and the bank
  // was debited less than the units cost.
  if (input.fees !== undefined && !(Number.isFinite(input.fees) && input.fees >= 0)) {
    throw new Refusal("The fees are what the purchase cost on top — zero or more.");
  }
  /*
   * WEALTH-39 · Units live in an investment account. A purchase filed into
   * the bank was accepted and then never seen again: the portfolio, net worth
   * and allocation read holdings only from tracking asset accounts, so the lot
   * and what it cost vanished from every total.
   */
  const into = getAccount(db, input.accountId);
  if (!into || into.kind !== "tracking" || !(ASSET_SUBTYPES as readonly string[]).includes(into.subtype)) {
    throw new Refusal(
      "Units are held in an investment, retirement, property or commodity account — " +
        "choose one of those as the account it is held in.",
    );
  }
  return transact(db, () => {
    const fx = tradeFxRate(db, input.instrumentId, input.tradeDate, input.fxRate);
    keepTypedRate(db, input.instrumentId, input.tradeDate, input.fxRate);
    const holding = findOrCreateHolding(db, actor, input.accountId, input.instrumentId);
    const lot = makeLot({
      id: newId(),
      tradeDate: input.tradeDate,
      price: input.price,
      units: input.units,
      amount: input.amount,
      fees: input.fees,
      capitaliseFees: input.capitaliseFees,
      fxRate: fx,
    });
    const typed = { units: lot.units, price: lot.price };

    // W30-3 · Splits and bonuses already recorded after the trade date.
    const bonusLots: PurchasedLot["bonusLots"] = [];
    const notes: string[] = [];
    let historyPrice: number = lot.price;
    for (const action of actionsAfter(db, input.instrumentId, lot.tradeDate)) {
      historyPrice = Math.max(1, Math.round(historyPrice / action.ratio));
      if (action.kind === "split") {
        const before = lot.units;
        lot.units = Math.round(lot.units * action.ratio);
        lot.price = Math.max(1, Math.round(lot.price / action.ratio));
        for (const b of bonusLots) b.units = Math.round(b.units * action.ratio);
        notes.push(
          `${formatUnits(before)} units bought before the ${action.ratio}-for-1 split of ` +
          `${formatDate(action.date)} are held as ${formatUnits(lot.units)}`,
        );
      } else if (action.ratio > 1) {
        const units = Math.round(lot.units * (action.ratio - 1));
        if (units > 0) {
          bonusLots.push({ id: newId(), date: action.date, units });
          notes.push(
            `the ${action.ratio}-for-1 bonus of ${formatDate(action.date)} adds ${formatUnits(units)} units at no cost`,
          );
        }
      }
    }
    assertLotUnits([lot, ...bonusLots], "purchase");

    let transactionId: string | null = null;
    if (input.fromAccountId) {
      // FW4 in practice: the budget sees money leaving a category, never a
      // portfolio value arriving.
      /*
       * ENGINE-91 · What the lot cost is in the household's currency, and the
       * account takes its amount in its own: 100 units at ₹100 paid from a
       * dollar account left it as $10,000 (₹8,50,000 at 85).
       */
      refuseFigureInOtherCurrency(db, input.fromAccountId, baseCurrency(db), "what the units cost");
      const paid = createTransaction(db, actor, {
        accountId: input.fromAccountId,
        amount: -lot.cost,
        date: input.tradeDate,
        categoryId: input.categoryId ?? null,
        memo: `Bought ${formatUnits(typed.units)} units`,
        cleared: true,
      });
      transactionId = paid.id;
    }

    execute(
      db,
      `INSERT INTO lots (id,holding_id,trade_date,units,price,fees,cost,fx_rate,transaction_id,source_ref,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      lot.id, holding.id, lot.tradeDate, lot.units, lot.price, lot.fees, lot.cost,
      lot.fxRate, transactionId, input.sourceRef ?? null, nowIST(),
    );
    for (const b of bonusLots) {
      execute(
        db,
        `INSERT INTO lots (id,holding_id,trade_date,units,price,fees,cost,fx_rate,created_at)
         VALUES (?,?,?,?,0,0,0,?,?)`,
        b.id, holding.id, b.date, b.units, lot.fxRate, nowIST(),
      );
    }

    const heldNote = notes.length > 0
      ? `${notes.join("; ").replace(/^./, (c) => c.toUpperCase())}.`
      : null;
    const purchased: PurchasedLot = {
      ...lot, typedUnits: typed.units, typedPrice: typed.price, historyPrice, bonusLots, heldNote,
    };
    const instrument = getInstrument(db, input.instrumentId);
    appendEvent(db, actor, {
      entity: "holding", entityId: holding.id, action: "purchase", after: purchased,
      summary:
        `Bought ${formatUnits(typed.units)} units of ${instrument?.name ?? "an instrument"} ` +
        `for ${formatPaise(lot.cost)} on ${formatDate(lot.tradeDate)}` +
        (heldNote ? `. ${heldNote.replace(/\.$/, "")}` : ""),
    });

    return purchased;
  });
}

export function findOrCreateHolding(
  db: DB, actor: Actor, accountId: string, instrumentId: string,
): HoldingRecord {
  const existing = queryOne<HoldingRecord>(
    db,
    `SELECT * FROM holdings WHERE account_id = ? AND instrument_id = ? AND closed_at IS NULL`,
    accountId, instrumentId,
  );
  if (existing) return existing;

  const id = newId();
  execute(
    db, `INSERT INTO holdings (id,account_id,instrument_id,created_at) VALUES (?,?,?,?)`,
    id, accountId, instrumentId, nowIST(),
  );
  void actor;
  return queryOne<HoldingRecord>(db, `SELECT * FROM holdings WHERE id = ?`, id)!;
}

export function listHoldings(db: DB, accountId?: string): HoldingRecord[] {
  return accountId
    ? queryAll<HoldingRecord>(
        db, `SELECT * FROM holdings WHERE account_id = ? AND closed_at IS NULL`, accountId,
      )
    : queryAll<HoldingRecord>(db, `SELECT * FROM holdings WHERE closed_at IS NULL`);
}

export function lotsFor(db: DB, holdingId: string): Lot[] {
  return queryAll<{
    id: string; trade_date: string; units: number; price: number;
    fees: number; cost: number; fx_rate: number | null;
  }>(
    db,
    `SELECT * FROM lots WHERE holding_id = ? AND closed_at IS NULL ORDER BY trade_date, created_at`,
    holdingId,
  ).map((r) => ({
    id: r.id, tradeDate: r.trade_date, units: r.units, price: r.price,
    fees: r.fees, cost: r.cost, fxRate: r.fx_rate,
  }));
}

export function holdingOf(db: DB, holdingId: string): Holding {
  return { lots: lotsFor(db, holdingId) };
}

// ---------------------------------------------------------------------------
// R26 · Prices
// ---------------------------------------------------------------------------

export interface Quote {
  price: MicroRupees;
  asOf: IsoDate;
  source: string;
  /** R26.4 · Marked, and the value still shown — never blanked, never zeroed. */
  stale: boolean;
  ageDays: number;
}

export function recordPrice(
  db: DB,
  input: { instrumentId: string; price: MicroRupees; asOf: IsoDate; source: string },
): void {
  // WEALTH-39 · A price of −50 was saved, and the holding counted −₹500 in
  // net worth; one of 1e30 counted 1e31 rupees.
  if (!Number.isSafeInteger(input.price) || input.price <= 0 || input.price > MAX_UNIT_PRICE_RUPEES * 1_000_000) {
    throw new Refusal(
      `A price has to be above zero and no more than ₹${MAX_UNIT_PRICE_RUPEES.toLocaleString("en-IN")} a unit.`,
    );
  }
  // R26.5: a later fetch never overwrites a good price for the same date with
  // a worse one — the primary key makes a re-fetch idempotent.
  execute(
    db,
    `INSERT INTO prices (instrument_id, as_of, price, source, fetched_at) VALUES (?,?,?,?,?)
       ON CONFLICT(instrument_id, as_of) DO UPDATE SET price = excluded.price,
         source = excluded.source, fetched_at = excluded.fetched_at`,
    input.instrumentId, input.asOf, input.price, input.source, nowIST(),
  );
}

/**
 * R26.8 · The last *published* price, labelled with its actual date. Never
 * interpolated, never forward-filled silently.
 */
export function latestPrice(
  db: DB, instrumentId: string, asOf = todayIST(), staleAfterDays = 4,
): Quote | null {
  const row = queryOne<{ price: number; as_of: string; source: string }>(
    db,
    `SELECT price, as_of, source FROM prices WHERE instrument_id = ? AND as_of <= ?
      ORDER BY as_of DESC LIMIT 1`,
    instrumentId, asOf,
  );
  if (!row) return null;

  const ageDays = daysBetween(row.as_of, asOf);
  return {
    price: row.price, asOf: row.as_of, source: row.source,
    stale: ageDays > staleAfterDays, ageDays,
  };
}

export function priceHistory(
  db: DB, instrumentId: string, limit = 400,
): { asOf: IsoDate; price: MicroRupees; source: string }[] {
  return queryAll<{ as_of: string; price: number; source: string }>(
    db,
    `SELECT as_of, price, source FROM prices WHERE instrument_id = ?
      ORDER BY as_of DESC LIMIT ?`,
    instrumentId, limit,
  ).map((r) => ({ asOf: r.as_of, price: r.price, source: r.source }));
}

// ---------------------------------------------------------------------------
// R32 · FX rates
// ---------------------------------------------------------------------------

export function recordFxRate(
  db: DB,
  input: { base: string; quote: string; rate: number; asOf: IsoDate; source: string },
): void {
  execute(
    db,
    `INSERT INTO fx_rates (base, quote, as_of, rate, source, fetched_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(base, quote, as_of) DO UPDATE SET rate = excluded.rate,
         source = excluded.source, fetched_at = excluded.fetched_at`,
    input.base, input.quote, input.asOf, input.rate, input.source, nowIST(),
  );
}

/**
 * SEC (td 03-12) · How far a fetched rate may sit from the last one stored for
 * its pair: 20%. A feed can answer with a positive rate that is simply wrong
 * (100x, or a pair swapped round); stored, it re-values every foreign balance
 * on Net worth and the next Revalue books the difference as a gain or loss.
 */
export const FX_PLAUSIBLE_BAND = 0.2;

/**
 * Why a fetched rate is not stored, or null when it may be. The first rate for
 * a pair is always taken. It is checked against the latest rate stored on or
 * before its date, while that rate is fresh (R32.4's window): after a genuine
 * move of more than a fifth, the rate shows as stale for a few days and the
 * new level is then taken as the new start, so nothing stays stuck.
 */
export function implausibleFxRate(
  db: DB, input: { base: string; quote: string; rate: number; asOf: IsoDate },
): string | null {
  const last = queryOne<{ rate: number; as_of: string }>(
    db,
    // W23-6 · A rate typed on a trade is not the yardstick a feed is held to.
    `SELECT rate, as_of FROM fx_rates WHERE base = ? AND quote = ? AND as_of <= ? AND source <> 'trade'
      ORDER BY as_of DESC LIMIT 1`,
    input.base, input.quote, input.asOf,
  );
  if (!last || !(last.rate > 0)) return null;
  if (daysBetween(last.as_of, input.asOf) > FX_STALE_DAYS) return null;
  const change = input.rate / last.rate - 1;
  if (Math.abs(change) <= FX_PLAUSIBLE_BAND) return null;
  return `${input.base}→${input.quote} ${input.rate} for ${input.asOf} is ${Math.round(Math.abs(change) * 100)}% ` +
    `${change > 0 ? "above" : "below"} the ${last.rate} stored for ${last.as_of}, more than the 20% ` +
    `a rate is trusted to move; it was not stored and ${last.rate} is kept.`;
}

/**
 * A fetched rate, stored unless it is implausible (`implausibleFxRate`).
 * Returns the reason when it was refused, so the job can log it.
 */
export function recordFetchedFxRate(
  db: DB, input: { base: string; quote: string; rate: number; asOf: IsoDate; source: string },
): string | null {
  const problem = implausibleFxRate(db, input);
  if (problem) return problem;
  recordFxRate(db, input);
  return null;
}

export interface FxQuote {
  rate: number;
  asOf: IsoDate;
  source: string;
  stale: boolean;
}

/** R32.3 · The last published rate, labelled with its actual date. */
export function fxRate(
  db: DB, base: string, quote: string, asOf = todayIST(),
): FxQuote | null {
  if (base === quote) {
    return { rate: 1, asOf, source: "identity", stale: false };
  }
  const row = queryOne<{ rate: number; as_of: string; source: string }>(
    db,
    `SELECT rate, as_of, source FROM fx_rates WHERE base = ? AND quote = ? AND as_of <= ?
      ORDER BY as_of DESC LIMIT 1`,
    base, quote, asOf,
  );
  if (!row) return null;

  return {
    rate: row.rate, asOf: row.as_of, source: row.source,
    stale: daysBetween(row.as_of, asOf) > FX_STALE_DAYS,
  };
}

// ---------------------------------------------------------------------------
// R27 · The full picture for one holding
// ---------------------------------------------------------------------------

export interface HoldingView {
  holding: HoldingRecord;
  instrument: Instrument;
  lots: Lot[];
  units: Milliunits;
  costBasis: Paise;
  /** Base currency per unit — what the units cost you. */
  averageCost: MicroRupees;
  /** The instrument's own currency per unit — what a broker shows. */
  averageUnitPrice: MicroRupees;
  quote: Quote | null;
  fx: FxQuote | null;
  marketValue: Paise;
  unrealisedGain: Paise;
  absoluteReturn: number;
  /**
   * R27.1 · The default headline for anything with more than one lot. UI-6 ·
   * Null until the money has been in a year (XIRR_MIN_DAYS): the headline is
   * then the absolute return since `heldSince`.
   */
  xirr: number | null;
  /** UI-6 · The first purchase still held, which the absolute return runs from. */
  heldSince: IsoDate | null;
  /** The dated flows the XIRR is solved from — the portfolio's XIRR pools them. */
  cashFlows: CashFlow[];
  realisedGain: Paise;
  /** R28 / R27.5 · Tracked separately, never folded into price gains. */
  dividends: Paise;
  /** R34 · Only for a foreign holding. */
  decomposition: GainDecomposition | null;
}

export function viewHolding(
  db: DB, holdingId: string, asOf = todayIST(), baseCurrency = "INR",
  /**
   * DEBUG-ASSETS-6 · Only the open lots bought by `asOf`. A change between
   * two dates must not price a lot bought in between as though it was held
   * at the start.
   */
  opts: { boughtBy?: boolean } = {},
): HoldingView | null {
  const record = queryOne<HoldingRecord>(db, `SELECT * FROM holdings WHERE id = ?`, holdingId);
  if (!record) return null;

  const instrument = getInstrument(db, record.instrument_id)!;
  const open = holdingOf(db, holdingId);
  const holding = opts.boughtBy
    ? { lots: open.lots.filter((lot) => lot.tradeDate <= asOf) }
    : open;
  const quote = latestPrice(db, instrument.id, asOf);
  const fx =
    instrument.currency === baseCurrency
      ? { rate: 1, asOf, source: "identity", stale: false }
      : fxRate(db, instrument.currency, baseCurrency, asOf);

  const rate = fx?.rate ?? 1;
  /*
   * DEBUG-ASSETS-1 · With no price, the units are worth what they cost — and
   * averageCost is already in base currency, so it is not converted again.
   * Converting it valued $1,000 bought at 83 as ₹68,89,000.
   */
  const unitPrice = quote?.price ?? averageCost(holding);
  const valueRate = quote ? rate : 1;

  const events = queryAll<{ kind: string; date: IsoDate; realised_gain: number | null; amount: number | null }>(
    db, `SELECT kind, date, realised_gain, amount FROM holding_events WHERE holding_id = ?`, holdingId,
  );

  const realisedGain = events
    .filter((e) => e.kind === "sale")
    .reduce((sum, e) => sum + (e.realised_gain ?? 0), 0);
  const dividends = events
    .filter((e) => e.kind === "dividend")
    .reduce((sum, e) => sum + (e.amount ?? 0), 0);

  // WEALTH-25 · Dividends are money back (or, reinvested, not money in).
  const cashFlows = holding.lots.length > 0
    ? holdingCashFlows(
        holding, unitPrice, asOf, valueRate,
        events
          .filter((e) => e.kind === "dividend" || e.kind === "dividend-reinvested")
          .map((e) => ({ date: e.date, amount: e.amount ?? 0, reinvested: e.kind === "dividend-reinvested" })),
      )
    : [];

  // R34: only meaningful when the instrument is priced in another currency.
  const firstLot = holding.lots[0];
  /*
   * DEBUG-ASSETS-5 · The rate the units were bought at, weighted by what each
   * lot cost in its own currency — not the first lot's for all of them, which
   * priced ten shares bought at ₹90 to the dollar as though bought at ₹70.
   */
  const paidForeign = holding.lots.reduce((sum, lot) => sum + lot.units * lot.price, 0);
  const fxAtPurchase = paidForeign > 0
    ? holding.lots.reduce((sum, lot) => sum + lot.units * lot.price * (lot.fxRate ?? rate), 0) / paidForeign
    : firstLot?.fxRate ?? rate;
  /*
   * UI-71 · Only with a rate on record. With none the units are counted one
   * for one (the owner, 06-12), and splitting that figure said "100% of your
   * gain came from the rupee weakening" of a loss the missing rate invented.
   */
  const decomposition =
    instrument.currency !== baseCurrency && firstLot && quote && fx
      ? decomposeGain({
          quantity: totalUnits(holding),
          // The price paid in the instrument's own currency — averageCost is
          // in base, and feeding that in would count the FX move twice.
          priceAtPurchase: averageUnitPrice(holding),
          priceNow: quote.price,
          fxAtPurchase,
          fxNow: rate,
        })
      : null;

  return {
    holding: record,
    instrument,
    lots: holding.lots,
    units: totalUnits(holding),
    costBasis: costBasis(holding),
    averageCost: averageCost(holding),
    averageUnitPrice: averageUnitPrice(holding),
    quote,
    fx,
    marketValue: marketValue(holding, unitPrice, valueRate),
    unrealisedGain: unrealisedGain(holding, unitPrice, valueRate),
    absoluteReturn: absoluteReturn(holding, unitPrice, valueRate),
    xirr: cashFlows.length > 0 && oldEnoughForXirr(heldSince(cashFlows), asOf) ? xirr(cashFlows) : null,
    heldSince: heldSince(cashFlows),
    cashFlows,
    realisedGain,
    dividends,
    decomposition,
  };
}

/**
 * WEALTH-15 · What a holding was worth at the end of a past day.
 *
 * viewHolding prices today's open lots at the date's price, so a snapshot
 * dated 30 June counted units bought in September and left out units sold in
 * July. This rebuilds the position as it stood:
 *
 *   - lots bought on or before `asOf` that are still open;
 *   - plus the parcels of every later sale that were bought by then — a sale
 *     records exactly which parcels it consumed (B88), and a lot it emptied is
 *     closed rather than deleted, so those units were held on `asOf`.
 *
 * Units are counted in today's terms, which is the frame the price history is
 * in: a split or bonus divides every earlier price by its ratio (R28.2), and a
 * split multiplies the lots in place. So a later split needs nothing, a later
 * sale's parcels are scaled by the splits after it, and a later bonus — which
 * adds a lot instead of multiplying the old ones — scales the whole position.
 * A later merger is not unwound: its units and price move to the new scheme.
 *
 * With no price published by `asOf`, the units are worth what they cost, as
 * viewHolding does.
 */
export function holdingValueOn(
  db: DB, holdingId: string, asOf: IsoDate, baseCurrency = "INR",
): { value: Paise; quote: Quote | null; fx: FxQuote | null } | null {
  const record = queryOne<HoldingRecord>(db, `SELECT * FROM holdings WHERE id = ?`, holdingId);
  if (!record) return null;
  const instrument = getInstrument(db, record.instrument_id)!;

  /*
   * DEBUG-ASSETS-2 · A split or bonus is the instrument's, and divided its
   * price history for every holding — but recordSplit writes an event only on
   * the holdings that still had lots. One already sold out got none, so its
   * sale parcels were left in pre-split units against post-split prices. So
   * the corporate actions are read across the instrument (once per date, as
   * recordSplit allows), as well as this holding's own.
   */
  const later = queryAll<{ date: string; kind: string; ratio: number | null; units: number | null; detail_json: string | null }>(
    db,
    `SELECT date, kind, ratio, units, detail_json FROM holding_events
      WHERE holding_id = ? AND date > ? AND kind = 'sale'
     UNION ALL
     SELECT date, kind, MAX(ratio), NULL, NULL FROM holding_events
      WHERE date > ? AND kind IN ('split','bonus')
        AND (holding_id = ? OR holding_id IN (SELECT id FROM holdings WHERE instrument_id = ?))
      GROUP BY kind, date`,
    holdingId, asOf, asOf, holdingId, record.instrument_id,
  );
  const ratioAfter = (kind: string, date: string) => later
    .filter((e) => e.kind === kind && e.date > date && (e.ratio ?? 0) > 0)
    .reduce((product, e) => product * e.ratio!, 1);

  const held = queryOne<{ units: number; cost: number }>(
    db,
    `SELECT COALESCE(SUM(units),0) AS units, COALESCE(SUM(cost),0) AS cost FROM lots
      WHERE holding_id = ? AND trade_date <= ? AND closed_at IS NULL`,
    holdingId, asOf,
  )!;
  let units = held.units;
  let cost = held.cost;
  for (const sale of later.filter((e) => e.kind === "sale")) {
    const parcels = (() => {
      try { return (JSON.parse(sale.detail_json ?? "{}").parcels ?? null) as { tradeDate: string; units: number; cost: number }[] | null; }
      catch { return null; }
    })();
    const scale = ratioAfter("split", sale.date);
    if (parcels) {
      for (const p of parcels.filter((p) => p.tradeDate <= asOf)) {
        units += Math.round(p.units * scale);
        cost += p.cost;
      }
    } else if (sale.units) {
      // A sale from before parcels were recorded. FIFO sells the oldest units
      // first, so they were held on `asOf`.
      units += Math.round(sale.units * scale);
    }
  }
  units = Math.round(units * ratioAfter("bonus", asOf));
  if (units <= 0) return { value: 0, quote: null, fx: null };

  const quote = latestPrice(db, instrument.id, asOf);
  const fx = instrument.currency === baseCurrency
    ? { rate: 1, asOf, source: "identity", stale: false }
    : fxRate(db, instrument.currency, baseCurrency, asOf);
  const value = quote
    ? Math.round(valueOf(units, quote.price) * (fx?.rate ?? 1))
    : cost;
  return { value, quote, fx };
}

// ---------------------------------------------------------------------------
// R25, R28 · Sales and corporate actions
// ---------------------------------------------------------------------------

/** S13c · The FIFO preview, before anything is confirmed. */
export function previewHoldingSale(
  db: DB, holdingId: string, quantity: Milliunits, unitPrice: MicroRupees,
  opts: { charges?: Paise; saleDate?: IsoDate; fxRate?: number | null } = {},
): SalePreview & { rateUsed: SaleRate | null } {
  const holding = holdingOf(db, holdingId);
  const rateUsed = saleFxRate(db, instrumentOfHolding(db, holdingId), opts.saleDate ?? todayIST(), opts.fxRate);
  const fx = rateUsed?.rate ?? opts.fxRate ?? null;
  assertSaleInput(holding, quantity, unitPrice, { ...opts, fxRate: fx });
  // UI-70 · The lots' prices are in the instrument's currency, and said so.
  const currency = getInstrument(db, instrumentOfHolding(db, holdingId))?.currency ?? "INR";
  const priceSign = currency === "INR" ? "₹" : currency === "USD" ? "$" : `${currency} `;
  return { ...previewSale(holding, quantity, unitPrice, { ...opts, fxRate: fx, priceSign }), rateUsed };
}

function instrumentOfHolding(db: DB, holdingId: string): string {
  const row = queryOne<{ instrument_id: string }>(
    db, `SELECT instrument_id FROM holdings WHERE id = ?`, holdingId,
  );
  if (!row) throw new Missing("That holding does not exist.");
  return row.instrument_id;
}

/**
 * What a sale has to be before FIFO is asked to perform it — each a sentence
 * the seller can act on, rather than what used to happen: selling 11 units of
 * 10 reached `previewSale`'s RangeError and came back as a 500; −5 units "sold"
 * and added units; a negative price booked a negative sale; a sale dated before
 * the units were bought recorded a negative holding period; and charges above
 * the sale value sent negative "proceeds" into the bank account.
 */
function assertSaleInput(
  holding: Holding, quantity: Milliunits, unitPrice: MicroRupees,
  opts: { charges?: Paise; saleDate?: IsoDate; fxRate?: number | null },
): void {
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new Refusal("Say how many units were sold — a number above zero.");
  }
  if (!Number.isFinite(unitPrice) || unitPrice < 0) {
    throw new Refusal("The sale price has to be a number, and it cannot be below zero.");
  }
  const held = totalUnits(holding);
  if (quantity > held) {
    throw new Refusal(
      `Only ${formatUnits(held)} units are held, so ${formatUnits(quantity)} cannot be sold.`,
    );
  }
  if (opts.charges !== undefined && opts.charges > Math.round(valueOf(quantity, unitPrice) * (opts.fxRate ?? 1))) {
    throw new Refusal("The charges are more than the sale was worth. Check both figures.");
  }
  if (opts.saleDate) {
    // FIFO takes the oldest first, so the last lot it reaches is the newest
    // one this sale needs. Units bought after the sale date were not there
    // to sell.
    let left = quantity;
    for (const lot of holding.lots) {
      if (left <= 0) break;
      if (lot.tradeDate > opts.saleDate) {
        throw new Refusal(
          `Some of these units were bought on ${formatDate(lot.tradeDate)}, after the ` +
          `sale date of ${formatDate(opts.saleDate)}. A sale cannot come before the purchase.`,
        );
      }
      left -= lot.units;
    }
  }
}

/**
 * W23-3 · A trade typed behind a sale already recorded.
 *
 * FIFO runs over the lots open when a sale is typed, so trades entered out of
 * date order are matched in entry order: 10 bought on 10-03-2025 and sold on
 * 01-10-2025 (a short-term gain of ₹1,000), then a forgotten purchase of 10
 * dated 10-05-2020. By date the sale took the 2020 units (long-term, ₹3,000);
 * on the books it stays short-term against the 2025 lot. A sale cannot be
 * undone or re-matched (it would rewrite a year already filed), so the forms
 * say so and ask before saving. Imports, which go in statement order, do not
 * ask.
 */
export class TradeOrderUnconfirmed extends Refusal {
  readonly sale: { date: IsoDate; units: number | null };
  constructor(message: string, sale: { date: IsoDate; units: number | null }) {
    super(message);
    this.name = "TradeOrderUnconfirmed";
    this.sale = sale;
  }
}

/**
 * Throws unless `confirmed` when a purchase is dated on or before, or a sale
 * before, a sale already recorded on the same holding.
 */
export function assertTradeOrder(
  db: DB,
  trade: { kind: "purchase"; accountId: string; instrumentId: string; date: IsoDate }
       | { kind: "sale"; holdingId: string; date: IsoDate },
  confirmed: boolean,
): void {
  if (confirmed) return;
  const sale = trade.kind === "purchase"
    ? queryOne<{ date: IsoDate; units: number | null }>(
        db,
        `SELECT e.date, e.units FROM holding_events e JOIN holdings h ON h.id = e.holding_id
          WHERE h.account_id = ? AND h.instrument_id = ? AND h.closed_at IS NULL
            AND e.kind = 'sale' AND e.date >= ?
          ORDER BY e.date, e.created_at LIMIT 1`,
        trade.accountId, trade.instrumentId, trade.date,
      )
    : queryOne<{ date: IsoDate; units: number | null }>(
        db,
        `SELECT date, units FROM holding_events WHERE holding_id = ? AND kind = 'sale' AND date > ?
          ORDER BY date, created_at LIMIT 1`,
        trade.holdingId, trade.date,
      );
  if (!sale) return;
  const sold = sale.units ? `A sale of ${formatUnits(sale.units)} units` : "A sale";
  throw new TradeOrderUnconfirmed(
    `${sold} on ${formatDate(sale.date)} is already recorded for this holding, and this ` +
    `${trade.kind} is dated ${formatDate(trade.date)}, ${trade.kind === "purchase" && sale.date === trade.date ? "the same day" : "before it"}. ` +
    `Recording it will not change which units that sale took, how long they were held, or its gain: ` +
    `units are matched oldest first among those recorded when a sale is entered. ` +
    `Confirm to record it anyway.`,
    sale,
  );
}

/**
 * FW5 · Sale proceeds landing in a Budget account are income to Ready to
 * Assign — **the full proceeds, not the gain**. Cash is cash.
 */
export function recordSale(
  db: DB, actor: Actor,
  input: {
    holdingId: string;
    units: Milliunits;
    price: MicroRupees;
    date: IsoDate;
    charges?: Paise;
    /** Where the money landed. Leaving it null keeps the cash outside the budget. */
    toAccountId?: string | null;
    /** The statement row this came from, if any. See migration 0006. */
    sourceRef?: string | null;
    /** R33 · For a foreign instrument; the stored sale-date rate otherwise. */
    fxRate?: number | null;
    /**
     * BUDGET26-2 · The company bought these shares back. Taxed by the date's
     * regime (capital-gains-tax.ts, `buybackTreatment`); a share only.
     */
    buyback?: boolean;
  },
): SalePreview & { rateUsed: SaleRate | null } {
  return transact(db, () => {
    if (input.buyback && getInstrument(db, instrumentOfHolding(db, input.holdingId))?.kind !== "equity") {
      throw new Refusal("Only shares are bought back by their company. Record this as an ordinary sale.");
    }
    const holding = holdingOf(db, input.holdingId);
    // W23-7 · SBI's TT buying rate first, for a foreign instrument.
    const rateUsed = saleFxRate(db, instrumentOfHolding(db, input.holdingId), input.date, input.fxRate);
    const fx = rateUsed?.rate ?? input.fxRate ?? null;
    assertSaleInput(holding, input.units, input.price, {
      charges: input.charges, saleDate: input.date, fxRate: fx,
    });
    keepTypedRate(db, instrumentOfHolding(db, input.holdingId), input.date, input.fxRate);
    const preview = previewSale(holding, input.units, input.price, {
      charges: input.charges,
      saleDate: input.date,
      fxRate: fx,
    });

    // R25.4: consumed lots are closed and partials rewritten at their original
    // price and date, so the surviving units keep their holding period.
    for (const consumed of preview.consumed) {
      const survivor = preview.remainingLots.find((l) => l.id === consumed.lotId);
      if (survivor) {
        execute(
          db, `UPDATE lots SET units = ?, cost = ? WHERE id = ?`,
          survivor.units, survivor.cost, consumed.lotId,
        );
      } else {
        execute(db, `UPDATE lots SET closed_at = ? WHERE id = ?`, nowIST(), consumed.lotId);
      }
    }

    let transactionId: string | null = null;
    if (input.toAccountId) {
      // Uncategorised on purpose: that is what makes it reach Ready to Assign
      // as income needing assignment (FW5, derivation §3).
      // ENGINE-91 · The proceeds are in the household's currency, not the account's.
      refuseFigureInOtherCurrency(db, input.toAccountId, baseCurrency(db), "what the sale brought in");
      const received = createTransaction(db, actor, {
        accountId: input.toAccountId,
        amount: preview.proceeds,
        date: input.date,
        memo: `Sold ${formatUnits(input.units)} units`,
        cleared: true,
      });
      transactionId = received.id;
    }

    // Each parcel's share of the proceeds, by units, summing to the sale's
    // proceeds exactly. Rounding each share on its own did not: three 1-unit
    // parcels sold at ₹10 less ₹0.01 of charges (₹29.99 proceeds) each
    // rounded ₹9.9967 up to ₹10.00, so the gains statement reported ₹30.00
    // received and a gain one paisa larger than the sale's. Whatever the
    // truncation leaves goes on the last parcel.
    const parcelProceeds = allocateByWeight(
      preview.proceeds, preview.consumed.map((c) => c.units),
    );

    execute(
      db,
      `INSERT INTO holding_events
         (id,holding_id,date,kind,units,price,amount,realised_gain,detail_json,
          transaction_id,source_ref,created_at,created_by)
       VALUES (?,?,?,'sale',?,?,?,?,?,?,?,?,?)`,
      newId(), input.holdingId, input.date, input.units, input.price,
      preview.proceeds, preview.realisedGain,
      /*
       * B88 · Which parcels this sale consumed, and how long each was held.
       *
       * R25.5 already says the holding period is "exposed so long-term versus
       * short-term is visible to the user", and the FIFO engine computes it per
       * parcel — it was then thrown away at the point of writing, leaving a
       * single aggregate gain. A sale of units bought across four years is one
       * number with four different answers inside it, and by the time anyone
       * asks, the lots have been closed and rewritten and it cannot be
       * recovered.
       *
       * Stored as the sale's own record of what it consumed, so a gains
       * statement is a reading of history rather than a reconstruction of it.
       */
      JSON.stringify({
        parcels: preview.consumed.map((c, i) => ({
          tradeDate: c.tradeDate,
          units: c.units,
          cost: c.cost,
          proceeds: parcelProceeds[i]!,
          holdingPeriodDays: c.holdingPeriodDays,
        })),
        ...(input.buyback ? { buyback: true } : {}),
        // W23-7 · Which rate turned a foreign sale into rupees.
        ...(rateUsed ? { fx: rateUsed } : {}),
      }),
      transactionId,
      input.sourceRef ?? null, nowIST(), actor.memberId,
    );

    appendEvent(db, actor, {
      entity: "holding", entityId: input.holdingId, action: "sale",
      after: { units: input.units, proceeds: preview.proceeds, realisedGain: preview.realisedGain },
      // R27.4: realised and unrealised are never summed into one figure.
      summary:
        `Sold ${formatUnits(input.units)} units for ${formatPaise(preview.proceeds)} — ` +
        `realised ${preview.realisedGain >= 0 ? "gain" : "loss"} ` +
        `${formatPaise(Math.abs(preview.realisedGain))}`,
    });

    return { ...preview, rateUsed };
  });
}

/**
 * FW6 · A dividend credited to a Budget account is income. A reinvested one is
 * not — it becomes a new lot and never touches the budget.
 */
export function recordDividend(
  db: DB, actor: Actor,
  input: {
    holdingId: string;
    date: IsoDate;
    amount: Paise;
    /** Set for a cash payout; leave null for reinvestment. */
    toAccountId?: string | null;
    /** Set for reinvestment — the NAV the new units were allotted at. */
    reinvestAtPrice?: MicroRupees | null;
    /** The statement row this came from, if any. See migration 0006. */
    sourceRef?: string | null;
    /**
     * RSU-1 · A foreign dividend's own figures: the gross in its currency, the
     * tax withheld abroad and the rate it was turned into rupees at. Kept on
     * the event so the tax page and Schedule FA read them back.
     */
    detail?: Record<string, unknown> | null;
  },
): void {
  transact(db, () => {
    const reinvested = input.reinvestAtPrice != null;
    let transactionId: string | null = null;

    if (!reinvested && input.toAccountId) {
      // ENGINE-91 · The dividend is in the household's currency, not the account's.
      refuseFigureInOtherCurrency(db, input.toAccountId, baseCurrency(db), "the dividend");
      const received = createTransaction(db, actor, {
        accountId: input.toAccountId,
        amount: input.amount,
        date: input.date,
        memo: "Dividend",
        cleared: true,
      });
      transactionId = received.id;
    }

    if (reinvested) {
      const lot = makeLot({
        id: newId(), tradeDate: input.date,
        price: input.reinvestAtPrice!, amount: input.amount,
      });
      execute(
        db,
        `INSERT INTO lots (id,holding_id,trade_date,units,price,fees,cost,created_at)
         VALUES (?,?,?,?,?,0,?,?)`,
        lot.id, input.holdingId, lot.tradeDate, lot.units, lot.price, lot.cost, nowIST(),
      );
    }

    execute(
      db,
      `INSERT INTO holding_events (id,holding_id,date,kind,amount,detail_json,transaction_id,source_ref,created_at,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      newId(), input.holdingId, input.date,
      reinvested ? "dividend-reinvested" : "dividend",
      input.amount, input.detail ? JSON.stringify(input.detail) : null,
      transactionId, input.sourceRef ?? null, nowIST(), actor.memberId,
    );

    appendEvent(db, actor, {
      entity: "holding", entityId: input.holdingId, action: "dividend",
      after: { amount: input.amount, reinvested },
      summary: reinvested
        ? `Reinvested a ${formatPaise(input.amount)} dividend into new units`
        : `Received a ${formatPaise(input.amount)} dividend as cash`,
    });
  });
}

/**
 * WEBUX-12 · The widest ratio a real corporate action has.
 *
 * The routes checked only that a ratio was a finite number above zero, and
 * 1e308 is both: units × ratio overflowed to Infinity, which SQLite stores as
 * NULL, and the holding read "Market value ₹NaN.NaN" with no undo to repair it
 * (a split is not reversible — WEALTH-2). Nothing listed splits or merges
 * beyond a thousand to one in either direction; a ratio outside that is a typo.
 */
const MAX_CORPORATE_RATIO = 1_000;

function assertCorporateRatio(ratio: number, what: string): void {
  if (!Number.isFinite(ratio) || ratio < 1 / MAX_CORPORATE_RATIO || ratio > MAX_CORPORATE_RATIO) {
    throw new Refusal(
      `A ${what} ratio has to be between 0.001 and ${MAX_CORPORATE_RATIO.toLocaleString("en-IN")} ` +
        `new units for each one held.`,
    );
  }
}

/** Every lot a corporate action writes must still be a whole, positive count. */
function assertLotUnits(lots: { units: number }[], what: string): void {
  if (lots.some((l) => !Number.isSafeInteger(l.units) || l.units <= 0)) {
    throw new Refusal(`That ${what} would leave a lot with no units, or too many to count. Check the ratio.`);
  }
}

/**
 * R28 · A split or bonus.
 *
 * A split re-divides every lot: units multiply, total cost is unchanged, and
 * each lot keeps its date. A bonus does not touch the lots held — it adds one
 * new lot at nil cost dated on the allotment (`bonusLot` says why, with the
 * numbers). Both adjust the price history, because the market price falls
 * ex-split and ex-bonus alike.
 */
export function recordSplit(
  db: DB, actor: Actor,
  input: { holdingId: string; date: IsoDate; ratio: number; kind?: "split" | "bonus" },
): void {
  const kind = input.kind ?? "split";
  assertCorporateRatio(input.ratio, kind);
  if (kind === "bonus" && !(input.ratio > 1)) {
    throw new Refusal(
      "A bonus issue adds units, so the ratio has to be above 1 — a 1:1 bonus is 2.",
    );
  }
  transact(db, () => {
    const holdingRow = queryOne<{ instrument_id: string }>(
      db, `SELECT instrument_id FROM holdings WHERE id = ?`, input.holdingId,
    );
    if (!holdingRow) throw new Missing("That holding does not exist.");

    /*
     * WEALTH-4 · A split is something that happens to the instrument, so it
     * happens to every holding of it at once.
     *
     * The lots were adjusted for this holding only while the price history —
     * which belongs to the instrument — was divided for all of them. With the
     * same shares in two demats, recording the split on one halved the value of
     * the other on the spot, and recording it on the second as well divided the
     * prices a second time: both then showed half their worth. So every open
     * holding of the instrument is adjusted together, each gets its own event
     * (a dated valuation reads them per holding), the prices move once, and the
     * same action recorded again is refused rather than applied twice.
     */
    const already = queryOne<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM holding_events e JOIN holdings h ON h.id = e.holding_id
        WHERE h.instrument_id = ? AND e.kind = ? AND e.date = ?`,
      holdingRow.instrument_id, kind, input.date,
    )!.n;
    if (already > 0) {
      throw new Refusal(
        `A ${kind} on ${formatDate(input.date)} is already recorded for this instrument, ` +
          `and it was applied to every holding of it then.`,
      );
    }

    /*
     * WEALTH-3 (06-12-2026) · A split or bonus has to be recorded before the sales that
     * follow it. A sale already recorded took its units from the lots as they
     * stood then; a split dated on or before it would multiply only what the
     * sale left, and a dated value would read the sold units as if they were
     * already in the new count (19 bought, 17.887 sold, then a 5-for-1 split
     * dated on the last sale's day: an earlier day was valued at under half
     * its worth). A bonus would be sized from the units left, not the units
     * held on its record date. Re-scaling the sale instead would be a guess at
     * which units it was typed in, so it is refused, naming the sale.
     */
    const laterSale = queryOne<{ date: string; units: number | null }>(
      db,
      `SELECT e.date, e.units FROM holding_events e JOIN holdings h ON h.id = e.holding_id
        WHERE h.instrument_id = ? AND e.kind = 'sale' AND e.date >= ?
        ORDER BY e.date, e.created_at LIMIT 1`,
      holdingRow.instrument_id, input.date,
    );
    if (laterSale) {
      const sold = laterSale.units ? `A sale of ${formatUnits(laterSale.units)} units` : "A sale";
      throw new Refusal(
        `${sold} on ${formatDate(laterSale.date)} is already recorded for this instrument. ` +
          `A ${kind} dated ${formatDate(input.date)} would change only the units left after that sale, ` +
          `not the ones it sold, so it cannot be recorded behind it. Record a ${kind} before the sales that follow it.`,
      );
    }
    const holdingIds = queryAll<{ id: string }>(
      db, `SELECT id FROM holdings WHERE instrument_id = ? AND closed_at IS NULL`,
      holdingRow.instrument_id,
    ).map((h) => h.id);
    if (!holdingIds.includes(input.holdingId)) holdingIds.push(input.holdingId);

    /*
     * WEALTH-5 · Only what was held before the split date splits. A lot bought
     * on or after it was bought at the post-split price, in post-split units;
     * multiplying it too made 10 units bought after a 2-for-1 split into 20 at
     * half the price — phantom units at market. A bonus is sized the same way,
     * from the units held before its record date.
     */
    const heldBefore = (holdingId: string) => ({
      lots: holdingOf(db, holdingId).lots.filter((l) => l.tradeDate < input.date),
    });
    if (heldBefore(input.holdingId).lots.length === 0) {
      throw new Refusal(
        `Nothing in this holding was bought before ${formatDate(input.date)}, so a ${kind} ` +
          `from that date has nothing to change. Check the date.`,
      );
    }

    for (const holdingId of holdingIds) {
      const before = heldBefore(holdingId);
      if (before.lots.length === 0) continue;
      if (kind === "bonus") {
        const lot = bonusLot(before, input.ratio, input.date, newId());
        assertLotUnits([lot], kind);
        execute(
          db,
          `INSERT INTO lots (id,holding_id,trade_date,units,price,fees,cost,fx_rate,created_at)
           VALUES (?,?,?,?,0,0,0,?,?)`,
          lot.id, holdingId, lot.tradeDate, lot.units, lot.fxRate, nowIST(),
        );
      } else {
        const after = applySplit(before, input.ratio);
        assertLotUnits(after.lots, kind);
        for (const lot of after.lots) {
          execute(db, `UPDATE lots SET units = ?, price = ? WHERE id = ?`, lot.units, lot.price, lot.id);
        }
      }
      execute(
        db,
        `INSERT INTO holding_events (id,holding_id,date,kind,ratio,created_at,created_by)
         VALUES (?,?,?,?,?,?,?)`,
        newId(), holdingId, input.date, kind,
        input.ratio, nowIST(), actor.memberId,
      );
    }

    // R28.2: the price history is adjusted too, so a chart does not show a
    // false crash on the split date — once, for the instrument.
    // WEALTH-5 (06-12-2026) · Rounded to the nearest micro-rupee, as a lot's
    // price is, not cut down; and never to nil, which would read as a price
    // of nothing rather than as no price.
    execute(
      db, `UPDATE prices SET price = MAX(1, CAST(ROUND(price / ?) AS INTEGER))
            WHERE instrument_id = ? AND as_of < ?`,
      input.ratio, holdingRow.instrument_id, input.date,
    );

    appendEvent(db, actor, {
      entity: "holding", entityId: input.holdingId, action: "split",
      after: { ratio: input.ratio, kind, date: input.date },
      summary: kind === "bonus"
        ? `Recorded a ${input.ratio}-for-1 bonus. The new units cost nothing and are held from ` +
          `${formatDate(input.date)}; the units already held keep their cost and date.`
        : `Applied a ${input.ratio}-for-1 split. ` +
          `Units multiplied; the cost basis is unchanged, because nothing was bought.`,
    });
  });
}

/**
 * R28 · A merger or a scheme amalgamation.
 *
 * The event Indian mutual-fund investors actually meet: two schemes merge, the
 * units are reissued at a ratio, and — the part that matters at tax time — the
 * **original cost and the original purchase dates carry forward**. It is not a
 * sale, so nothing is realised, and the holding period is not reset. Treating it
 * as a sale-and-repurchase would manufacture a capital gain that never happened
 * and restart the clock on long-term treatment.
 *
 * `applyMerger` encoded exactly that and was called by nothing: the table had
 * allowed `kind = 'merger'` since it was created, and there was no way to record
 * one. A household whose fund merged had to choose between a wrong unit count
 * and a fictitious sale.
 */
export function recordMerger(
  db: DB, actor: Actor,
  input: {
    holdingId: string; date: IsoDate; ratio: number; intoInstrumentId?: string | null;
    /** CASJAN-6 · The CAS rows it came from, so the next statement recognises it. */
    sourceRef?: string | null;
  },
): void {
  if (!(input.ratio > 0)) throw new Refusal("A merger ratio has to be a number above zero.");
  assertCorporateRatio(input.ratio, "merger");

  transact(db, () => {
    /*
     * WEALTH-7 (06-12-2026) · Only what was held on the merger date is
     * reissued. A lot bought after it was bought in the merged scheme's units
     * at its price; scaling it too made 5 units bought after a 2-for-1 merger
     * into 10 at half the price. A lot bought on the day itself was still in
     * the old scheme, so it is reissued (a split's own day is the other way
     * round, because its date is the ex-date).
     */
    const open = holdingOf(db, input.holdingId).lots;
    const before = { lots: open.filter((l) => l.tradeDate <= input.date) };
    // A holding with no units left is still pointed at the scheme it merged
    // into, as before; the date is refused only when every lot is after it.
    if (open.length > 0 && before.lots.length === 0) {
      throw new Refusal(
        `Nothing in this holding was bought on or before ${formatDate(input.date)}, so a merger ` +
          `on that date has nothing to change. Check the date.`,
      );
    }
    /*
     * WEALTH-92 (31-12-2026) · A merger that changes the unit count has to be
     * recorded before the sales and bonus issues that follow it, as a split
     * does (WEALTH-3). A sale already recorded took its units from the lots as
     * they stood then; a merger dated behind it re-counted only what the sale
     * left. 100 bought at ₹100, 50 sold on 01-06-2024, then a 2-for-1 merger
     * dated 01-06-2023: 100 units (₹5,000 at ₹50) where 150 are held (₹7,500),
     * and the sale keeps the cost of 50 old units. A bonus lot dated after the
     * merger was sized from the old count and is not reissued either: 100
     * bought, a 1:1 bonus, then a 1-for-2 merger dated before it left 150
     * units where 100 are held. A sale on the merger's own day was of the old
     * scheme's units, as a lot bought that day is; a sale that took only units
     * bought after the merger (a sell-to-cover of a later vest) is untouched
     * by it; and at a ratio of 1 nothing is re-counted.
     */
    if (input.ratio !== 1 && before.lots.length > 0) {
      for (const sale of queryAll<{ date: IsoDate; units: number | null; detail_json: string | null }>(
        db,
        `SELECT date, units, detail_json FROM holding_events
          WHERE holding_id = ? AND kind = 'sale' AND date > ? ORDER BY date, created_at`,
        input.holdingId, input.date,
      )) {
        const parcels = (() => {
          try { return (JSON.parse(sale.detail_json ?? "{}").parcels ?? null) as { tradeDate: string }[] | null; }
          catch { return null; }
        })();
        if (parcels && !parcels.some((p) => p.tradeDate <= input.date)) continue;
        const sold = sale.units ? `A sale of ${formatUnits(sale.units)} units` : "A sale";
        throw new Refusal(
          `${sold} on ${formatDate(sale.date)} is already recorded on this holding. ` +
            `A merger dated ${formatDate(input.date)} would re-count only the units left after that sale, ` +
            `not the ones it sold, so it cannot be recorded behind it. Record a merger before the sales that follow it.`,
        );
      }
      const laterBonus = queryOne<{ date: IsoDate }>(
        db,
        `SELECT date FROM holding_events WHERE holding_id = ? AND kind = 'bonus' AND date > ? ORDER BY date LIMIT 1`,
        input.holdingId, input.date,
      );
      if (laterBonus) {
        throw new Refusal(
          `A bonus issue on ${formatDate(laterBonus.date)} is already recorded on this holding, sized from the units ` +
            `as they were counted then. A merger dated ${formatDate(input.date)} would re-count the units it was sized ` +
            `from and not the bonus units, so it cannot be recorded behind it.`,
        );
      }
    }
    const after = applyMerger(before, input.ratio);
    assertLotUnits(after.lots, "merger");
    for (const lot of after.lots) {
      execute(db, `UPDATE lots SET units = ?, price = ? WHERE id = ?`, lot.units, lot.price, lot.id);
    }

    const holding = queryOne<{ instrument_id: string; account_id: string }>(
      db, `SELECT instrument_id, account_id FROM holdings WHERE id = ?`, input.holdingId,
    );
    if (!holding) throw new Refusal("That holding does not exist.");

    const into = input.intoInstrumentId ?? holding.instrument_id;
    if (into !== holding.instrument_id) {
      /*
       * One open holding per instrument per account, by index. Merging into
       * something the household already holds would collide, and silently
       * merging the two would lose the distinction between lots bought at
       * different times — which is the one thing R25.1 says never to do.
       */
      const clash = queryOne<{ id: string }>(
        db,
        `SELECT id FROM holdings
          WHERE account_id = ? AND instrument_id = ? AND closed_at IS NULL AND id <> ?`,
        holding.account_id, into, input.holdingId,
      );
      if (clash) {
        throw new Refusal(
          "You already hold the scheme it merged into, in the same account. Record " +
          "the merger against that holding instead, or keep this one under its own name.",
        );
      }
      execute(db, `UPDATE holdings SET instrument_id = ? WHERE id = ?`, into, input.holdingId);
    } else {
      /*
       * FLOW-3 · Kept under its own name, the instrument now stands for the
       * merged units, but its prices were still per old unit: 1,000 units at
       * ₹100 merged 1-for-2 became 500 units valued at the old ₹100, and the
       * holding and net worth showed half its worth as a loss. As a split does
       * (R28.2), the prices up to the merger are restated per new unit — the
       * day itself included, because a lot bought that day was still in the
       * old scheme. Only when nothing else holds the instrument: another
       * holding of it was not reissued and still reads the old prices.
       */
      const others = queryOne<{ n: number }>(
        db,
        `SELECT COUNT(*) AS n FROM holdings WHERE instrument_id = ? AND closed_at IS NULL AND id <> ?`,
        holding.instrument_id, input.holdingId,
      )!.n;
      if (others === 0) {
        execute(
          db, `UPDATE prices SET price = MAX(1, CAST(ROUND(price / ?) AS INTEGER))
                WHERE instrument_id = ? AND as_of <= ?`,
          input.ratio, holding.instrument_id, input.date,
        );
      }
    }

    execute(
      db,
      `INSERT INTO holding_events (id,holding_id,date,kind,ratio,created_at,created_by,source_ref)
       VALUES (?,?,?,?,?,?,?,?)`,
      newId(), input.holdingId, input.date, "merger", input.ratio, nowIST(), actor.memberId, input.sourceRef ?? null,
    );

    const name = queryOne<{ name: string }>(
      db, `SELECT name FROM instruments WHERE id = ?`, into,
    )?.name;
    appendEvent(db, actor, {
      entity: "holding", entityId: input.holdingId, action: "merger",
      after: { ratio: input.ratio, instrumentId: into },
      summary:
        `Merged at ${input.ratio} new units for each one held` +
        (name && into !== holding.instrument_id ? `, into ${name}` : "") +
        `. Cost and purchase dates carry forward, so nothing is realised.`,
    });
  });
}

/** R28 · Reduces the basis rather than creating a gain. */
export function recordReturnOfCapital(
  db: DB, actor: Actor, input: { holdingId: string; date: IsoDate; amount: Paise },
): void {
  transact(db, () => {
    const after = applyReturnOfCapital(holdingOf(db, input.holdingId), input.amount);
    for (const lot of after.lots) {
      execute(db, `UPDATE lots SET cost = ? WHERE id = ?`, lot.cost, lot.id);
    }
    execute(
      db,
      `INSERT INTO holding_events (id,holding_id,date,kind,amount,created_at,created_by)
       VALUES (?,?,?,'return-of-capital',?,?,?)`,
      newId(), input.holdingId, input.date, input.amount, nowIST(), actor.memberId,
    );
    appendEvent(db, actor, {
      entity: "holding", entityId: input.holdingId, action: "return-of-capital",
      after: { amount: input.amount },
      summary:
        `Recorded a ${formatPaise(input.amount)} return of capital — this reduces ` +
        `what the holding cost you, rather than counting as a gain.`,
    });
  });
}

registerUndoHandler("holding", (db, event) => {
  if (event.action === "safegold-import") return undoStatementImport(db, event);
  if (event.action === "handbook") return undoHandbookDetails(db, event);
  // BUDGET26-1 · Puts back how the bond was recorded as bought.
  if (event.action === "sgb-origin") {
    const before = (event.before ?? {}) as { sgb_origin?: "issue" | "exchange" | null };
    execute(db, `UPDATE holdings SET sgb_origin = ? WHERE id = ?`, before.sgb_origin ?? null, event.entityId!);
    return `Put back whether the holding is a Sovereign Gold Bond`;
  }
  if (event.action === "purchase") {
    const lot = event.after as Lot & Partial<Pick<PurchasedLot, "bonusLots">>;
    /*
     * WEALTH-3 · The purchase goes with the money that paid for it, and only
     * while its lot is still the lot it bought.
     *
     * This used to delete the lot and nothing else. The ₹1,000 bank debit the
     * same call had written stayed, so the bank was ₹1,000 short with nothing
     * to show for it. And forced past a later sale, it deleted the surviving
     * units while the sale — and its realised gain — stayed on the books,
     * recorded against units that no longer existed. A lot a sale has closed
     * or shrunk, a split has rescaled or a return of capital has re-costed is
     * no longer this purchase's alone to remove.
     */
    const row = queryOne<{ units: number; cost: number; closed_at: string | null; transaction_id: string | null }>(
      db, `SELECT units, cost, closed_at, transaction_id FROM lots WHERE id = ?`, lot.id,
    );
    if (!row) return `That purchase was already removed`;
    if (row.closed_at !== null || row.units !== lot.units || row.cost !== lot.cost) {
      throw new UndoRefused(
        "Units from this purchase have since been sold, split or re-costed, so removing it would leave " +
        "those records pointing at units that were never bought. Undo the later change first, if it can be.",
      );
    }
    /*
     * WEALTH-72 (23-12-2026) · A bonus issue leaves the lots it was sized from
     * as they were (it adds a lot of its own), so the check above did not see
     * it. Undoing one of two 100-unit purchases after a 1:1 bonus left the 200
     * bonus units standing on 100 bought: 300 units where 200 are held.
     */
    /*
     * W30-3 · Unless the bonus was already recorded when this purchase was
     * entered: then it was not sized from these units, the purchase added its
     * own bonus units, and they go with it. The refusal said "these among
     * them" of a lot the bonus never saw.
     */
    const own = lot.bonusLots ?? [];
    const bonus = queryAll<{ date: IsoDate }>(
      db,
      `SELECT date FROM holding_events WHERE holding_id = ? AND kind = 'bonus' AND date > ? ORDER BY date`,
      event.entityId!, lot.tradeDate,
    ).find((b) => !own.some((o) => o.date === b.date));
    const ownRows = own.map((o) => ({
      ...o,
      row: queryOne<{ units: number; closed_at: string | null }>(
        db, `SELECT units, closed_at FROM lots WHERE id = ?`, o.id,
      ),
    }));
    // A bonus lot already gone went with its bonus being undone (T31-12).
    if (ownRows.some((o) => o.row && (o.row.closed_at !== null || o.row.units !== o.units))) {
      throw new UndoRefused(
        "Bonus units that came with this purchase have since been sold or split, so removing it would leave " +
        "those records pointing at units that were never held. Undo the later change first, if it can be.",
      );
    }
    if (bonus) {
      throw new UndoRefused(
        `A bonus issue on ${formatDate(bonus.date)} was sized from the units held then, these among them, ` +
        "so removing this purchase would leave bonus units for shares that were never bought. " +
        "Undo the bonus first, from Activity, which can be done while its units are unsold.",
      );
    }
    execute(db, `DELETE FROM lots WHERE id = ?`, lot.id);
    for (const o of ownRows) execute(db, `DELETE FROM lots WHERE id = ?`, o.id);
    if (row.transaction_id) {
      // Soft, like a delete: it can be restored from the transaction for 30 days.
      execute(
        db, `UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
        nowIST(), nowIST(), row.transaction_id,
      );
    }
    return `Removed the purchase of ${formatUnits(lot.units)} units` +
      (row.transaction_id ? `, and the payment for it` : ``);
  }
  if (event.action === "split") {
    const undone = undoBonus(db, event);
    if (undone) return undone;
  }
  /*
   * WEALTH-2 · Everything else is refused rather than "reversed".
   *
   * This handler used to answer "Reversed a change to the holding" for a sale,
   * split, bonus, merger, dividend or return of capital without touching a
   * thing: the event was marked undone (so it could never be undone again and
   * the log showed it reversed) while the lots, the realised gain and the bank
   * credit all stayed. None of those events records the lots as they were
   * before it — a sale closes and rewrites lots, a split rescales every one —
   * so there is nothing honest to restore them from. Saying so is the undo
   * this handler can actually keep.
   */
  throw new UndoRefused(
    HOLDING_UNDO_REFUSALS[event.action] ??
      "That change to the holding cannot be undone from here. Record the opposite change on the holding instead.",
  );
});

/**
 * T31-12 · A bonus issue, undone while its units are whole and unsold.
 *
 * Purchase undo (WEALTH-72) and vest delete (WEALTH-91) both stop at a bonus
 * sized from the units, and the bonus itself could not be undone, so a bonus
 * typed with the wrong ratio or date had no way back short of a restore. A
 * bonus, unlike a split, rewrites nothing it did not make: it added one
 * nil-cost lot per holding of the instrument and divided the earlier prices.
 * So it can go while every such lot is still as it was made: not sold from,
 * and with no split, merger, return of capital, later bonus or statement
 * import recorded on those holdings since. The lots go, each holding's bonus
 * event goes, and the prices before its date are multiplied back.
 *
 * Returns null for a split (which rescaled every lot and is still refused).
 */
function undoBonus(db: DB, event: LoggedEvent): string | null {
  const after = (event.after ?? {}) as { ratio?: number; kind?: string; date?: string };
  if (after.kind === "split") return null;
  const holdingId = event.entityId!;
  // An entry from before the kind and date were kept: the bonus event of this
  // holding at that ratio whose date the summary names.
  const own = queryAll<{ date: IsoDate; ratio: number }>(
    db, `SELECT date, ratio FROM holding_events WHERE holding_id = ? AND kind = 'bonus'`, holdingId,
  ).filter((b) => after.kind === "bonus"
    ? b.date === after.date
    : b.ratio === after.ratio && /bonus/.test(event.summary ?? "") && (event.summary ?? "").includes(formatDate(b.date)));
  if (own.length !== 1) return null;
  const { date, ratio } = own[0]!;
  const instrumentId = instrumentOfHolding(db, holdingId);
  const holdings = queryAll<{ id: string }>(
    db,
    `SELECT DISTINCT e.holding_id AS id FROM holding_events e JOIN holdings h ON h.id = e.holding_id
      WHERE h.instrument_id = ? AND e.kind = 'bonus' AND e.date = ?`,
    instrumentId, date,
  ).map((h) => h.id);

  for (const id of holdings) {
    const later = queryOne<{ action: string }>(
      db,
      `SELECT action FROM events
        WHERE entity = 'holding' AND entity_id = ? AND seq > ?
          AND action IN ('sale','split','merger','return-of-capital','statement-import')
          AND undo_of_event_id IS NULL AND undone_by_event_id IS NULL
        ORDER BY seq LIMIT 1`,
      id, event.seq,
    );
    const laterEvent = queryOne<{ kind: string; date: IsoDate }>(
      db,
      `SELECT kind, date FROM holding_events
        WHERE holding_id = ? AND kind IN ('sale','split','bonus','merger','return-of-capital')
          AND date >= ? AND NOT (kind = 'bonus' AND date = ?)
        ORDER BY date LIMIT 1`,
      id, date, date,
    );
    const closed = queryOne(
      db,
      `SELECT 1 FROM lots WHERE holding_id = ? AND trade_date = ? AND cost = 0 AND price = 0 AND closed_at IS NOT NULL`,
      id, date,
    );
    if (later || laterEvent || closed) {
      const what = laterEvent
        ? `a ${laterEvent.kind.replace(/-/g, " ")} on ${formatDate(laterEvent.date)}`
        : later ? `a later ${later.action === "statement-import" ? "statement import" : later.action.replace(/-/g, " ")}` : "a sale";
      throw new UndoRefused(
        `This bonus issue can no longer be undone: ${what} is recorded on the holding after it, ` +
        "and may have sold or re-counted the bonus units. A bonus can be undone only while its units are whole and unsold.",
      );
    }
  }

  let removed = 0;
  for (const id of holdings) {
    const lots = queryAll<{ id: string; units: number }>(
      db,
      `SELECT id, units FROM lots WHERE holding_id = ? AND trade_date = ? AND cost = 0 AND price = 0 AND closed_at IS NULL`,
      id, date,
    );
    for (const lot of lots) {
      removed += lot.units;
      execute(db, `DELETE FROM lots WHERE id = ?`, lot.id);
    }
    execute(db, `DELETE FROM holding_events WHERE holding_id = ? AND kind = 'bonus' AND date = ?`, id, date);
  }
  execute(
    db, `UPDATE prices SET price = CAST(ROUND(price * ?) AS INTEGER) WHERE instrument_id = ? AND as_of < ?`,
    ratio, instrumentId, date,
  );
  return `Removed the bonus issue of ${formatDate(date)}: ${formatUnits(removed)} bonus units, ` +
    `and the earlier prices are as they were before it`;
}

/**
 * IMP-31 · A statement import on one holding, undone as one action.
 *
 * Its purchases and sales were each written by `recordPurchase` and
 * `recordSale`, and a sale cannot be undone alone — it rewrote the lots it
 * sold from. The import's event kept those lots as they stood before it, so
 * the whole import can be: the lots and sales it added go, and the lots it
 * shrank or closed are put back. Only while nothing has touched the holding
 * since — a later sale may have consumed what this would remove.
 */
function undoStatementImport(db: DB, event: LoggedEvent): string {
  const holdingId = event.entityId!;
  const before = (event.before ?? {}) as { lots?: { id: string; units: number; cost: number; closed_at: string | null }[] };
  const after = (event.after ?? {}) as { refs?: string[]; createdHolding?: boolean };
  const later = queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM events
      WHERE entity = 'holding' AND entity_id = ? AND seq > ?
        AND undo_of_event_id IS NULL AND undone_by_event_id IS NULL`,
    holdingId, event.seq,
  )?.n ?? 0;
  if (later > 0) {
    throw new UndoRefused(
      "The holding has changed since this statement was imported, so undoing it could remove units a " +
      "later change depends on. Undo the later changes first.",
    );
  }
  const refs = after.refs ?? [];
  const kept = new Set((before.lots ?? []).map((l) => l.id));
  for (const ref of refs) {
    execute(db, `DELETE FROM holding_events WHERE holding_id = ? AND source_ref = ?`, holdingId, ref);
  }
  for (const lot of queryAll<{ id: string }>(db, `SELECT id FROM lots WHERE holding_id = ?`, holdingId)) {
    if (!kept.has(lot.id)) execute(db, `DELETE FROM lots WHERE id = ?`, lot.id);
  }
  for (const lot of before.lots ?? []) {
    execute(db, `UPDATE lots SET units = ?, cost = ?, closed_at = ? WHERE id = ?`, lot.units, lot.cost, lot.closed_at, lot.id);
  }
  const empty = !queryOne(db, `SELECT 1 FROM lots WHERE holding_id = ?`, holdingId)
    && !queryOne(db, `SELECT 1 FROM holding_events WHERE holding_id = ?`, holdingId);
  if (after.createdHolding && empty) execute(db, `DELETE FROM holdings WHERE id = ?`, holdingId);
  return `Removed what the statement import recorded`;
}

const HOLDING_UNDO_REFUSALS: Record<string, string> = {
  sale:
    "A sale cannot be undone: the lots it closed were rewritten, and nothing kept them as they were. " +
    "If it was recorded by mistake, add the units back as purchases on their original dates.",
  // A bonus issue is undone by undoBonus while its units are whole (T31-12).
  split:
    "A split cannot be undone from here: it rescaled every lot, and nothing kept them as they were.",
  merger:
    "A merger cannot be undone from here: the holding it moved into may have changed since.",
  dividend:
    "A dividend cannot be undone from here. Delete the credit it made from the account, " +
    "and for a reinvested dividend, record a sale of the units it bought.",
  "return-of-capital":
    "A return of capital cannot be undone from here: the cost it reduced was rewritten on every lot.",
};

registerUndoHandler("asset-account", (db, event) => {
  if (event.action === "create") {
    // CAS-NPS · An NPS account made by a CAS import goes with what it recorded.
    execute(db, `DELETE FROM nps_scheme_balances WHERE account_id = ?`, event.entityId!);
    execute(db, `DELETE FROM nps_accounts WHERE account_id = ?`, event.entityId!);
    execute(db, `DELETE FROM asset_valuations WHERE account_id = ?`, event.entityId!);
    execute(db, `DELETE FROM accounts WHERE id = ?`, event.entityId!);
    return `Removed the asset account that was added`;
  }
  return `Reversed a change to the asset account`;
});

registerUndoHandler("instrument", (db, event) => {
  /*
   * WEALTH-22 · A classification undoes to the class it replaced; only a
   * create removes the instrument, and only while nothing is held in it.
   *
   * This ran DELETE for every action. Undoing "Classified Fictional Fund A as
   * Debt" deleted the fund outright, and for a fund that was held it hit the
   * holdings foreign key and answered 500 — as did undoing the create of an
   * instrument that had since been bought.
   */
  const id = event.entityId!;
  if (event.action === "classify") {
    const before = (event.before ?? {}) as { asset_class?: AssetClass | null; region?: Region | null };
    execute(
      db, `UPDATE instruments SET asset_class = ?, region = ? WHERE id = ?`,
      before.asset_class ?? null, before.region ?? null, id,
    );
    return `Put back the instrument's previous class`;
  }
  if (event.action === "listed") {
    const before = (event.before ?? {}) as { listed?: number | null };
    execute(db, `UPDATE instruments SET listed = ? WHERE id = ?`, before.listed ?? null, id);
    return `Put back whether the instrument is listed`;
  }
  if (event.action === "grandfathered-price") {
    const before = (event.before ?? {}) as { gf_price?: number | null; gf_price_date?: string | null };
    execute(
      db, `UPDATE instruments SET gf_price = ?, gf_price_date = ? WHERE id = ?`,
      before.gf_price ?? null, before.gf_price_date ?? null, id,
    );
    return `Put back the instrument's 31-01-2018 price`;
  }
  if (event.action === "identify") {
    const before = (event.before ?? {}) as { isin?: string | null; symbol?: string | null };
    // R24.6 · Review 4: the old ISIN may since have gone to another
    // instrument; putting it back would leave two sharing one.
    if (before.isin && isinTaken(db, before.isin, id)) {
      throw new UndoRefused(
        "That ISIN now belongs to another instrument, so it cannot be put back. Change this instrument's ISIN on its holding page instead.",
      );
    }
    execute(
      db, `UPDATE instruments SET isin = ?, symbol = ? WHERE id = ?`,
      before.isin ?? null, before.symbol ?? null, id,
    );
    return `Put back the instrument's ISIN and symbol`;
  }
  if (event.action !== "create") {
    throw new UndoRefused("That change to the instrument cannot be undone from here.");
  }
  const found = dependantsOf(db, "instruments", id, {
    // Its price history and fetch log are about it alone, and go with it.
    own: ["prices.instrument_id", "price_fetches.instrument_id"],
    words: { holdings: "a holding" },
  });
  if (found.length > 0) {
    throw new UndoRefused(
      `That instrument is still used by ${found.join(", ")}, so it cannot be removed. ` +
      `Sell or remove what is held in it first.`,
    );
  }
  execute(db, `DELETE FROM prices WHERE instrument_id = ?`, id);
  execute(db, `DELETE FROM price_fetches WHERE instrument_id = ?`, id);
  execute(db, `DELETE FROM instruments WHERE id = ?`, id);
  return `Removed the instrument that was added`;
});

// ---------------------------------------------------------------------------
// F19.13 · CSV export of holdings, lots, price history and the net-worth series
// ---------------------------------------------------------------------------

function toCsv(headers: string[], rows: (unknown[])[]): string {
  return [headers.join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\n");
}

/**
 * F19.13 · One CSV per shape, so a spreadsheet can hold each without a join.
 *
 * Units are printed as their three-decimal value and prices as rupees, because
 * this file is for a human in Excel — the milliunit/micro-rupee integers are an
 * internal storage detail (E13), not something to export raw.
 */
/**
 * 15 · Scoped to the reader when `viewerMemberId` is given, like every other
 * list: `/portfolio/holdings.csv` and `/portfolio/lots.csv` were whole-household
 * files, so Priya could download Ravi's private demat, the fund in it and all
 * 100 units at ₹80 — the portfolio page itself had long since hidden them.
 */
const visibleAccountClause = (viewerMemberId: string | null | undefined): [string, (string | null)[]] =>
  viewerMemberId === undefined
    ? ["", []]
    : ["AND (a.visibility = 'household' OR a.holder_member_id IS ?)", [viewerMemberId]];

export function exportHoldingsCsv(db: DB, opts: { viewerMemberId?: string | null } = {}): string {
  const [visible, params] = visibleAccountClause(opts.viewerMemberId);
  const rows = queryAll<{
    account: string; instrument: string; isin: string | null; kind: string;
    asset_class: string | null; region: string | null; currency: string;
    units: number; cost: number;
  }>(
    db,
    `SELECT a.name AS account, i.name AS instrument, i.isin, i.kind,
            i.asset_class, i.region, i.currency,
            COALESCE(SUM(l.units),0) AS units, COALESCE(SUM(l.cost),0) AS cost
       FROM holdings h
       JOIN accounts a ON a.id = h.account_id
       JOIN instruments i ON i.id = h.instrument_id
       LEFT JOIN lots l ON l.holding_id = h.id AND l.closed_at IS NULL
      WHERE h.closed_at IS NULL ${visible}
      GROUP BY h.id
      ORDER BY a.name, i.name`,
    ...params,
  );
  return toCsv(
    ["account", "instrument", "isin", "kind", "asset_class", "region", "currency", "units", "cost_basis"],
    rows.map((r) => [
      r.account, r.instrument, r.isin, r.kind, r.asset_class, r.region, r.currency,
      (r.units / 1000).toFixed(3), (r.cost / 100).toFixed(2),
    ]),
  );
}

export function exportLotsCsv(db: DB, opts: { viewerMemberId?: string | null } = {}): string {
  const [visible, params] = visibleAccountClause(opts.viewerMemberId);
  const rows = queryAll<{
    account: string; instrument: string; trade_date: string;
    units: number; price: number; fees: number; cost: number;
    fx_rate: number | null; closed_at: string | null; source_ref: string | null;
  }>(
    db,
    `SELECT a.name AS account, i.name AS instrument, l.trade_date,
            l.units, l.price, l.fees, l.cost, l.fx_rate, l.closed_at, l.source_ref
       FROM lots l
       JOIN holdings h ON h.id = l.holding_id
       JOIN accounts a ON a.id = h.account_id
       JOIN instruments i ON i.id = h.instrument_id
      WHERE 1 = 1 ${visible}
      ORDER BY i.name, l.trade_date, l.created_at`,
    ...params,
  );
  return toCsv(
    ["account", "instrument", "trade_date", "units", "price_per_unit", "fees", "cost_basis", "fx_rate", "closed", "source"],
    rows.map((r) => [
      r.account, r.instrument, r.trade_date,
      (r.units / 1000).toFixed(3), (r.price / 1_000_000).toFixed(4),
      (r.fees / 100).toFixed(2), (r.cost / 100).toFixed(2),
      r.fx_rate ?? "", r.closed_at ? "yes" : "no", r.source_ref ?? "",
    ]),
  );
}

export function exportPriceHistoryCsv(
  db: DB,
  /** 15 · Instruments held only where the reader cannot see (memberScope().instruments). */
  opts: { hideInstruments?: ReadonlySet<string> } = {},
): string {
  const rows = queryAll<{ id: string; instrument: string; isin: string | null; as_of: string; price: number; source: string }>(
    db,
    `SELECT i.id, i.name AS instrument, i.isin, p.as_of, p.price, p.source
       FROM prices p JOIN instruments i ON i.id = p.instrument_id
      ORDER BY i.name, p.as_of`,
  ).filter((r) => !opts.hideInstruments?.has(r.id));
  return toCsv(
    ["instrument", "isin", "as_of", "price", "source"],
    rows.map((r) => [r.instrument, r.isin, r.as_of, (r.price / 1_000_000).toFixed(4), r.source]),
  );
}

export function exportNetWorthCsv(db: DB): string {
  const rows = queryAll<{
    as_of: string; cash: number; investments: number; other_assets: number;
    credit_cards: number; loans: number; net_worth: number; worst_price_date: string | null;
    owed_to_family: number | null; other_liabilities: number | null;
  }>(db, `SELECT * FROM net_worth_snapshots ORDER BY as_of`);
  // NW-1 · The two later columns go last, so a sheet built on the old order
  // still reads; blank on a row written before they were recorded.
  const opt = (v: number | null) => (v === null ? "" : (v / 100).toFixed(2));
  return toCsv(
    ["as_of", "cash", "investments", "other_assets", "credit_cards", "loans", "net_worth", "worst_price_date",
      "owed_to_family", "other_liabilities"],
    rows.map((r) => [
      r.as_of,
      (r.cash / 100).toFixed(2), (r.investments / 100).toFixed(2), (r.other_assets / 100).toFixed(2),
      (r.credit_cards / 100).toFixed(2), (r.loans / 100).toFixed(2), (r.net_worth / 100).toFixed(2),
      r.worst_price_date ?? "", opt(r.owed_to_family), opt(r.other_liabilities),
    ]),
  );
}
