/**
 * `04` §4 · Duplicate detection.
 *
 * "Duplicates are the failure mode that destroys trust fastest, and they are
 * guaranteed here: the same ₹450 Swiggy order can arrive as an SMS alert, an
 * email alert, and a line in the month-end statement."
 *
 * The two invariants that shape this module:
 *
 * - **I4 / N3** a suspected duplicate is never silently dropped. Only an exact
 *   source-id repeat is skipped, and that is idempotency (I5), not a duplicate.
 * - **D2** two genuinely identical transactions must be easy to keep. Two
 *   people at the same shop for the same amount on the same day is normal (H5),
 *   so every tier below `strong` asks rather than decides.
 */

import type { Paise } from "../core/money.ts";
import type { IsoDate } from "../core/dates.ts";
import { daysBetween, formatDate } from "../core/dates.ts";
import { formatPaise } from "../core/money.ts";

export type DuplicateTier = "exact" | "strong" | "probable" | "weak" | "manual-vs-imported";

export interface Candidate {
  id: string;
  accountId: string;
  date: IsoDate;
  amount: Paise;
  /** The cleaned payee, where one is known. */
  payee: string | null;
  reference: string | null;
  /** 'manual' for a hand-entered transaction; the adapter name otherwise. */
  source: string;
  sourceId: string | null;
  /**
   * A row still waiting in the review queue rather than a transaction in the
   * ledger. It can be matched like one, but nothing can be merged into it.
   */
  staged?: boolean;
  /** IMP-5 · A row of the file being imported, auto-approved a moment ago. */
  thisFile?: boolean;
  /**
   * 01-01-2027 · The imported rows this ledger row already stands for: the
   * one it was approved from, and every row since joined into it (a statement
   * line that upgraded it, a row merged into it in Review). Each with the
   * source it came by and the day it was dated; the day is null where an
   * older record did not keep it.
   */
  met?: { source: string; date: IsoDate | null }[];
  /**
   * UI-8 · For one leg of a transfer, the account on the other side: its name
   * when the whole household can see it (null when it is private to someone),
   * and whether it is a cash account.
   */
  transferPeer?: { name: string | null; cash: boolean } | null;
}

export interface Incoming {
  accountId: string;
  date: IsoDate;
  amount: Paise;
  payee: string | null;
  reference: string | null;
  source: string;
  sourceId: string | null;
  /** UI-8 · The bank's own words for the row, where there are any. */
  narration?: string | null;
}

export interface DuplicateMatch {
  tier: DuplicateTier;
  existing: Candidate;
  /** Stated to the user beside the pair (S4 §2) — never just "duplicate". */
  reason: string;
  /**
   * What the review queue should suggest. `skip` and `upgrade` are applied
   * automatically; `ask` queues the pair for a decision.
   */
  action: "skip" | "upgrade" | "ask";
  /** Where `ask` applies, the pre-selected option (D4's manual-vs-imported case). */
  suggested?: "merge" | "keep-both";
  /** REVIEW-2 · A bank alert in the ledger met by its statement line. */
  alertStatement?: boolean;
}

/** REVIEW-2 · Where a bank's alert comes from: Gmail, a forwarded mail, an SMS. */
export function isAlertSource(source: string): boolean {
  return source === "email" || source === "sms";
}

/** REVIEW-2 · Where a bank's statement comes from: a CSV or a PDF. */
export function isStatementSource(source: string): boolean {
  return source === "csv" || source === "pdf";
}

/** td 31-12 · Both a bank's alerts, or both its statements. */
function sameKindOfSource(a: string, b: string): boolean {
  return (isAlertSource(a) && isAlertSource(b)) || (isStatementSource(a) && isStatementSource(b));
}

/** Words of a payee worth comparing: three letters or more, no channel names or numbers. */
function payeeWords(payee: string): Set<string> {
  return new Set(
    payee
      .toLowerCase()
      .replace(/\b(upi|imps|neft|rtgs|pos|ach|nach|ecs|emi|ltd|limited|pvt|private|india|payment|paid|to|from|the|and|via|ref|txn|info|bank|card|credit|debit|transfer|hdfc|hdfcbank|icici|axis|sbi|kotak|ybl|ibl|axl|apl|okicici|okhdfcbank|oksbi|okaxis)\b/g, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !/^\d+$/.test(w)),
  );
}

