/**
 * LOSSES-1 · Capital losses brought forward into a tax year: what the member
 * entered, and what the app can work out from its own earlier years.
 *
 * ## Two sources, one figure per year of origin
 *
 * The figure that counts is the one on the last return (its Schedule CFL),
 * which the member types in per year the loss arose. Where they have not, the
 * app works it out from the sales it recorded in each earlier year it has
 * capital-gains rules for (2024-25 on): that year's losses, less what its own
 * gains absorbed, carried on until used or eight years old. A year entered by
 * hand replaces the app's figure for that year, never adds to it.
 *
 * The app's chain assumes nothing was brought into those earlier years
 * beyond what it worked out itself, sets off in a fixed order (highest rate
 * first, `DEFAULT_ORDER`) because it does not carry every earlier year's
 * slabs, and assumes each loss year's return was filed by its due date, which
 * the Act requires for a loss to be carried. A year it cannot work out (a
 * gain it cannot place, rules it does not have) ends the chain there: what
 * came before is dropped rather than carried past a year whose gains might
 * have absorbed it, so the app's figure can only be low, never high.
 */

import type { DB } from "../db/db.ts";
import { execute, queryAll } from "../db/db.ts";
import type { Paise } from "../core/money.ts";
import { nowIST } from "../core/dates.ts";
import { Refusal } from "../core/refusal.ts";
import { GAINS_RULES, capitalGainsTaxFor, type GainsTax } from "./capital-gains-tax.ts";
import {
  CARRY_FORWARD_YEARS, DEFAULT_ORDER, carriedInto, inTime, setOff, type HeadGains, type LossPool,
} from "./tax-losses.ts";

/** Losses brought into `fy`, as the member entered them, oldest first. */
export function listLossEntries(db: DB, memberId: string, fy: number): LossPool[] {
  return queryAll<{ origin_fy: number; stcl: number; ltcl: number }>(
    db,
    `SELECT origin_fy, stcl, ltcl FROM tax_loss_carry_forward WHERE member_id = ? AND fy = ? ORDER BY origin_fy`,
    memberId, fy,
  ).map((r) => ({ originFy: r.origin_fy, stcl: r.stcl, ltcl: r.ltcl }));
}

/**
 * The member's own figure for the loss from `originFy` brought into `fy`.
 * Zero for both is kept: it says "nothing from that year", overriding the
 * app's figure.
 */
export function saveLossEntry(
  db: DB, memberId: string, fy: number, originFy: number, stcl: Paise, ltcl: Paise,
): void {
  if (!Number.isInteger(originFy) || originFy >= fy) {
    throw new Refusal("A loss brought forward has to come from an earlier tax year.");
  }
  if (fy - originFy > CARRY_FORWARD_YEARS) {
    throw new Refusal(`A capital loss is carried for at most ${CARRY_FORWARD_YEARS} tax years, so one from ${originFy}-${String((originFy + 1) % 100).padStart(2, "0")} can no longer be set off.`);
  }
  if (stcl < 0 || ltcl < 0) throw new Refusal("A loss is entered as a positive amount.");
  execute(
    db,
    `INSERT INTO tax_loss_carry_forward (member_id, fy, origin_fy, stcl, ltcl, updated_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(member_id, fy, origin_fy) DO UPDATE SET
       stcl = excluded.stcl, ltcl = excluded.ltcl, updated_at = excluded.updated_at`,
    memberId, fy, originFy, stcl, ltcl, nowIST(),
  );
}

/** Takes the member's figure off, so the app's own (if any) is used again. */
export function deleteLossEntry(db: DB, memberId: string, fy: number, originFy: number): void {
  execute(
    db, `DELETE FROM tax_loss_carry_forward WHERE member_id = ? AND fy = ? AND origin_fy = ?`,
    memberId, fy, originFy,
  );
}

/** Each head's gain for the year, floored at zero, whether or not the year is split by sale date. */
function headsOf(g: GainsTax): HeadGains {
  const sum = (head: "equityLong" | "equityShort" | "otherLong") =>
    Math.max(0, g.byPeriod.reduce((t, p) => t + p[head], 0));
  return { slab: g.slabRatedGain, s111a: sum("equityShort"), s112: sum("otherLong"), s112a: sum("equityLong") };
}

export interface DerivedLosses {
  pools: LossPool[];
  /** Years the chain could not work out, with why. */
  notes: string[];
}

/** What the app's own records carry into `fy`, by the year each loss arose. */
export function derivedBroughtForward(db: DB, memberId: string, fy: number): DerivedLosses {
  const first = Math.max(Math.min(...Object.keys(GAINS_RULES).map(Number)), fy - CARRY_FORWARD_YEARS);
  const notes: string[] = [];
  let carried: LossPool[] = [];
  for (let y = first; y < fy; y++) {
    let g: GainsTax;
    try {
      g = capitalGainsTaxFor(db, y, memberId);
    } catch (err) {
      if (!(err instanceof Refusal)) throw err;
      notes.push(`${y}-${String((y + 1) % 100).padStart(2, "0")}: ${err.message}`);
      carried = [];
      continue;
    }
    const r = setOff(y, headsOf(g), g.currentLosses, carried, DEFAULT_ORDER);
    carried = carriedInto(y + 1, r.left);
    if (g.buckets.unclassified !== 0 && carried.length > 0) {
      // A gain it could not place may have absorbed any of it.
      notes.push(`${y}-${String((y + 1) % 100).padStart(2, "0")} has gains the app could not place, so no loss is carried past it.`);
      carried = [];
    }
  }
  return { pools: inTime(fy, carried), notes };
}

export interface BroughtForward {
  /** What the estimate uses: the member's figure where given, the app's otherwise. */
  pools: LossPool[];
  entered: LossPool[];
  derived: LossPool[];
  notes: string[];
}

export function broughtForwardFor(db: DB, memberId: string, fy: number): BroughtForward {
  const entered = inTime(fy, listLossEntries(db, memberId, fy));
  const { pools: derived, notes } = derivedBroughtForward(db, memberId, fy);
  const byHand = new Set(entered.map((p) => p.originFy));
  const pools = [...derived.filter((p) => !byHand.has(p.originFy)), ...entered]
    .filter((p) => p.stcl > 0 || p.ltcl > 0)
    .sort((a, b) => a.originFy - b.originFy);
  return { pools, entered, derived, notes };
}
