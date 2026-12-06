/**
 * LEDGERS-1 · Gold jewellery: what each piece weighs, its karat, whose it is,
 * where it is kept and whether it is pledged, valued at the day's gold rate.
 *
 * ## Built on the portfolio, not beside it
 *
 * A piece is gold the household owns, and the portfolio already knows how to
 * hold gold: a commodity counts as gold in the allocation, a holding is valued
 * from dated prices, a sale books a realised gain on the capital gains
 * statement at the 24-month line for gold, and a private account hides all of
 * it. So each piece is its own instrument (a commodity, so gold) and its own
 * holding in a commodity account named for its owner, and one lot, bought on
 * the purchase date for what was paid. The unit is a gram of the piece's net
 * gold weight, so the lot's three decimals are milligrams, and the making
 * charges are the lot's fees: part of what it cost, which is what a sale's
 * gain is measured from. The `jewellery` row keeps what the portfolio has no
 * column for.
 *
 * One instrument per piece rather than one per karat: selling a piece is
 * selling that piece, and the portfolio sells a holding's oldest lots first.
 *
 * ## The gold rate
 *
 * Nothing in the app fetches an Indian gold rate. Prices come from AMFI (funds)
 * and Alpha Vantage (shares); SafeGold's rate arrives only with its monthly
 * statement. So the rate is the 24-carat rate per gram a member types, or,
 * when it is newer, the rate on the latest SafeGold statement (SafeGold sells
 * 24-carat gold; its rate is per milligram here, `import/safegold.ts`). The
 * screen says which it is and how old. A piece is worth its net weight at that
 * rate times karat/24, the definition of a karat; what a jeweller pays back
 * after deducting for wastage and making is less, and the page says so.
 *
 * ## Privacy
 *
 * The owner and the private flag are the account's, so `memberScope` hides a
 * private piece's account, holding, lots and instrument, and this row names
 * the account, so the export and the activity log drop it with them.
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import { nowIST, todayIST, isIsoDate, daysBetween, formatDate, type IsoDate } from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordPrice, recordSale,
  latestPrice, viewHolding,
} from "./assets.ts";
import { getAccount } from "./accounts.ts";
import { memberScope } from "./member-scope.ts";
import { SAFEGOLD_INSTRUMENT } from "../import/safegold.ts";

export const KARATS = [24, 22, 18, 14] as const;
export type Karat = (typeof KARATS)[number];

export const KEPT_PLACES = ["home", "locker", "pledged"] as const;
export type KeptPlace = (typeof KEPT_PLACES)[number];

export const KEPT_LABELS: Record<KeptPlace, string> = {
  home: "At home",
  locker: "In a bank locker",
  pledged: "Pledged for a loan",
};

/** A rate older than this many days is flagged. Jewellery is not traded daily. */
export const GOLD_RATE_STALE_DAYS = 7;

export interface Jewellery {
  id: string;
  account_id: string;
  holding_id: string;
  instrument_id: string;
  name: string;
  karat: Karat;
  gross_mg: number;
  net_mg: number;
  kept: KeptPlace;
  pledged_loan_id: string | null;
  making_charges: Paise;
  purchase_transaction_id: string | null;
  note: string | null;
  sold_on: IsoDate | null;
  created_at: string;
  created_by: string | null;
  deleted_at: string | null;
}

export interface GoldRate {
  /** Paise per gram of 24-carat gold. */
  rate: Paise;
  asOf: IsoDate;
  source: "typed" | "safegold";
  stale: boolean;
}

// ---------------------------------------------------------------------------
// The rate
// ---------------------------------------------------------------------------