/**
 * REVIEW-2 · Whether two payees plausibly name the same counterparty: one
 * shares a word of three letters or more with the other ("Swiggy" and
 * "UPI-SWIGGY LIMITED-swiggy@icici"), or one is contained in the other once
 * spaces and punctuation are gone ("Big Basket" and "BIGBASKET").
 */
export function similarPayee(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const left = payeeWords(a);
  const right = payeeWords(b);
  for (const w of left) if (right.has(w)) return true;
  // Squashed from the words that count, so "HDFC Bank" is nothing to find.
  const x = [...left].join("").replace(/\d+/g, "");
  const y = [...right].join("").replace(/\d+/g, "");
  if (x.length < 4 || y.length < 4) return false;
  return x.includes(y) || y.includes(x) ||
    [...left].some((w) => w.length >= 4 && y.includes(w)) ||
    [...right].some((w) => w.length >= 4 && x.includes(w));
}

/**
 * Normalise a payee for comparison. Deliberately aggressive: `SWIGGY*ORDER123`
 * and `Swiggy` are the same counterparty for dedupe purposes even though
 * payee *cleanup* (`04` §3.6) is a separate, never-silent concern.
 */
export function normalisePayee(payee: string | null): string {
  if (!payee) return "";
  return payee
    .toLowerCase()
    // MERCHANT*SUBMERCHANT is one counterparty, exactly as in merchant
    // extraction — otherwise "SWIGGY*ORDER" and "Swiggy" look like two payees
    // and the probable tier misses the duplicate it exists to catch.
    .replace(/\*.*$/, "")
    .replace(/\b(upi|imps|neft|rtgs|pos|ach|nach|ecs|emi)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b\d{4,}\b/g, " ") // reference numbers and order ids
    .trim()
    .split(/\s+/)
    .slice(0, 3)
    .join(" ");
}

/**
 * How far apart an alert and its statement line can be dated and still be the
 * same event: the bank posts a card swipe or a cheque a few days after it
 * happens, and a statement may date it by value date. A recurring payment
 * repeats weeks later, never inside this.
 */
export const STRONG_WINDOW_DAYS = 5;

/**
 * Find the best duplicate match for an incoming record, or null.
 *
 * Tiers are checked strongest first and the first hit wins, so a reference
 * match is never demoted to a fuzzy date match.
 */
