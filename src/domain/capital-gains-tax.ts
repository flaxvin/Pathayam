/**
 * Capital gains, at the rates that apply to them.
 *
 * The income tax estimate deliberately left these out and said so on screen,
 * because gains are not taxed at slab rates and pretending otherwise would be
 * wrong in both directions at once. This computes them properly and hands the
 * result back to that estimate.
 *
 * ## Why the asset class decides almost everything
 *
 * Two sales of the same size, held the same length of time, are taxed
 * differently depending on what was sold:
 *
 *   listed equity, held > 12 months  →  12.5% above ₹1.25 lakh   (s112A)
 *   listed equity, held ≤ 12 months  →  20%                      (s111A)
 *   property, gold or foreign shares, held > 24 months → 12.5%   (s112)
 *   property, gold or foreign shares, held ≤ 24 months → slab rates
 *   a gold or international ETF listed in India: as above, but 12 months
 *   debt, bought after 1 April 2023  →  slab rates always        (s50AA)
 *   unlisted Indian shares: as property — 24 months, then s112, no exemption
 *   a listed bond, held > 12 months  →  12.5%, no indexation     (s112)
 *   an unlisted bond, or one not known to be listed → slab rates (s50AA)
 *   a debt fund bought before then   →  as gold (24 months; ETF 12)
 *
 * Those are the rates for sales from 23 July 2024. Sales in 2024-25 before
 * that date had their own — 15%, 10% and 20% with indexation, and 36 months
 * for gold, fund units and listed units other than equity — so the rules are
 * looked up by the date of sale (`gainsRulesOn`), and a year not in the table
 * is refused rather than given the newest year's.
 *
 * So the holding-period threshold is not one number — it is 12 months for
 * listed equity and 24 for most else — and `reports.ts` splits at twelve
 * months because it is reporting, not taxing. Both count calendar months with
 * the same helper, so a parcel is never long-term on one screen and short on
 * the other.
 *
 * ## What it refuses to guess
 *
 * An instrument with no asset class set, a hybrid fund (whose treatment turns
 * on an equity ratio this app does not track), and a sale whose parcels were
 * never recorded, are all **excluded from the computation and reported
 * separately**. The principle is the one `reports.ts` already states: a gain
 * filed in the wrong column is worse than one the household is told to check.
 * Here it is worse still, because the wrong column is a different tax rate.
 */

import type { DB } from "../db/db.ts";
import { queryAll, queryOne } from "../db/db.ts";
import type { Paise } from "../core/money.ts";
import type { IsoDate } from "../core/dates.ts";
import { addDays, fiscalYearOf, fiscalYearRange, heldMoreThanMonths } from "../core/dates.ts";
import type { AssetClass } from "./assets.ts";
import type { SpecialRateGains } from "./tax.ts";
import { valueOf } from "../portfolio/holdings.ts";
import { Refusal } from "../core/refusal.ts";
import { fullMemberCount } from "./member-scope.ts";

/**
 * Months held before a gain becomes long-term, by class. "More than" that
 * many months, counted as calendar months — see `heldMoreThanMonths`. This
 * used to be days (> 365, > 730), which called a lot bought 2024-02-28 and
 * sold 2025-02-28 long-term because a leap day made it 366 days; it is exactly
 * twelve months, so short-term.
 */
export const LONG_TERM_MONTHS: Record<"equity" | "other", number> = {
  /** Listed securities, units included — shares, equity funds, ETFs: 12 months. */
  equity: 12,
  /** Property, physical gold, unlisted funds, unlisted and foreign shares: 24 months. */
  other: 24,
};

/** s50AA: specified mutual fund units acquired on or after this date are slab-rated. */
const SPECIFIED_FUND_FROM = "2023-04-01";
/** Finance (No. 2) Act 2024: from AY 2026-27 only funds over 65% in debt are "specified". */
const SPECIFIED_FUND_NARROWED_ON = "2025-04-01";

/**
 * The purchase date of a stored parcel. Parcels carry it (B88); if an older
 * one somehow does not, the sale date less the days held recovers it exactly.
 */
function acquiredOn(parcel: { tradeDate?: IsoDate; holdingPeriodDays: number }, soldOn: IsoDate): IsoDate {
  return parcel.tradeDate ?? addDays(soldOn, -parcel.holdingPeriodDays);
}

export interface GainsTaxRules {
  /** s112A — listed equity held long. */
  equityLongBp: number;
  /** s112A exemption, applied once across the year. */
  equityLongExemption: Paise;
  /** s111A — listed equity held short. */
  equityShortBp: number;
  /** s112 — everything else held long. */
  otherLongBp: number;
  /**
   * s112 at `otherLongBp` is on a cost raised by the cost inflation index.
   * This app does not model the index and will not invent one, so a gain
   * under such rules is reported as not computed rather than taxed.
   */
  otherLongIndexed: boolean;
  /** Months held, "more than", before a gain is long-term (s2(42A)). */
  longTermMonths: {
    /** Listed equity, and equity funds. */
    listedEquity: number;
    /** Other units listed in India: gold, international and debt ETFs, REITs, InvITs. */
    listedUnit: number;
    /** Unlisted fund units and gold — the "other" securities and assets. */
    fundOrGold: number;
    /** Property and unlisted (foreign included) shares. */
    other: number;
  };
}

/** A year's rules, in force for sales on or after `from`. */
export interface GainsRulesPeriod {
  from: IsoDate;
  rules: GainsTaxRules;
}

const RUPEE = 100;

/**
 * Finance (No. 2) Act 2024 changed the rates and holding periods for sales on
 * or after 23 July 2024, part-way through 2024-25. The rules are in force
 * from a sale date, not for a whole year, so that year has two periods.
 */
