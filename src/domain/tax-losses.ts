/**
 * LOSSES-1 · Capital losses set off within the year and carried forward.
 *
 * Before this a year's capital-gains heads were each floored at zero: a
 * ₹2,00,000 short-term loss on shares did nothing for a ₹3,00,000 gain on a
 * gold ETF, and nothing was carried to the next year, so a year with losses
 * was overstated. The Act's rules, as read on incometaxindia.gov.in on
 * 03-12-2026:
 *
 *  - Within the year (s108(2) of the Income-tax Act, 2025, old s70(2)/(3),
 *    /w/section-108-103): a short-term capital loss is set off against the
 *    income from any other capital asset; a long-term capital loss only
 *    against the income from another long-term capital asset.
 *  - Carried forward (s111, old s74, /w/section-111-102): what is not set
 *    off goes to the following tax years, short-term against any capital
 *    gain and long-term against long-term gains only, for no more than eight
 *    tax years. The department's guide "Set off and carry forward of losses"
 *    (/w/set-off-and-carry-forward-of-losses) adds that the loss year's
 *    return must be filed by its due date for the loss to be carried, and
 *    that current-year losses go before brought-forward ones.
 *
 * ## Which gains a loss goes against
 *
 * The Act says what a loss may go against and not in what order. This tries
 * every order (24 for a short-term loss across slab-rated gains, 111A, 112 and
 * 112A; two for a long-term loss across 112 and 112A) and the estimate keeps
 * the one with the least tax, and of equal tax the one that leaves the most to
 * carry forward. So a short-term loss goes against a 30% slab-rated gain or a
 * 20% 111A gain before a 12.5% one, and against a 112A gain within its
 * ₹1,25,000 exemption only when nothing else is left. A long-term loss is set
 * off before a short-term one, since it has fewer places to go.
 *
 * Set-off is not optional: a loss is used against whatever eligible gain
 * there is, so how much is used never depends on the order, only which gains
 * it comes off.
 *
 * Pure arithmetic; the estimate (`tax.ts`) calls it and storage is in
 * `tax-losses-store.ts`.
 */

import type { Paise } from "../core/money.ts";

/** Where a loss can land: slab-rated short-term gains, 111A, 112 or 112A. */
export type GainHead = "slab" | "s111a" | "s112" | "s112a";

/** The positive gains of each head, before any loss. */
export interface HeadGains {
  slab: number;
  s111a: number;
  s112: number;
  s112a: number;
}

/** s111 · How many later tax years a loss may be carried into. */
export const CARRY_FORWARD_YEARS = 8;

/** One year's losses: the current year's (origin = the year itself) or one brought forward. */
export interface LossPool {
  /** The tax year the loss arose in (the year starting 1 April of this calendar year). */
  originFy: number;
  stcl: number;
  ltcl: number;
}

export interface SetOffLine {
  originFy: number;
  /** Whether it is this year's own loss or one brought forward. */
  current: boolean;
  kind: "stcl" | "ltcl";
  against: GainHead;
  amount: Paise;
}

export interface SetOffResult {
  gains: HeadGains;
  lines: SetOffLine[];
  /** What is left of every pool, this year's included, with nothing dropped yet. */
  left: LossPool[];
}

export interface SetOffOrder {
  st: readonly GainHead[];
  lt: readonly ("s112" | "s112a")[];
}

function permutations<T>(xs: readonly T[]): T[][] {
  if (xs.length <= 1) return [xs.slice()];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]));
}

/** Every order the Act allows: 24 for a short-term loss times 2 for a long-term one. */
export const ALL_ORDERS: readonly SetOffOrder[] = permutations<GainHead>(["slab", "s111a", "s112", "s112a"])
  .flatMap((st) => [
    { st, lt: ["s112", "s112a"] as const },
    { st, lt: ["s112a", "s112"] as const },
  ]);

/**
 * The order used where no estimate chooses one (the app's own earlier years,
 * whose slabs it may not carry): highest rate first, 112A last because of its
 * exemption.
 */
export const DEFAULT_ORDER: SetOffOrder = { st: ["slab", "s111a", "s112", "s112a"], lt: ["s112", "s112a"] };

/**
 * Sets `current` (this year's own losses) and then `broughtForward` (oldest
 * first) against `gains`, in `order`. Long-term before short-term within each
 * year, as a long-term loss has fewer places to go.
 */
export function setOff(
  fy: number, gains: HeadGains, current: { stcl: number; ltcl: number },
  broughtForward: readonly LossPool[], order: SetOffOrder = DEFAULT_ORDER,
): SetOffResult {
  const g: HeadGains = { ...gains };
  const lines: SetOffLine[] = [];
  const pools: LossPool[] = [
    { originFy: fy, stcl: Math.max(0, current.stcl), ltcl: Math.max(0, current.ltcl) },
    ...[...broughtForward].filter((p) => p.originFy < fy).sort((a, b) => a.originFy - b.originFy)
      .map((p) => ({ ...p, stcl: Math.max(0, p.stcl), ltcl: Math.max(0, p.ltcl) })),
  ];
  for (const pool of pools) {
    for (const kind of ["ltcl", "stcl"] as const) {
      const heads = kind === "ltcl" ? order.lt : order.st;
      for (const head of heads) {
        const used = Math.min(pool[kind], g[head]);
        if (used <= 0) continue;
        g[head] -= used;
        pool[kind] -= used;
        lines.push({ originFy: pool.originFy, current: pool.originFy === fy, kind, against: head, amount: used as Paise });
      }
    }
  }
  return { gains: g, lines, left: pools };
}

/**
 * What goes forward into the next year: every pool with something left whose
 * eight years have not run out by then.
 */
export function carriedInto(nextFy: number, left: readonly LossPool[]): LossPool[] {
  return left
    .filter((p) => (p.stcl > 0 || p.ltcl > 0) && nextFy - p.originFy <= CARRY_FORWARD_YEARS)
    .map((p) => ({ ...p }));
}

/** The last tax year a loss from `originFy` may be set off in. */
export function lastYearUsable(originFy: number): number {
  return originFy + CARRY_FORWARD_YEARS;
}

/** Brought-forward pools still in time for `fy`. */
export function inTime(fy: number, pools: readonly LossPool[]): LossPool[] {
  return pools.filter((p) => p.originFy < fy && fy - p.originFy <= CARRY_FORWARD_YEARS);
}