export function findDuplicate(incoming: Incoming, candidates: Candidate[]): DuplicateMatch | null {
  const sameAccount = candidates.filter((c) => c.accountId === incoming.accountId);

  // I5: re-running the same import produces zero new transactions. This is
  // idempotency, not a duplicate, so it is skipped silently and by design.
  //
  // The source id already names its adapter ("hdfc:…", "csv:…"), so it is
  // compared alone. Comparing `source` too never matched a PDF or email row:
  // approval used to write every import as 'csv', so a Gmail alert fetched a
  // second time missed this tier, queued again, and then 500'd on the unique
  // index when approved — on every fetch.
  if (incoming.sourceId) {
    const exact = sameAccount.find((c) => c.sourceId === incoming.sourceId);
    if (exact) {
      return {
        tier: "exact",
        existing: exact,
        reason: "This exact row was already imported from this file.",
        action: "skip",
      };
    }
  }

  const sameAmount = sameAccount.filter((c) => c.amount === incoming.amount);

  // Strong: same account, same amount, same bank reference, within a few
  // days. Auto-linked and logged, not queued — the reference is the bank's own
  // identity for the transaction, so this is the same event arriving twice.
  //
  // The window is what keeps it the same event. The "reference" read out of a
  // narration is its longest digit run, and on a standing instruction that is
  // a loan, employee or mandate number printed identically every month: with
  // no window, September's ₹85,000 salary matched August's by reference and
  // amount, was folded into it as an 'upgrade', and never reached the ledger
  // or the queue. An alert and its statement line are days apart, never a
  // month.
  // HDFC's reference column pads a UPI RRN to sixteen digits with zeros;
  // the alert and the narration carry the bare twelve. Same reference.
  const ref = sameReference(incoming.reference);
  if (ref) {
    const candidates = sameAmount.filter(
      (c) => sameReference(c.reference) === ref &&
        Math.abs(daysBetween(c.date, incoming.date)) <= STRONG_WINDOW_DAYS,
    );
    /*
     * td 31-12 · Two rows of the same kind of source date one event alike: a
     * statement and another statement, an alert and the same alert fetched or
     * forwarded again. Dated apart they are two events that share a number,
     * and the "reference" (the longest digit run of a narration) is as often
     * a phone, FASTag, consumer or policy number as the bank's own id: a
     * second ₹500 "FASTAG RECHARGE 9876543210" three days after the first was
     * folded into it and never reached Review. Only an alert and a statement
     * line, which the bank does date days apart, are still joined unasked.
     *
     * 01-01-2027 · And only the first of them. An alert that a statement line
     * has already been joined to has met its statement: a second line, dated
     * another day, was folded into it as well (alert 26-12, its line imported,
     * then a ₹500 line of 29-12 from the next statement: gone). What a ledger
     * row has met is its own source and day plus every row joined to it since.
     */
    const twin = (c: Candidate): { joined: boolean; date: IsoDate | null } | null => {
      if (c.date !== incoming.date && sameKindOfSource(c.source, incoming.source)) {
        return { joined: false, date: c.date };
      }
      const met = c.met?.find((m) => sameKindOfSource(m.source, incoming.source) && m.date !== incoming.date);
      return met ? { joined: true, date: met.date } : null;
    };
    // A row this one joins cleanly is the same event; only when there is none
    // is the pair a question.
    const strong = candidates.find((c) => twin(c) === null) ?? candidates[0];
    const other = strong ? twin(strong) : null;
    if (strong && other) {
      const already = !other.joined
        ? dayGap(strong.date, incoming.date)
        : `and ${isStatementSource(incoming.source) ? "a statement line" : "an alert"}` +
          `${other.date ? ` dated ${formatDate(other.date)}` : ""} was already matched to that entry`;
      return {
        tier: "strong",
        existing: strong,
        reason:
          `Same amount and the same number in the description (${incoming.reference}), ` +
          `${already}: two payments to the same place, or one sent twice.`,
        action: "ask",
        suggested: "keep-both",
      };
    }
    if (strong) {
      return {
        tier: "strong",
        existing: strong,
        reason: `Same amount and the same bank reference (${incoming.reference}).`,
        // D4: a statement arriving after an alert upgrades it rather than
        // duplicating it. This is the single most important dedupe behaviour
        // once P1 ships.
        action: "upgrade",
      };
    }
  }

  const incomingPayee = normalisePayee(incoming.payee);

  /*
   * UI-8 · A cash withdrawal is not a transfer to a deposit. The bank's "ATM
   * WDL KOCHI MG ROAD ₹5,000" was offered as the ₹5,000 typed as a transfer
   * from SBI to the SBI RD two days later, and merging the pair dropped the
   * withdrawal. Past the bank's own reference, a withdrawal is matched against
   * a transfer only when the transfer went to a cash account, which is what a
   * withdrawal typed by hand is.
   */
  const cashOut = incoming.amount < 0 && isCashWithdrawal(incoming.narration ?? incoming.payee);
  const fuzzy = sameAmount.filter((c) => !(cashOut && c.transferPeer && !c.transferPeer.cash));

  // Manual-vs-imported: a wider window, because someone typing at the counter
  // dates it today while the bank posts it days later.
  // CARDS-REG-4 · It is also how a schedule marked paid meets the bank's own
  // row for it, and UPI AutoPay mandates now run outside peak hours (NPCI, from
  // 01-08-2025; Business Standard 29-07-2025, read 02-12-2026), so a debit due
  // late on the 5th can post on the 6th or a retry later still. Keep this at
  // two days or more (schedule-autopay-late.test.ts).
  const manual = fuzzy.find(
    (c) => c.source === "manual" && Math.abs(daysBetween(c.date, incoming.date)) <= 5,
  );
  if (manual && incoming.source !== "manual") {
    // UI-8 · A transfer says so, so the pair is not taken for two spends.
    const what = manual.transferPeer
      ? `a ${describeAmount(incoming.amount)} transfer ${manual.amount < 0 ? "to" : "from"} ` +
        `${manual.transferPeer.name ?? "another account"}`
      : describeAmount(incoming.amount);
    return {
      tier: "manual-vs-imported",
      existing: manual,
      reason:
        `You entered ${what} by hand on ${formatDate(manual.date)}, ` +
        `and the bank has now sent the same amount.`,
      action: "ask",
      // The manual entry has the category you chose; the import has the
      // bank's payee and reference. Merging keeps the better half of each.
      suggested: "merge",
    };
  }

  /*
   * REVIEW-2 · A bank alert already in the ledger, and now the statement's
   * line for the same money. The strong tier above catches the pair when both
   * carry the bank's reference; most alerts do not, and the alert's
   * "SWIGGY" and the statement's "UPI-SWIGGY LIMITED-swiggy@icici" are not
   * equal after normalisePayee, so the probable tier below missed it too and
   * the ₹450 reached Review as a fresh row, inviting a second approval.
   *
   * Same account and amount, within STRONG_WINDOW_DAYS (a card swipe posts a
   * few days after its alert), and a payee that shares a word. An alert that
   * named no payee at all ("₹450 debited from XX1234") is offered only when
   * the dates are at most two days apart. It is always a question, never an
   * automatic merge: the household chose an envelope on the alert, and only
   * they can say the two are the same.
   */
  if (isStatementSource(incoming.source)) {
    const alert = fuzzy.find((c) => {
      if (c.staged || !isAlertSource(c.source)) return false;
      const gap = Math.abs(daysBetween(c.date, incoming.date));
      if (gap > STRONG_WINDOW_DAYS) return false;
      if (!c.payee || normalisePayee(c.payee) === "") return gap <= 2;
      return similarPayee(c.payee, incoming.payee ?? null) || similarPayee(c.payee, incoming.narration ?? null);
    });
    if (alert) {
      return {
        tier: "probable",
        existing: alert,
        reason:
          `A bank alert for ${describeAmount(incoming.amount)} on ${formatDate(alert.date)} is already in ` +
          `your ledger, and this statement line looks like the same money (${dayGap(alert.date, incoming.date)}). ` +
          `Merging keeps the envelope and notes you gave the alert, and takes the statement's date and description.`,
        action: "ask",
        suggested: "merge",
        alertStatement: true,
      };
    }
  }

  // Probable: same amount, ±3 days, and the payee matches.
  const probable = fuzzy.find(
    (c) =>
      Math.abs(daysBetween(c.date, incoming.date)) <= 3 &&
      incomingPayee !== "" &&
      normalisePayee(c.payee) === incomingPayee,
  );
  if (probable) {
    return {
      tier: "probable",
      existing: probable,
      reason: `Same amount and payee, ${dayGap(probable.date, incoming.date)}.`,
      action: "ask",
      suggested: "merge",
    };
  }

  // Weak: same amount, ±1 day, no payee match. Queued at lower prominence,
  // because two people at the same restaurant is a normal Saturday (H5).
  const weak = fuzzy.find((c) => Math.abs(daysBetween(c.date, incoming.date)) <= 1);
  if (weak) {
    return {
      tier: "weak",
      existing: weak,
      reason: `Same amount, ${dayGap(weak.date, incoming.date)}, but a different payee.`,
      action: "ask",
      suggested: "keep-both",
    };
  }

  return null;
}