export const GAINS_RATES_CHANGED_ON = "2024-07-23";

/**
 * Sales before 23 July 2024: 15% under 111A, 10% under 112A, and 20% with
 * indexation under 112. The 112A exemption is ₹1.25 lakh for the whole of
 * 2024-25, on either side of the date (CBDT FAQs, checked 23 October 2026).
 */
const BEFORE_23_JULY_2024: GainsTaxRules = {
  equityLongBp: 1000,
  equityLongExemption: (1_25_000 * RUPEE) as Paise,
  equityShortBp: 1500,
  otherLongBp: 2000,
  otherLongIndexed: true,
  longTermMonths: { listedEquity: 12, listedUnit: 36, fundOrGold: 36, other: 24 },
};

/** From 23 July 2024: 20%, 12.5% and 12.5% without indexation. Unchanged by Budget 2026. */
const FROM_23_JULY_2024: GainsTaxRules = {
  equityLongBp: 1250,
  equityLongExemption: (1_25_000 * RUPEE) as Paise,
  equityShortBp: 2000,
  otherLongBp: 1250,
  otherLongIndexed: false,
  longTermMonths: {
    listedEquity: LONG_TERM_MONTHS.equity, listedUnit: LONG_TERM_MONTHS.equity,
    fundOrGold: LONG_TERM_MONTHS.other, other: LONG_TERM_MONTHS.other,
  },
};

/**
 * Keyed by financial year for the same reason the income slabs are: a Finance
 * Act moves them, and last year's return must keep computing with last year's
 * rules. Within a year, by the date of sale — `gainsRulesOn` picks the period.
 * A year that is not here is refused (`assertKnownGainsYear`), never given
 * another year's rates.
 */
export const GAINS_RULES: Record<number, readonly GainsRulesPeriod[]> = {
  2024: [
    { from: "2024-04-01", rules: BEFORE_23_JULY_2024 },
    { from: GAINS_RATES_CHANGED_ON, rules: FROM_23_JULY_2024 },
  ],
  2025: [{ from: "2025-04-01", rules: FROM_23_JULY_2024 }],
};
GAINS_RULES[2026] = [{ from: "2026-04-01", rules: FROM_23_JULY_2024 }];