/** Record the 24-carat rate per gram for a day, and revalue every piece at it. */
export function setGoldRate(db: DB, actor: Actor, input: { rate: Paise; asOf: IsoDate }): void {
  if (!Number.isSafeInteger(input.rate) || input.rate <= 0) {
    throw new Refusal("Enter the rate for a gram of 24-carat gold, above zero.");
  }
  // ₹10 lakh a gram is a slipped key, not a gold rate.
  if (input.rate > 100_000_000) throw new Refusal("That rate is more than ₹10,00,000 a gram. Check the figure.");
  if (!isIsoDate(input.asOf)) throw new Refusal("The rate needs a date.");
  if (input.asOf > todayIST()) throw new Refusal("A rate cannot be dated in the future.");
  transact(db, () => {
    const before = queryOne<{ rate_24k: number }>(db, `SELECT rate_24k FROM gold_rates WHERE as_of = ?`, input.asOf);
    execute(
      db,
      `INSERT INTO gold_rates (as_of, rate_24k, created_at, created_by) VALUES (?,?,?,?)
         ON CONFLICT(as_of) DO UPDATE SET rate_24k = excluded.rate_24k,
           created_at = excluded.created_at, created_by = excluded.created_by`,
      input.asOf, input.rate, nowIST(), actor.memberId,
    );
    appendEvent(db, actor, {
      entity: "gold-rate", entityId: input.asOf, action: "set",
      before: before ? { rate: before.rate_24k } : undefined,
      after: { rate: input.rate },
      summary: `Set the 24-carat gold rate for ${formatDate(input.asOf)} to ${formatPaise(input.rate)} a gram`,
    });
    // WEALTH-6 (06-12-2026) · The rate's own date gets its price too. Read as
    // of today alone, a rate typed for an earlier day than the newest wrote
    // nothing, and that day's net worth kept the price from before it.
    if (input.asOf < todayIST()) syncJewelleryPrices(db, input.asOf);
    syncJewelleryPrices(db);
  });
}

/**
 * The rate on `asOf`: the newest typed one, or the latest SafeGold statement
 * rate when that is newer. SafeGold counts only when the household can see it:
 * a statement in one member's private account is not everybody's rate.
 */
export function goldRate(db: DB, asOf: IsoDate = todayIST()): GoldRate | null {
  const typed = queryOne<{ as_of: string; rate_24k: number }>(
    db, `SELECT as_of, rate_24k FROM gold_rates WHERE as_of <= ? ORDER BY as_of DESC LIMIT 1`, asOf,
  );
  let fromSafeGold: { asOf: IsoDate; rate: Paise } | null = null;
  const safegold = queryOne<{ id: string }>(
    db, `SELECT id FROM instruments WHERE name = ? ORDER BY created_at LIMIT 1`, SAFEGOLD_INSTRUMENT,
  );
  if (safegold && !memberScope(db, null).instruments.has(safegold.id)) {
    const quote = latestPrice(db, safegold.id, asOf);
    // Micro-rupees a milligram, times 1,000 milligrams, over 10,000 micro-rupees a paisa.
    if (quote) fromSafeGold = { asOf: quote.asOf, rate: Math.round(quote.price / 10) as Paise };
  }
  const pick = fromSafeGold && (!typed || fromSafeGold.asOf > typed.as_of)
    ? { rate: fromSafeGold.rate, asOf: fromSafeGold.asOf, source: "safegold" as const }
    : typed ? { rate: typed.rate_24k as Paise, asOf: typed.as_of, source: "typed" as const } : null;
  if (!pick) return null;
  return { ...pick, stale: daysBetween(pick.asOf, asOf) > GOLD_RATE_STALE_DAYS };
}

/** Micro-rupees a gram of a piece of this karat, at a 24-carat rate in paise. */
export function pricePerGram(rate24k: Paise, karat: Karat): number {
  // A paisa is 10,000 micro-rupees.
  return Math.round((rate24k * 10_000 * karat) / 24);
}

/** What a piece is worth at a rate, in paise: net grams × rate × karat/24. */
export function pieceValue(netMg: number, karat: Karat, rate24k: Paise): Paise {
  return Math.round((netMg * rate24k * karat) / (1000 * 24)) as Paise;
}

/**
 * Write each piece's price for the rate's date, so the portfolio and net worth
 * value it from the same dated prices as everything else. Run when a rate is
 * set, when a piece is added and each night (a SafeGold statement may have
 * brought a newer rate). Idempotent: the prices table keeps one per day.
 */