/**
 * UI-8 · Whether a bank's narration is cash taken out: an ATM or branch
 * withdrawal ("ATM WDL", "NWD", "CASH WITHDRAWAL", "ATW", "CWDR").
 */
export function isCashWithdrawal(narration: string | null | undefined): boolean {
  if (!narration) return false;
  return /\b(atm|nwd|atw|cwdr|cash\s*(wdl|withdrawal|withdrawn|wd))\b/i.test(narration);
}

/** A reference as compared: trimmed, upper case, leading zeros dropped. */
function sameReference(reference: string | null): string | null {
  const ref = reference?.trim().toUpperCase().replace(/^0+/, "") ?? "";
  return ref === "" ? null : ref;
}

function dayGap(a: IsoDate, b: IsoDate): string {
  const days = Math.abs(daysBetween(a, b));
  if (days === 0) return "the same day";
  return `${days} day${days === 1 ? "" : "s"} apart`;
}

/*
 * UI-1 (weekly 25-11) · This was `toLocaleString("en-IN")` on rupees, which
 * drops a trailing zero: "You entered ₹2,340.5 by hand on 2026-11-25" in the
 * review queue, beside the row's own "-₹2,340.50". The app's one formatter,
 * and its DD-MM-YYYY dates, say it the way every other screen does.
 */
function describeAmount(amount: Paise): string {
  return formatPaise(Math.abs(amount));
}

/** How prominently the review queue should show a suspected pair (S4 §2). */
export function prominenceOf(tier: DuplicateTier): "high" | "low" {
  return tier === "weak" ? "low" : "high";
}