function fyLabel(fy: number): string {
  return `${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;
}

/** Refuses a year whose gains rates are not in this app, as `assertKnownYear` does for slabs. */
export function assertKnownGainsYear(fy: number): readonly GainsRulesPeriod[] {
  const periods = GAINS_RULES[fy];
  if (!periods || periods.length === 0) {
    const known = Object.keys(GAINS_RULES).map(Number).sort((a, b) => a - b);
    throw new Refusal(
      `The capital gains rates for ${fyLabel(fy)} are not in this app ` +
      `(it has ${fyLabel(known[0]!)} to ${fyLabel(known[known.length - 1]!)}). ` +
      "A Finance Act changes them, and applying another year's would give a confident wrong answer.",
    );
  }
  return periods;
}

/** The rules period a sale on `soldOn` falls in. Refuses a year that is not known. */
export function gainsPeriodOn(soldOn: IsoDate): GainsRulesPeriod {
  const periods = assertKnownGainsYear(fiscalYearOf(soldOn));
  let found = periods[0]!;
  for (const p of periods) if (p.from <= soldOn) found = p;
  return found;
}

/** The rates and holding periods for a sale on `soldOn`. */
export function gainsRulesOn(soldOn: IsoDate): GainsTaxRules {
  return gainsPeriodOn(soldOn).rules;
}

export interface GainsBuckets {
  /** s112A, before the exemption. */
  equityLong: Paise;
  /** s111A. */
  equityShort: Paise;
  /** s112. */
  otherLong: Paise;
  /** Taxed at slab rates, so this is added to ordinary income. */
  slabRated: Paise;
  /**
   * Gains this cannot place: no asset class, a hybrid fund, or a sale with no
   * parcel detail. Never taxed silently — surfaced for the person to resolve.
   */
  unclassified: Paise;
  /** Why each unclassified amount could not be placed. */
  unclassifiedReasons: { instrument: string; gain: Paise; reason: string }[];
  /**
   * BUDGET26-1 · Gains the Act exempts outright: a Sovereign Gold Bond
   * redeemed at maturity by its original subscriber, and a buyback before
   * 1 October 2024. Not taxed, and not in any head above; listed so the screen
   * can say why. Absent from buckets built by hand (tests) is none.
   */
  exempt?: Paise;
  exemptReasons?: { instrument: string; gain: Paise; reason: string }[];
  /**
   * BUDGET26-2 · A buyback from 1 October 2024 to 31 March 2026: the whole
   * amount received was a deemed dividend, taxed at slab rates as income from
   * other sources, and the shares' cost a capital loss (already in the heads
   * above, as a negative gain). Joins slab income through `addToSlabIncome`.
   */
  buybackDividend?: Paise;
  /** BUDGET26-2 · Each sale marked a buyback this year, and how it was treated. */
  buybacks?: { instrument: string; date: IsoDate; proceeds: Paise; treatment: BuybackTreatment }[];
  /**
   * The three special-rate buckets again, split by the rules period each sale
   * fell in. Needed only for a year with more than one — 2024-25, split on 23
   * July 2024. Absent, the whole year's buckets are in its one period.
   */
  byPeriod?: PeriodGains[];
}

/** One rules period's special-rate gains. */
export interface PeriodGains {
  from: IsoDate;
  equityLong: Paise;
  equityShort: Paise;
  otherLong: Paise;
}

const EMPTY: GainsBuckets = {
  equityLong: 0 as Paise, equityShort: 0 as Paise, otherLong: 0 as Paise,
  slabRated: 0 as Paise, unclassified: 0 as Paise, unclassifiedReasons: [],
  exempt: 0 as Paise, exemptReasons: [], buybackDividend: 0 as Paise, buybacks: [],
};

/**
 * BUDGET26-1 · Sovereign Gold Bonds, as the Union Budget 2026 left them.
 *
 * Redemption of an SGB was exempt for any individual who held it at
 * redemption (s47(viic) of the 1961 Act). From 1 April 2026 the exemption, now
 * in s70(1)(x) of the 2025 Act, covers a bond "held by an individual from the
 * date of original issue till maturity": bought at issue from the RBI and
 * redeemed when its eight years are up. A bond bought on the exchange, or one
 * redeemed early in a premature window, is taxed like any other listed
 * security: long-term after 12 months, then 12.5% (s112, s197 of the 2025
 * Act), and at slab rates before. Source: NISM, "How Budget 2026 changes
 * Sovereign Gold Bond (SGB) taxation", nism.ac.in/blog, read 02-12-2026,
 * quoting the amended clause and the department's FAQ ("Premature redemption,
 * even after completion of the prescribed lock-in period, shall not be
 * eligible for exemption").
 *
 * Before 1 April 2026 this keeps the older, wider exemption only where it is
 * certain: a bond redeemed at maturity, whoever bought it. An earlier
 * premature redemption is taxed here, which can overstate; the screen says so.
 */
export const SGB_RULE_FROM: IsoDate = "2026-04-01";
/** An SGB matures eight years after issue. */
export const SGB_TENOR_MONTHS = 96;

/** Whether a bond bought on `acquired` has reached its eighth anniversary by `soldOn`. */
export function sgbMatured(acquired: IsoDate, soldOn: IsoDate): boolean {
  // "More than 96 months" by the day after is "96 months or more" on the day.
  return heldMoreThanMonths(acquired, addDays(soldOn, 1), SGB_TENOR_MONTHS);
}

/**
 * BUDGET26-2 · Share buybacks, which have been taxed three ways in two years.
 *
 *  - Before 1 October 2024 the company paid tax on the buyback (s115QA) and
 *    the shareholder's income from it was exempt (s10(34A)).
 *  - From 1 October 2024 to 31 March 2026 the whole amount received was a
 *    deemed dividend (s2(22)(f)), taxed at slab rates with no deduction for
 *    cost, and the cost of the shares became a capital loss.
 *  - From 1 April 2026, s69 of the 2025 Act as amended by the Finance Act
 *    2026: "the difference between the cost of acquisition and the value of
 *    consideration so received" is a capital gain, in the year the company
 *    buys the shares back. For a shareholder who is not a promoter that is an
 *    ordinary sale: s196 (old 111A) at 20% held 12 months or less, s198 (old
 *    112A) at 12.5% above ₹1,25,000 held longer.
 *
 * Sources, read 02-12-2026: incometaxindia.gov.in/w/section-69-127 (the
 * section's text); taxguru.in "Buy-back of shares: taxability under Income-tax
 * Act 2025" (the dates of each regime and the 2024-26 dividend-and-loss
 * treatment); taxmann.com on Wipro's buyback (s198 with the ₹1,25,000
 * exemption and s196 for non-promoters); Business Today 03-09-2026 ("changed
 * the rules three times in 18 months"). Not modelled: the additional tax on a
 * promoter (s69(2)), which the screen names.
 */
export const BUYBACK_AS_DIVIDEND_FROM: IsoDate = "2024-10-01";
export const BUYBACK_AS_GAINS_FROM: IsoDate = "2026-04-01";

export type BuybackTreatment = "exempt" | "dividend-and-loss" | "capital-gain";

/** How a buyback on `date` is taxed in the shareholder's hands. */
export function buybackTreatment(date: IsoDate): BuybackTreatment {
  if (date >= BUYBACK_AS_GAINS_FROM) return "capital-gain";
  if (date >= BUYBACK_AS_DIVIDEND_FROM) return "dividend-and-loss";
  return "exempt";
}

/**
 * WEALTH-14 · Listed equity bought before 1 February 2018 is grandfathered
 * (s112A with s55(2)(ac)): its cost is the higher of what was paid and the
 * lower of its fair market value on 31 January 2018 and the sale proceeds. It
 * was taxed on the whole gain since purchase — 1,000 shares bought at ₹100,
 * worth ₹250 on that day and sold at ₹300, were ₹2,00,000 of 112A gain instead
 * of ₹50,000, inside the exemption.
 */
export const GRANDFATHERED_BEFORE = "2018-02-01";
const GRANDFATHERING_DATE = "2018-01-31";

/**
 * The 31 January 2018 value of `parcelUnits` as they stood when sold, or null
 * when the figure the law names is not recorded — the app never guesses one.
 *
 * WEALTH-40 · Finance Act 2018, s55(2)(ac) Explanation (a) (source and
 * wording at `setGrandfatheredPrice`): for a listed share or unit it is the
 * **highest** price quoted on the exchange on 31-01-2018, or on the trading
 * day before when it did not trade that day; for a unit not listed, its NAV
 * that day. The price history keeps one price a day — for a share the close,
 * which understates the high and overstates the 112A gain — so a share's
 * value is read only from the instrument's own "highest price on 31-01-2018"
 * (`gf_price`). A fund's price history is its NAV, which is the figure the law
 * uses, so a fund with no `gf_price` still reads the NAV stored for that day.
 *
 * `gf_price` is as quoted that day. A sale's parcel is in the units of its
 * sale date: a split after that day and on or before the sale already
 * multiplied them, so the price is divided by it; a bonus never changes the
 * original lot's units, so it is not. The price history (fund fallback) is
 * instead divided by every later split or bonus (R28.2), so that one is
 * multiplied back by each split after the sale and by each bonus since.
 */
export function grandfatheredValue(db: DB, instrumentId: string, soldOn: IsoDate, parcelUnits: number): Paise | null {
  const inst = queryOne<{ kind: string; gf_price: number | null; gf_price_date: IsoDate | null }>(
    db, `SELECT kind, gf_price, gf_price_date FROM instruments WHERE id = ?`, instrumentId,
  );
  if (!inst) return null;
  const events = queryAll<{ date: IsoDate; kind: string; ratio: number }>(
    db,
    `SELECT DISTINCT e.date, e.kind, e.ratio
       FROM holding_events e JOIN holdings h ON h.id = e.holding_id
      WHERE h.instrument_id = ? AND e.kind IN ('split','bonus') AND e.date > ?`,
    instrumentId, inst.gf_price_date ?? GRANDFATHERING_DATE,
  );
  if (inst.gf_price !== null) {
    let divisor = 1;
    for (const e of events) {
      if (e.kind === "split" && e.date <= soldOn) divisor *= e.ratio;
    }
    return valueOf(parcelUnits, Math.round(inst.gf_price / divisor)) as Paise;
  }
  if (inst.kind !== "mutual-fund") return null;
  const row = queryOne<{ price: number }>(
    db, `SELECT price FROM prices WHERE instrument_id = ? AND as_of = ?`, instrumentId, GRANDFATHERING_DATE,
  );
  if (!row) return null;
  let factor = 1;
  for (const e of events) {
    if (e.kind === "bonus" || e.date > soldOn) factor *= e.ratio;
  }
  return valueOf(parcelUnits, Math.round(row.price * factor)) as Paise;
}

/**
 * WEALTH-40 · Why a pre-2018 parcel of this instrument could not be placed,
 * naming the field to fill in. A share with a price stored for 31-01-2018 is
 * told that it was not used: it is most likely the close.
 */
export function grandfatheringMissingReason(db: DB, instrumentId: string): string {
  const inst = queryOne<{ kind: string }>(db, `SELECT kind FROM instruments WHERE id = ?`, instrumentId);
  if (inst?.kind === "mutual-fund") {
    return "bought before 1 February 2018, so its cost is the higher of what was paid and its NAV on " +
      "31-01-2018 — enter that NAV on the holding and it will be placed";
  }
  const stored = queryOne<{ n: number }>(
    db, `SELECT COUNT(*) AS n FROM prices WHERE instrument_id = ? AND as_of = ?`, instrumentId, GRANDFATHERING_DATE,
  )!.n > 0;
  return "bought before 1 February 2018, so its cost is the higher of what was paid and the highest price " +
    "quoted on 31-01-2018 (or on the trading day before, if it did not trade that day) — enter that on the " +
    "holding as \"Highest price on 31-01-2018\" and it will be placed" +
    (stored ? ". The price stored for that day is not used: it is usually the close, not the day's high" : "");
}

/**
 * Sort one financial year's realised gains into the buckets the Act taxes
 * differently.
 *
 * `memberId` scopes this to that member's own holdings — the accounts they
 * are named holder of. A member's tax estimate must not be built from another
 * member's holdings, and a household figure would be meaningless anyway since
 * gains are assessed on the person who owns the asset.
 */
export function gainsBucketsForYear(db: DB, fy: number, memberId: string): GainsBuckets {
  const periods = assertKnownGainsYear(fy);
  const { from, to } = fiscalYearRange(fy);
  const sales = queryAll<{
    date: IsoDate; realised_gain: number | null; detail_json: string | null;
    instrument_id: string; instrument: string; asset_class: string | null; region: string | null; currency: string;
    kind: string; listed: number | null; holder: string | null; amount: number | null;
    sgb_origin: "issue" | "exchange" | null;
  }>(
    db,
    `SELECT e.date, e.realised_gain, e.detail_json, e.amount,
            h.instrument_id, i.name AS instrument, i.asset_class, i.region, i.currency, i.kind, i.listed,
            h.sgb_origin,
            a.holder_member_id AS holder
       FROM holding_events e
       JOIN holdings h ON h.id = e.holding_id
       JOIN instruments i ON i.id = h.instrument_id
       LEFT JOIN accounts a ON a.id = h.account_id
      WHERE e.kind = 'sale' AND e.date BETWEEN ? AND ?
      ORDER BY e.date`,
    from, to,
  );

  const out: GainsBuckets = {
    ...EMPTY, unclassifiedReasons: [], exemptReasons: [], buybacks: [],
    byPeriod: periods.map((p) => ({
      from: p.from, equityLong: 0 as Paise, equityShort: 0 as Paise, otherLong: 0 as Paise,
    })),
  };

  /*
   * WEALTH-7 · Whose gain it is follows the account's holder, not who can see
   * it. This used to skip only *private* accounts, so a sale in Priya's
   * household-visible demat was in Priya's estimate and in Ravi's too — the
   * household's gain taxed twice across the two, and Ravi's figure built from
   * an asset he does not own. Visibility is about who may look; income tax is
   * assessed on the owner.
   *
   * An account with no holder named is the one case that cannot be decided.
   * With a single member it is theirs; otherwise it is reported as a gain
   * that could not be placed, like every other thing this refuses to guess —
   * naming the holder on the account resolves it.
   */
  const soleMember = fullMemberCount(db) <= 1;

  for (const sale of sales) {
    if (sale.holder !== null && sale.holder !== memberId) continue;
    if (sale.holder === null && !soleMember) {
      const gain = (sale.realised_gain ?? 0) as Paise;
      if (gain !== 0) {
        out.unclassified = (out.unclassified + gain) as Paise;
        out.unclassifiedReasons.push({
          instrument: sale.instrument, gain,
          reason: "the account it was held in names no holder, so whose gain it is cannot be told — name the holder on the account",
        });
      }
      continue;
    }

    let parcels: {
      tradeDate?: IsoDate; units?: number; cost: number; proceeds: number; holdingPeriodDays: number;
    }[] = [];
    let buyback = false;
    try {
      const detail = sale.detail_json ? JSON.parse(sale.detail_json) : {};
      parcels = detail.parcels ?? [];
      buyback = detail.buyback === true;
    } catch {
      parcels = [];
    }

    /*
     * BUDGET26-2 · A sale marked a buyback is taxed by the regime of its date
     * (see `buybackTreatment`). From 1 April 2026 it is a sale like any other
     * and goes through the parcels below unchanged.
     */
    const treatment = buyback ? buybackTreatment(sale.date) : null;
    if (treatment) {
      out.buybacks!.push({
        instrument: sale.instrument, date: sale.date, proceeds: (sale.amount ?? 0) as Paise, treatment,
      });
    }
    if (treatment === "exempt") {
      const gain = (sale.realised_gain ?? 0) as Paise;
      out.exempt = (out.exempt! + gain) as Paise;
      out.exemptReasons!.push({
        instrument: sale.instrument, gain,
        reason: "a buyback before 1 October 2024: the company paid the tax, and the shareholder's gain was exempt (s10(34A))",
      });
      continue;
    }
    // From 1 October 2024 to 31 March 2026: the money is a dividend, the cost a loss.
    const dividendWindow = treatment === "dividend-and-loss";
    if (dividendWindow) {
      out.buybackDividend = (out.buybackDividend! + (sale.amount ?? 0)) as Paise;
    }

    const cls = (sale.asset_class ?? null) as AssetClass | null;

    if (parcels.length === 0) {
      /*
       * ENGINE-nit · A 2024-26 buyback with no lots: its whole proceeds are
       * already the deemed dividend above, so its realised gain (proceeds less
       * cost) listed again as unclassified counted the proceeds twice. Under
       * that regime the sale consideration is nil and the cost is a capital
       * loss; only which kind of loss is unknown.
       */
      const gain = (dividendWindow
        ? -Math.max(0, (sale.amount ?? 0) - (sale.realised_gain ?? 0))
        : (sale.realised_gain ?? 0)) as Paise;
      if (gain !== 0) {
        out.unclassified = (out.unclassified + gain) as Paise;
        out.unclassifiedReasons.push({
          instrument: sale.instrument, gain,
          reason: dividendWindow
            ? "this buyback's cost is a capital loss (what it paid is the dividend), but the lots behind it were not recorded, so whether the loss is short- or long-term is unknown"
            : "the lots behind this sale were not recorded, so its holding period is unknown",
        });
      }
      continue;
    }

    /*
     * TAX-FY25-1 · The rules are the sale date's, not the year's. A sale in
     * 2024-25 before 23 July 2024 had its own rates and holding periods, and
     * taking the newest year's for it taxed a ₹1,00,000 short-term equity
     * gain at 20% instead of 15%.
     */
    const period = gainsPeriodOn(sale.date);
    const rules = period.rules;
    const slot = out.byPeriod!.find((p) => p.from === period.from)!;
    const place = (head: "equityLong" | "equityShort" | "otherLong", gain: Paise): void => {
      out[head] = (out[head] + gain) as Paise;
      slot[head] = (slot[head] + gain) as Paise;
    };

    for (const parcel of parcels) {
      // BUDGET26-2 · A 2024-26 buyback's sale consideration is nil: what was received is a dividend.
      const proceeds = dividendWindow ? 0 : parcel.proceeds;
      let gain = (proceeds - parcel.cost) as Paise;
      if (gain === 0) continue;

      /*
       * BUDGET26-1 · A holding marked as a Sovereign Gold Bond is decided by
       * how it was bought and when it was redeemed, before its asset class is
       * looked at: the bond is the same whatever class it was filed under.
       */
      if (sale.sgb_origin !== null) {
        const acquired = acquiredOn(parcel, sale.date);
        const matured = sgbMatured(acquired, sale.date);
        if (matured && (sale.sgb_origin === "issue" || sale.date < SGB_RULE_FROM)) {
          out.exempt = (out.exempt! + gain) as Paise;
          out.exemptReasons!.push({
            instrument: sale.instrument, gain,
            reason: sale.sgb_origin === "issue"
              ? "a Sovereign Gold Bond bought at issue and redeemed at maturity is exempt"
              : "a Sovereign Gold Bond redeemed at maturity before 1 April 2026 was exempt for any individual",
          });
          continue;
        }
        // Bought on the exchange, or redeemed early: a listed security, 12 months.
        if (heldMoreThanMonths(acquired, sale.date, LONG_TERM_MONTHS.equity)) {
          if (rules.otherLongIndexed) {
            out.unclassified = (out.unclassified + gain) as Paise;
            out.unclassifiedReasons.push({
              instrument: sale.instrument, gain,
              reason: "a Sovereign Gold Bond sold before 23 July 2024 and held long falls under the s112 " +
                "rules before that date — not computed here",
            });
          } else {
            place("otherLong", gain);
          }
        } else {
          out.slabRated = (out.slabRated + gain) as Paise;
        }
        continue;
      }

      /*
       * TAX-65 · A unit of a business trust — a REIT or an InvIT — sold with
       * securities transaction tax is in s111A and s112A with listed equity:
       * "an equity share in a company or a unit of an equity oriented fund or
       * a unit of a business trust", STT paid on the transfer (s111A(1),
       * s112A(1)(b)); likewise s196 and s198 of the 2025 Act from tax year
       * 2026-27 [verified 19-12-2026, incometaxindia.gov.in/w/section-111a-22,
       * /section-112a-62, /section-196-78 and /section-198-78, stored copies].
       * The ₹1.25 lakh exemption is shared with shares and equity funds. It is
       * a listed security other than a share, so long-term after 12 months
       * from 23 July 2024, when "(other than a unit)" left s2(42A)'s first
       * proviso, and after 36 months before (Finance (No. 2) Bill 2024, s3(b),
       * egazette.gov.in, read 19-12-2026): the `listedUnit` periods. Its asset
       * class (property or infrastructure) does not change that, so it is
       * placed before the class is looked at. A unit recorded as not listed
       * sold off the exchange pays no STT and takes the s112 path below; and a
       * unit bought before 1 February 2018 is grandfathered as a share is,
       * s55(2)(ac) naming business-trust units too [unverified this session].
       */
      /*
       * RECENT-70 (weekly 23-12-2026) · And only one sold in India: STT is
       * paid on an Indian exchange, never on a foreign one, so a US-listed
       * REIT entered under this kind is where a US share is (WEALTH-13,
       * `foreign` below) — slab-rated up to 24 months, then s112 with no
       * ₹1.25 lakh exemption. It was filed under s111A/s112A: a ₹16,00,000
       * gain on one held 15 months read as s112A, ₹1,84,375 of tax, against
       * slab rates on the whole of it.
       */
      const foreignUnit = sale.region === "international"
        || (sale.region === null && sale.currency !== "INR");
      if (sale.kind === "business-trust" && sale.listed !== 0 && !foreignUnit) {
        const acquired = acquiredOn(parcel, sale.date);
        if (heldMoreThanMonths(acquired, sale.date, rules.longTermMonths.listedUnit)) {
          if (acquired < GRANDFATHERED_BEFORE) {
            const fmv = parcel.units === undefined
              ? null
              : grandfatheredValue(db, sale.instrument_id, sale.date, parcel.units);
            if (fmv === null) {
              out.unclassified = (out.unclassified + gain) as Paise;
              out.unclassifiedReasons.push({
                instrument: sale.instrument, gain,
                reason: grandfatheringMissingReason(db, sale.instrument_id),
              });
              continue;
            }
            const cost = Math.max(parcel.cost, Math.min(fmv, proceeds));
            gain = (proceeds - cost) as Paise;
          }
          place("equityLong", gain);
        } else {
          place("equityShort", gain);
        }
        continue;
      }

      if (cls === null || cls === "hybrid" || cls === "other") {
        out.unclassified = (out.unclassified + gain) as Paise;
        out.unclassifiedReasons.push({
          instrument: sale.instrument, gain,
          reason: cls === "hybrid"
            ? "a hybrid fund is taxed on its equity ratio, which this app does not track"
            : "this instrument has no asset class set",
        });
        continue;
      }

      /*
       * WEALTH-13 · 111A and 112A are for equity listed in India, sold with
       * STT paid. A US share is neither: it is long-term only after 24
       * months, then s112 at 12.5% with no ₹1.25 lakh exemption, and
       * slab-rated before that — the gold and property path below. It was
       * filed as 112A because its class is "equity", though the instrument
       * itself says it is international. An instrument with no region is
       * judged by its currency, the way `classifyInstrument` seeds one.
       */
      const foreign = sale.region === "international"
        || (sale.region === null && sale.currency !== "INR");

      /*
       * ENG-15 · A share not listed on a recognised stock exchange is not
       * listed equity either: no s111A, no s112A and no ₹1.25 lakh exemption.
       * It is long-term after 24 months (s2(42A)), then s112 — 12.5% without
       * indexation from 23 July 2024, 20% with it before (reported, not
       * computed) — and slab-rated before that: the property path below. Only
       * a share recorded as not listed (0) goes there; one never recorded
       * stays listed, which every stock row before this was.
       */
      const unlistedShare = sale.kind === "equity" && sale.listed === 0;

      if (cls === "equity" && !foreign && !unlistedShare) {
        const acquired = acquiredOn(parcel, sale.date);
        if (heldMoreThanMonths(acquired, sale.date, rules.longTermMonths.listedEquity)) {
          if (acquired < GRANDFATHERED_BEFORE) {
            const fmv = parcel.units === undefined
              ? null
              : grandfatheredValue(db, sale.instrument_id, sale.date, parcel.units);
            if (fmv === null) {
              out.unclassified = (out.unclassified + gain) as Paise;
              out.unclassifiedReasons.push({
                instrument: sale.instrument, gain,
                reason: grandfatheringMissingReason(db, sale.instrument_id),
              });
              continue;
            }
            // s55(2)(ac): the higher of the cost and the lower of FMV and proceeds.
            const cost = Math.max(parcel.cost, Math.min(fmv, proceeds));
            gain = (proceeds - cost) as Paise;
          }
          place("equityLong", gain);
        } else {
          place("equityShort", gain);
        }
        continue;
      }

      /*
       * DEBUG-TAX-3 · An ETF priced in rupees is a unit listed in India, and
       * since 23 July 2024 every listed security, units included, is long-term
       * after 12 months (s2(42A)). Gold and international ETFs were filed with
       * physical gold at 24 months — a gold ETF held 18 months and sold in
       * 2025-26 was slab-rated instead of 12.5% under s112.
       *
       * TAX-FY25-1 · Before 23 July 2024 a listed unit, any fund unit and gold
       * needed more than 36 months; property and unlisted shares 24.
       */
      const acquired = acquiredOn(parcel, sale.date);
      const listedUnit = sale.kind === "etf" && sale.currency === "INR";
      const fundUnit = sale.kind === "mutual-fund" || listedUnit;
      const anyUnit = sale.kind === "mutual-fund" || sale.kind === "etf";
      const longAfter = listedUnit
        ? rules.longTermMonths.listedUnit
        : (anyUnit || cls === "gold" || cls === "debt")
          ? rules.longTermMonths.fundOrGold
          : rules.longTermMonths.other;

      /*
       * TAX-FY25-1 · Held long and sold before 23 July 2024, s112 was 20% on
       * a cost indexed by the cost inflation index. This app does not model
       * the index and will not invent one, so the gain is reported as not
       * computed, like everything else this refuses to guess.
       */
      const otherLong = (g: Paise): void => {
        if (!rules.otherLongIndexed) {
          place("otherLong", g);
          return;
        }
        out.unclassified = (out.unclassified + g) as Paise;
        out.unclassifiedReasons.push({
          instrument: sale.instrument, gain: g,
          reason: `sold before 23 July 2024 and held long, so s112 taxes it at ${rules.otherLongBp / 100}% ` +
            "with indexation — not computed here, because this app does not model the cost inflation index",
        });
      };

      /*
       * BONDS-1 · A bond listed on an exchange is a listed security: long-term
       * after 12 months (s2(42A)), then s112 at 12.5% with no indexation, and
       * slab-rated before that. Since 23 July 2024 s50AA catches unlisted bonds
       * and debentures whatever the holding period, so an unlisted one is
       * slab-rated always — and so is one whose listing nobody has recorded,
       * because guessing "listed" would understate the tax.
       */
      if (sale.kind === "bond" && (cls === "debt" || cls === "cash")) {
        if (sale.listed === 1 && heldMoreThanMonths(acquired, sale.date, LONG_TERM_MONTHS.equity)) {
          /*
           * Placed by the sale date's period, like every other s112 gain. Held
           * long and sold before 23 July 2024, the pre-Budget s112 rules apply,
           * which this does not compute, so it is reported, not taxed.
           */
          if (rules.otherLongIndexed) {
            out.unclassified = (out.unclassified + gain) as Paise;
            out.unclassifiedReasons.push({
              instrument: sale.instrument, gain,
              reason: "a listed bond sold before 23 July 2024 and held long falls under the s112 rules " +
                "before that date — not computed here",
            });
          } else {
            place("otherLong", gain);
          }
        } else {
          out.slabRated = (out.slabRated + gain) as Paise;
        }
        continue;
      }

      if (cls === "debt" || cls === "cash") {
        /*
         * s50AA: specified mutual fund units bought on or after 1 April 2023
         * are always slab-rated (a bond is decided above).
         *
         * DEBUG-TAX-3 · Fund units bought before 1 April 2023 are outside
         * s50AA: long-term after 24 months (12 for a listed ETF), then s112.
         * Every debt sale used to be slab-rated, which taxed a 2021 debt fund
         * sold in 2025-26 at up to 30% instead of 12.5%. Parcels carry their
         * trade date, so the split is known.
         */
        if (cls === "debt" && fundUnit && acquired < SPECIFIED_FUND_FROM
            && heldMoreThanMonths(acquired, sale.date, longAfter)) {
          otherLong(gain);
        } else {
          out.slabRated = (out.slabRated + gain) as Paise;
        }
        continue;
      }

      /*
       * Before AY 2026-27 a "specified mutual fund" was any fund with no more
       * than 35% in Indian equity — gold and international ETFs and funds
       * included — so units of one bought from 1 April 2023 and sold before
       * 1 April 2025 were slab-rated however long they were held. Finance
       * (No. 2) Act 2024 narrowed it to funds over 65% in debt.
       */
      if (fundUnit && acquired >= SPECIFIED_FUND_FROM && sale.date < SPECIFIED_FUND_NARROWED_ON) {
        out.slabRated = (out.slabRated + gain) as Paise;
        continue;
      }

      // gold, real-estate, foreign and unlisted equity: 24 months (12 for a listed unit), then 12.5%.
      if (heldMoreThanMonths(acquired, sale.date, longAfter)) {
        otherLong(gain);
      } else {
        out.slabRated = (out.slabRated + gain) as Paise;
      }
    }
  }

  return out;
}

export interface GainsTax {
  fy: number;
  buckets: GainsBuckets;
  /** Exemption actually used, which is capped by the gain itself. */
  exemptionUsed: Paise;
  equityLongTax: Paise;
  equityShortTax: Paise;
  otherLongTax: Paise;
  /** Tax at special rates. Slab-rated gains are not here — they join income. */
  specialRateTax: Paise;
  /** What must be added to ordinary income before the slabs are applied. */
  addToSlabIncome: Paise;
  /**
   * The gains and rates behind `specialRateTax`, for the income tax estimate.
   * The figures above are tax on the gains standing alone; the estimate
   * recomputes them against the person's other income, because the unused
   * basic exemption, the 87A ceiling and the surcharge band all depend on it.
   */
  special?: SpecialRateGains;
  /**
   * Each rules period's gains with the rules that taxed them — one period in
   * most years, two in 2024-25 — so a screen can name the rates it used.
   */
  byPeriod: (PeriodGains & { rules: GainsTaxRules })[];
  /**
   * LOSSES-1 · This year's own capital losses, from the heads that came out
   * below zero: short-term (111A and slab-rated) and long-term (112A and 112).
   * The figures above floor each head at zero; the estimate sets these
   * against the other heads (`tax-losses.ts`).
   */
  currentLosses: { stcl: Paise; ltcl: Paise };
  /** LOSSES-1 · Slab-rated short-term gains, floored at zero: the part of `addToSlabIncome` a loss can reduce. */
  slabRatedGain: Paise;
}

type Head = "equityLong" | "equityShort" | "otherLong";
interface Tranche { gain: number; bp: number }

/**
 * One head's gains across the year's periods, with a loss in one period set
 * against a gain in another — the same head, so the same set-off rules — and
 * the year's total floored at zero. The loss goes against the highest rate
 * first: the Act fixes no order, and this is the one that is the person's best.
 */
function netted(tranches: Tranche[]): Tranche[] {
  const loss = tranches.reduce((sum, t) => sum + Math.min(0, t.gain), 0);
  const out = tranches.map((t) => ({ gain: Math.max(0, t.gain), bp: t.bp }));
  takeHighestRateFirst(out, -loss);
  return out;
}

/** Takes up to `amount` off the tranches, highest rate first; returns what it took. */
function takeHighestRateFirst(tranches: Tranche[], amount: number): number {
  let left = amount;
  for (const t of [...tranches].sort((a, b) => b.bp - a.bp)) {
    const used = Math.min(left, t.gain);
    t.gain -= used;
    left -= used;
  }
  return amount - left;
}

const taxOn = (tranches: Tranche[]): Paise =>
  Math.round(tranches.reduce((sum, t) => sum + t.gain * t.bp, 0) / 10_000) as Paise;

const total = (tranches: Tranche[]): Paise => tranches.reduce((sum, t) => sum + t.gain, 0) as Paise;

export function taxOnGains(fy: number, buckets: GainsBuckets): GainsTax {
  const periods = assertKnownGainsYear(fy);

  /*
   * TAX-FY25-1 · Which period each gain fell in. A year with one period needs
   * no split; a year with two cannot be taxed without one, and is refused
   * rather than given either side's rates for the whole of it.
   */
  const given = buckets.byPeriod;
  if (!given && periods.length > 1) {
    throw new Refusal(
      `${fyLabel(fy)} has different rates on either side of ${periods[1]!.from}, ` +
      "so its gains have to be split by the date of each sale.",
    );
  }
  for (const g of given ?? []) {
    if (!periods.some((p) => p.from === g.from)) {
      throw new Refusal(`No capital gains rates of ${fyLabel(fy)} begin on ${g.from}.`);
    }
  }
  const byPeriod = periods.map((p) => {
    const g = given
      ? given.find((x) => x.from === p.from)
      : { equityLong: buckets.equityLong, equityShort: buckets.equityShort, otherLong: buckets.otherLong };
    return {
      from: p.from, rules: p.rules,
      equityLong: (g?.equityLong ?? 0) as Paise,
      equityShort: (g?.equityShort ?? 0) as Paise,
      otherLong: (g?.otherLong ?? 0) as Paise,
    };
  });
  for (const p of byPeriod) {
    if (p.rules.otherLongIndexed && p.otherLong !== 0) {
      throw new Refusal(
        `s112 gains on sales from ${p.from} are taxed at ${p.rules.otherLongBp / 100}% with indexation, ` +
        "which this app does not compute.",
      );
    }
  }

  const tranches = (head: Head, bp: "equityLongBp" | "equityShortBp" | "otherLongBp"): Tranche[] =>
    netted(byPeriod.map((p) => ({ gain: p[head], bp: p.rules[bp] })));

  /*
   * A loss in one bucket does not reduce another here: each head is floored
   * at zero and its loss is reported in `currentLosses`. LOSSES-1 · The
   * estimate sets those against the other heads, as s108(2) allows (a
   * short-term loss against any gain, a long-term one only against long-term
   * gains), because which head a loss comes off depends on the rest of the
   * person's income.
   */
  const equityLong = tranches("equityLong", "equityLongBp");
  const equityShort = tranches("equityShort", "equityShortBp");
  const otherLong = tranches("otherLong", "otherLongBp");

  const equityLongGain = total(equityLong);
  // The exemption is one amount for the whole year, on either side of a split.
  const exemption = periods[periods.length - 1]!.rules.equityLongExemption;
  const exemptionUsed = takeHighestRateFirst(equityLong, exemption) as Paise;

  const equityLongTax = taxOn(equityLong);
  const equityShortTax = taxOn(equityShort);
  const otherLongTax = taxOn(otherLong);

  /*
   * The estimate takes one rate per section. A year with two periods cannot
   * be put that way, so it gets none — and the estimate does not cover 2024-25
   * in any case, since its slabs are not in this app.
   */
  const only = periods.length === 1 ? periods[0]!.rules : null;

  // LOSSES-1 · A head whose year nets below zero is a loss of its term.
  const net = (head: Head): number => byPeriod.reduce((sum, p) => sum + p[head], 0);
  const lossOf = (n: number): number => Math.max(0, -n);
  const currentLosses = {
    stcl: (lossOf(net("equityShort")) + lossOf(buckets.slabRated)) as Paise,
    ltcl: (lossOf(net("equityLong")) + lossOf(net("otherLong"))) as Paise,
  };

  return {
    fy, buckets, exemptionUsed,
    equityLongTax, equityShortTax, otherLongTax,
    specialRateTax: (equityLongTax + equityShortTax + otherLongTax) as Paise,
    // BUDGET26-2 · A 2024-26 buyback's deemed dividend is slab income too.
    addToSlabIncome: (Math.max(0, buckets.slabRated) + (buckets.buybackDividend ?? 0)) as Paise,
    ...(only ? {
      special: {
        s111a: total(equityShort), s111aBp: only.equityShortBp,
        s112a: equityLongGain, s112aBp: only.equityLongBp, s112aExemption: only.equityLongExemption,
        s112: total(otherLong), s112Bp: only.otherLongBp,
      },
    } : {}),
    byPeriod,
    currentLosses,
    slabRatedGain: Math.max(0, buckets.slabRated) as Paise,
  };
}

/** Convenience: everything for one member and year in one call. */
export function capitalGainsTaxFor(db: DB, fy: number, memberId: string): GainsTax {
  return taxOnGains(fy, gainsBucketsForYear(db, fy, memberId));
}