export function syncJewelleryPrices(db: DB, asOf: IsoDate = todayIST()): number {
  const rate = goldRate(db, asOf);
  if (!rate) return 0;
  const pieces = queryAll<{ instrument_id: string; karat: Karat }>(
    db, `SELECT instrument_id, karat FROM jewellery WHERE deleted_at IS NULL AND sold_on IS NULL`,
  );
  for (const p of pieces) {
    recordPrice(db, {
      instrumentId: p.instrument_id, price: pricePerGram(rate.rate, p.karat),
      asOf: rate.asOf, source: rate.source === "safegold" ? "gold rate (SafeGold)" : "gold rate",
    });
  }
  return pieces.length;
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

export interface JewelleryInput {
  name: string;
  karat: number;
  grossMg: number;
  netMg: number;
  kept: string;
  pledgedLoanId?: string | null;
  note?: string | null;
}

export interface NewJewelleryInput extends JewelleryInput {
  /** Whose it is; null is the household's. */
  ownerMemberId: string | null;
  visibility: "household" | "private";
  purchaseDate: IsoDate;
  /** Everything paid, making charges and GST included. */
  cost: Paise;
  makingCharges?: Paise;
  /** The budget account it was paid from, if the payment is to be recorded now. */
  fromAccountId?: string | null;
  categoryId?: string | null;
}

const text = (v: string | null | undefined): string | null => {
  const t = String(v ?? "").trim();
  return t ? t : null;
};

function checked(db: DB, input: JewelleryInput) {
  const name = text(input.name);
  if (!name) throw new Refusal("Give the piece a name, such as \"Mango mala\" or \"Wedding bangles\".");
  if (!(KARATS as readonly number[]).includes(input.karat)) throw new Refusal("Pick the karat: 24, 22, 18 or 14.");
  if (!Number.isSafeInteger(input.grossMg) || input.grossMg <= 0) throw new Refusal("Enter the gross weight in grams.");
  if (!Number.isSafeInteger(input.netMg) || input.netMg <= 0) throw new Refusal("Enter the net gold weight in grams.");
  if (input.netMg > input.grossMg) {
    throw new Refusal("The net gold weight cannot be more than the gross weight; stones and lac are in the gross only.");
  }
  if (!(KEPT_PLACES as readonly string[]).includes(input.kept)) throw new Refusal("Say where it is kept.");
  const kept = input.kept as KeptPlace;
  const loanId = kept === "pledged" ? input.pledgedLoanId ?? null : null;
  if (loanId && !queryOne(db, `SELECT 1 FROM loans WHERE id = ?`, loanId)) throw new Missing("That loan does not exist.");
  return { name, karat: input.karat as Karat, grossMg: input.grossMg, netMg: input.netMg, kept, loanId, note: text(input.note) };
}

/**
 * The commodity account an owner's jewellery is held in, made on first use.
 * One per owner and privacy, so a private piece never shares an account (and
 * so a total) with a shared one.
 */
export function jewelleryAccountFor(
  db: DB, actor: Actor, ownerMemberId: string | null, visibility: "household" | "private",
): string {
  if (visibility === "private" && !ownerMemberId) {
    throw new Refusal("A private piece needs an owner. Say whose it is.");
  }
  const existing = queryOne<{ id: string }>(
    db,
    `SELECT a.id FROM accounts a
      WHERE a.kind = 'tracking' AND a.subtype = 'commodity' AND a.closed_at IS NULL
        AND a.holder_member_id IS ? AND a.visibility = ?
        AND EXISTS (SELECT 1 FROM jewellery j WHERE j.account_id = a.id)
      ORDER BY a.created_at LIMIT 1`,
    ownerMemberId, visibility,
  );
  if (existing) return existing.id;
  const owner = ownerMemberId
    ? queryOne<{ name: string }>(db, `SELECT name FROM members WHERE id = ?`, ownerMemberId)?.name ?? null
    : null;
  const account = createAssetAccount(db, actor, {
    name: owner ? `Gold jewellery (${owner})` : "Gold jewellery",
    subtype: "commodity",
    holderMemberId: ownerMemberId,
    visibility,
  });
  return account.id;
}

function snapshot(db: DB, id: string): Jewellery {
  return queryOne<Jewellery>(db, `SELECT * FROM jewellery WHERE id = ?`, id)!;
}

function instrumentName(name: string, karat: number): string {
  return `${name} (${karat}K jewellery)`;
}

export function addJewellery(db: DB, actor: Actor, input: NewJewelleryInput): Jewellery {
  const v = checked(db, input);
  if (!isIsoDate(input.purchaseDate)) throw new Refusal("Enter the date it was bought or received.");
  if (input.purchaseDate > todayIST()) throw new Refusal("The purchase date cannot be in the future.");
  if (!Number.isSafeInteger(input.cost) || input.cost <= 0) {
    throw new Refusal("Enter what it cost, making charges included. For a piece you were given, your best figure.");
  }
  const making = input.makingCharges ?? 0;
  if (!Number.isSafeInteger(making) || making < 0) throw new Refusal("Making charges cannot be negative.");
  if (making >= input.cost) throw new Refusal("The making charges are part of the cost, so they have to be less than it.");

  return transact(db, () => {
    const accountId = jewelleryAccountFor(db, actor, input.ownerMemberId, input.visibility);
    const instrument = findOrCreateInstrument(db, actor, {
      // With no symbol or ISIN to match on, this is always a new instrument.
      name: instrumentName(v.name, v.karat), kind: "commodity", manualOnly: true,
    });
    // The gold's share of the cost is the lot's price; the making charges its fees.
    const price = Math.round(((input.cost - making) * 10_000_000) / v.netMg);
    const lot = recordPurchase(db, actor, {
      accountId, instrumentId: instrument.id, tradeDate: input.purchaseDate,
      price, units: v.netMg, fees: making, capitaliseFees: true,
      fromAccountId: input.fromAccountId ?? null, categoryId: input.categoryId ?? null,
    });
    const holding = queryOne<{ id: string; transaction_id: string | null }>(
      db, `SELECT holding_id AS id, transaction_id FROM lots WHERE id = ?`, lot.id,
    )!;
    const id = newId();
    execute(
      db,
      `INSERT INTO jewellery
         (id, account_id, holding_id, instrument_id, name, karat, gross_mg, net_mg, kept,
          pledged_loan_id, making_charges, purchase_transaction_id, note, created_at, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, accountId, holding.id, instrument.id, v.name, v.karat, input.grossMg, v.netMg, v.kept,
      v.loanId, making, holding.transaction_id, v.note, nowIST(), actor.memberId,
    );
    syncJewelleryPrices(db);
    const after = snapshot(db, id);
    appendEvent(db, actor, {
      entity: "jewellery", entityId: id, action: "create", after,
      summary: `Added ${v.name}, ${(v.netMg / 1000).toFixed(3)} g of ${v.karat}-carat gold`,
    });
    return after;
  });
}

export function updateJewellery(db: DB, actor: Actor, id: string, input: JewelleryInput): Jewellery {
  return transact(db, () => {
    const before = getJewellery(db, id);
    if (!before) throw new Missing("That piece does not exist.");
    const v = checked(db, input);
    // The weight and karat are the lot's units and the price's basis. A piece
    // weighed wrongly is deleted and added again, so its cost goes with it.
    if (v.netMg !== before.net_mg || v.karat !== before.karat) {
      throw new Refusal("The net weight and karat cannot change after adding. Delete the piece and add it again.");
    }
    execute(
      db,
      `UPDATE jewellery SET name = ?, gross_mg = ?, kept = ?, pledged_loan_id = ?, note = ? WHERE id = ?`,
      v.name, v.grossMg, v.kept, v.loanId, v.note, id,
    );
    execute(db, `UPDATE instruments SET name = ? WHERE id = ?`, instrumentName(v.name, v.karat), before.instrument_id);
    const after = snapshot(db, id);
    appendEvent(db, actor, {
      entity: "jewellery", entityId: id, action: "update", before, after,
      summary: `Changed ${after.name}`,
    });
    return after;
  });
}

/**
 * Sold or exchanged: the portfolio's sale of the whole holding, so the gain is
 * on the capital gains statement like any other gold sold.
 */
export function sellJewellery(
  db: DB, actor: Actor, id: string,
  input: { date: IsoDate; amount: Paise; toAccountId?: string | null },
): { realisedGain: Paise } {
  return transact(db, () => {
    const piece = getJewellery(db, id);
    if (!piece) throw new Missing("That piece does not exist.");
    if (piece.sold_on) throw new Refusal("This piece is already recorded as sold.");
    if (!isIsoDate(input.date)) throw new Refusal("Enter the date it was sold.");
    if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw new Refusal("Enter what it sold for.");
    const units = queryOne<{ u: number }>(
      db, `SELECT COALESCE(SUM(units),0) AS u FROM lots WHERE holding_id = ? AND closed_at IS NULL`, piece.holding_id,
    )!.u;
    const preview = recordSale(db, actor, {
      holdingId: piece.holding_id, units,
      price: Math.round((input.amount * 10_000_000) / units),
      date: input.date, toAccountId: input.toAccountId ?? null,
    });
    execute(db, `UPDATE jewellery SET sold_on = ? WHERE id = ?`, input.date, id);
    appendEvent(db, actor, {
      entity: "jewellery", entityId: id, action: "sold", before: piece, after: snapshot(db, id),
      summary: `Sold ${piece.name} for ${formatPaise(input.amount)}`,
    });
    return { realisedGain: preview.realisedGain as Paise };
  });
}

/**
 * Removed from the register and from net worth: its lot and holding are closed.
 * The rows stay, so the activity log can put it back.
 */
export function deleteJewellery(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const before = getJewellery(db, id);
    if (!before) throw new Missing("That piece does not exist.");
    if (before.sold_on) throw new Refusal("A sold piece stays in the register, with its sale.");
    const now = nowIST();
    execute(db, `UPDATE jewellery SET deleted_at = ? WHERE id = ?`, now, id);
    execute(db, `UPDATE lots SET closed_at = ? WHERE holding_id = ? AND closed_at IS NULL`, now, before.holding_id);
    execute(db, `UPDATE holdings SET closed_at = ? WHERE id = ? AND closed_at IS NULL`, now, before.holding_id);
    appendEvent(db, actor, {
      entity: "jewellery", entityId: id, action: "delete", before, after: snapshot(db, id),
      summary: `Deleted ${before.name}`,
    });
  });
}

registerUndoHandler("jewellery", (db, event) => {
  const id = event.entityId!;
  const row = snapshot(db, id);
  if (event.action === "create" || (event.action === "delete" && row.deleted_at)) {
    if (event.action === "create") {
      const now = nowIST();
      execute(db, `UPDATE jewellery SET deleted_at = ? WHERE id = ?`, now, id);
      execute(db, `UPDATE lots SET closed_at = ? WHERE holding_id = ? AND closed_at IS NULL`, now, row.holding_id);
      execute(db, `UPDATE holdings SET closed_at = ? WHERE id = ? AND closed_at IS NULL`, now, row.holding_id);
      return `Removed ${row.name}, which had been added`;
    }
    const at = row.deleted_at;
    execute(db, `UPDATE jewellery SET deleted_at = NULL WHERE id = ?`, id);
    execute(db, `UPDATE lots SET closed_at = NULL WHERE holding_id = ? AND closed_at = ?`, row.holding_id, at);
    execute(db, `UPDATE holdings SET closed_at = NULL WHERE id = ? AND closed_at = ?`, row.holding_id, at);
    return `Put ${row.name} back`;
  }
  const before = event.before as Jewellery;
  execute(
    db, `UPDATE jewellery SET name = ?, gross_mg = ?, kept = ?, pledged_loan_id = ?, note = ? WHERE id = ?`,
    before.name, before.gross_mg, before.kept, before.pledged_loan_id, before.note, id,
  );
  execute(db, `UPDATE instruments SET name = ? WHERE id = ?`, instrumentName(before.name, before.karat), row.instrument_id);
  return `Put ${before.name} back as it was`;
}, ["create", "update", "delete"]);

export function getJewellery(db: DB, id: string): Jewellery | null {
  return queryOne<Jewellery>(db, `SELECT * FROM jewellery WHERE id = ? AND deleted_at IS NULL`, id);
}

/** Whether this viewer may see this piece: the account's rule. */
export function canSeeJewellery(db: DB, id: string, viewerMemberId: string | null): boolean {
  return queryOne(
    db,
    `SELECT 1 FROM jewellery j JOIN accounts a ON a.id = j.account_id
      WHERE j.id = ? AND j.deleted_at IS NULL
        AND (a.visibility <> 'private' OR a.holder_member_id IS ?)`,
    id, viewerMemberId,
  ) !== null;
}

export interface JewelleryView extends Jewellery {
  owner: string | null;
  private: boolean;
  cost: Paise;
  value: Paise | null;
  valueAsOf: IsoDate | null;
  realisedGain: Paise;
}

/**
 * The pieces a viewer may see, unsold first. `viewerMemberId` undefined is the
 * whole household (the operator's read).
 */
export function listJewellery(
  db: DB, opts: { viewerMemberId?: string | null; asOf?: IsoDate } = {},
): JewelleryView[] {
  const params: (string | null)[] = [];
  let visible = "";
  if (opts.viewerMemberId !== undefined) {
    visible = "AND (a.visibility <> 'private' OR a.holder_member_id IS ?)";
    params.push(opts.viewerMemberId);
  }
  const rows = queryAll<Jewellery & { owner: string | null; visibility: string }>(
    db,
    `SELECT j.*, m.name AS owner, a.visibility FROM jewellery j
       JOIN accounts a ON a.id = j.account_id
       LEFT JOIN members m ON m.id = a.holder_member_id
      WHERE j.deleted_at IS NULL ${visible}
      ORDER BY j.sold_on IS NOT NULL, m.name, j.name`,
    ...params,
  );
  return rows.map((r) => {
    const view = viewHolding(db, r.holding_id, opts.asOf ?? todayIST());
    const sold = r.sold_on !== null;
    const { visibility, ...piece } = r;
    return {
      ...piece,
      private: visibility === "private",
      cost: sold ? soldCost(db, r.holding_id) : (view?.costBasis ?? 0) as Paise,
      value: sold || !view?.quote ? null : view.marketValue,
      valueAsOf: sold ? null : view?.quote?.asOf ?? null,
      realisedGain: (view?.realisedGain ?? 0) as Paise,
    };
  });
}

/** What a sold piece cost, from the parcels its sale recorded. */
function soldCost(db: DB, holdingId: string): Paise {
  const row = queryOne<{ detail_json: string | null }>(
    db, `SELECT detail_json FROM holding_events WHERE holding_id = ? AND kind = 'sale' ORDER BY date DESC LIMIT 1`,
    holdingId,
  );
  const parcels = row?.detail_json ? (JSON.parse(row.detail_json).parcels ?? []) as { cost: number }[] : [];
  return parcels.reduce((n, p) => n + p.cost, 0) as Paise;
}

/** The totals the register shows above its list, over what the viewer sees and still holds. */
export function jewelleryTotals(pieces: JewelleryView[]): { netMg: number; fineMg: number; value: Paise; cost: Paise } {
  const held = pieces.filter((p) => !p.sold_on);
  return {
    netMg: held.reduce((n, p) => n + p.net_mg, 0),
    // Fine gold: what the pieces hold as 24-carat.
    fineMg: Math.round(held.reduce((n, p) => n + (p.net_mg * p.karat) / 24, 0)),
    value: held.reduce((n, p) => n + (p.value ?? 0), 0) as Paise,
    cost: held.reduce((n, p) => n + p.cost, 0) as Paise,
  };
}

/** A typed weight in grams, to milligrams. */
export function gramsToMg(raw: string | null | undefined): number | null {
  const t = String(raw ?? "").trim().replace(/\s*g(rams?)?$/i, "");
  if (!t) return null;
  if (!/^\d+(\.\d{1,3})?$/.test(t)) throw new Refusal("Weights are in grams, up to three decimals, such as 11.664.");
  return Math.round(Number(t) * 1000);
}

/** For a heading: the account a piece is held in. */
export function jewelleryAccountName(db: DB, piece: Jewellery): string {
  return getAccount(db, piece.account_id)?.name ?? "Gold jewellery";
}
