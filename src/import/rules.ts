/**
 * F6 · The rules engine, and `04` §3.6's UPI narration extraction.
 *
 * Three ordered stages, and within a stage rules are auto-ordered
 * least-specific to most-specific (R-E2) so a broad cleanup rule runs before a
 * narrow override. **Users never hand-order rules** — that is the whole point
 * of the auto-ordering, and it is why there is no `sort` column here.
 *
 * Everything a rule produces is a proposal until a human confirms it (N9, I2).
 */

import type { Paise } from "../core/money.ts";
import type { IsoDate } from "../core/dates.ts";

export type RuleStage = "pre" | "default" | "post";

export type ConditionField =
  | "narration" | "channel" | "vpa" | "merchant" | "reference"
  | "importedPayee" | "payee" | "account" | "amount" | "absoluteAmount"
  | "direction" | "date" | "dayOfMonth" | "memo" | "tags" | "category"
  | "cleared" | "source" | "cardLast4";

export type Operator =
  | "is" | "isNot" | "contains" | "doesNotContain" | "startsWith" | "endsWith"
  | "matches" | "oneOf" | "notOneOf" | "greaterThan" | "lessThan" | "between";

export interface Condition {
  field: ConditionField;
  op: Operator;
  value: string | number | string[] | [number, number];
}

export type Action =
  | { type: "setCategory"; categoryId: string }
  | { type: "setPayee"; payee: string }
  | { type: "setMemo"; memo: string; mode?: "set" | "prepend" | "append" }
  | { type: "addTag"; tag: string }
  | { type: "removeTag"; tag: string }
  | { type: "setOwner"; memberId: string }
  | { type: "setCleared"; cleared: boolean }
  | { type: "setAccount"; accountId: string }
  | { type: "setDate"; date: IsoDate }
  | { type: "splitFixed"; parts: { categoryId: string; amount: Paise }[] }
  | { type: "splitPercent"; parts: { categoryId: string; percent: number }[] }
  | { type: "markForReview" }
  | { type: "markAutoApprovable" }
  | { type: "ignore" };

export interface Rule {
  id: string;
  name: string;
  stage: RuleStage;
  /** All-of / any-of, with one level of nesting and no more (`04` §6.1). */
  match: "all" | "any";
  conditions: Condition[];
  actions: Action[];
  enabled: boolean;
}

/** What a rule sees. Fields absent from the source are simply undefined. */
export interface RuleSubject {
  narration: string;
  importedPayee: string | null;
  payee: string | null;
  accountId: string;
  amount: Paise;
  date: IsoDate;
  memo: string | null;
  tags: string[];
  categoryId: string | null;
  cleared: boolean;
  source: string;
  cardLast4: string | null;
  /** Populated by `extractNarrationFields` (F6.9). */
  channel: string | null;
  vpa: string | null;
  merchant: string | null;
  reference: string | null;
}

export interface RuleOutcome {
  subject: RuleSubject;
  /** R-E4 / F6.8: recorded on the transaction and shown in its details pane. */
  appliedRuleIds: string[];
  splits: { categoryId: string; amount: Paise }[] | null;
  markedForReview: boolean;
  autoApprovable: boolean;
  ignored: boolean;
}

// ---------------------------------------------------------------------------
// `04` §3.6 · UPI narration extraction
// ---------------------------------------------------------------------------

const CHANNELS = ["UPI", "IMPS", "NEFT", "RTGS", "POS", "ATM", "ECS", "NACH", "ACH", "EMI"];

/**
 * Pull named fields out of Indian narration so rules can match on structure
 * rather than regex over the whole string (F6.9).
 *
 * `UPI/P2M/431202847592/SWIGGY*ORDER` yields channel UPI, reference
 * 431202847592 and merchant SWIGGY — so a rule can say "merchant contains
 * SWIGGY" and keep working when the order id changes, which it does every time.
 */
export function extractNarrationFields(fullNarration: string): {
  channel: string | null;
  vpa: string | null;
  merchant: string | null;
  reference: string | null;
} {
  // Weekly 18-11 · The patterns below backtrack over a long run of one kind
  // of character, and this runs on the request thread for every imported
  // row: a 40 KB cell of digits took three seconds, a 400 KB one minutes.
  // A real narration is a few hundred characters; only its start is read.
  const narration = fullNarration.slice(0, NARRATION_READ_LIMIT);
  const upper = narration.toUpperCase();

  const channel = CHANNELS.find((c) => new RegExp(`(^|[^A-Z])${c}([^A-Z]|$)`).test(upper)) ?? null;

  /*
   * A VPA's handle is letters and digits ("okaxis", "ybl", "icici"), and its
   * local part has no hyphen. Allowing hyphens on both sides read HDFC's
   * "UPI-SWIGGY-swiggy@icici-ICIC0DC0099-123456789012-Payment" as one VPA
   * from "UPI" to "Payment", and IndusInd's "/-12345678@ptyb" as a VPA whose
   * local part was not all digits, so the payee became "12345678".
   */
  const vpaMatch = /([a-z0-9._]+@[a-z][a-z0-9]*)(?![a-z0-9.@])/i.exec(narration);
  const vpa = vpaMatch ? vpaMatch[1]!.toLowerCase() : null;

  // The UPI RRN is 12 digits; bank references run longer. Take the longest
  // digit run of 6+, which is the reference in every shape seen so far.
  //
  // IMP-1 · Not the digits of a masked card number. "POS 416021XXXXXX1234 …"
  // carries the card's BIN on every swipe, and as a "reference" it made the
  // strong dedupe tier fold a second same-amount purchase or ATM withdrawal
  // within five days into the first, without asking.
  const unmasked = narration.replace(/\d+[xX*•]{2,}[\dxX*•]*|[xX*•]{2,}\d+[\dxX*•]*/g, " ");
  const numbers = unmasked.match(/\d{6,}/g) ?? [];
  const reference = numbers.length > 0 ? numbers.reduce((a, b) => (b.length >= a.length ? b : a)) : null;

  const merchant = extractMerchant(narration, vpa, reference, vpaMatch?.[1] ?? null);

  return { channel, vpa, merchant, reference };
}

/** A masked card number standing as a word of its own, with any separators beside it. */
const MASKED_CARD =
  /[\s\-/:]*(?<![A-Za-z0-9])(?:\d+[xX*•]{2,}[\dxX*•]*|[xX*•]{2,}\d+[\dxX*•]*)(?![A-Za-z0-9])[\s\-/:]*/g;

function extractMerchant(
  narration: string, vpa: string | null, reference: string | null, rawVpa: string | null,
): string | null {
  // A VPA's local part is usually the merchant, and is the most reliable
  // signal when present.
  if (vpa) {
    const local = vpa.split("@")[0]!;
    // A VPA local part is lower case by convention, so it needs capitalising
    // outright rather than going through the ALL-CAPS guard in titleCase.
    if (!/^\d+$/.test(local)) return capitalise(local.replace(/[._-]+/g, " "));
  }

  // IMP-10 · A masked card number ("416021XXXXXX1234", "416021******1234")
  // is the card, not the merchant. Left in, it became the start of the payee,
  // and a star mask was cut at by the MERCHANT*SUB collapse below, leaving no
  // payee at all. Taken out first, with the separators beside it.
  const unmasked = narration.replace(MASKED_CARD, " ").trim();

  // A leading channel token is a rail, not a merchant: "NEFT-ACT FIBERNET"
  // should read "Act Fibernet". Only stripped at the start and only when a
  // separator follows, so a hyphen inside a real name survives.
  let withoutRail = unmasked.replace(
    new RegExp(`^\\s*(?:${CHANNELS.join("|")})\\s*[-/: ]\\s*`, "i"),
    "",
  );

  // A VPA that names nobody (a phone number) is not a name either, and in
  // HDFC's dash-separated line everything after it — IFSC, RRN, note — is
  // bank detail: the name is what came before it.
  if (rawVpa) {
    const at = withoutRail.indexOf(rawVpa);
    if (at >= 0) {
      const end = withoutRail.indexOf("/", at);
      withoutRail = withoutRail.slice(0, at).replace(/-$/, "") + (end >= 0 ? withoutRail.slice(end) : "");
    }
  }

  const parts = withoutRail
    .split(/[/|]/)
    .map((p) => p.trim())
    .filter(Boolean)
    .filter((p) => !CHANNELS.includes(p.toUpperCase()))
    .filter((p) => p !== reference)
    .filter((p) => !/^(P2M|P2A|DR|CR|PAYMENT|TXN|REF)$/i.test(p))
    // An IFSC ("YESB0PTMUPI", "HDFC0000001") is the payee's bank branch.
    .filter((p) => !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(p))
    .filter((p) => !/^\d+$/.test(p));

  if (parts.length === 0) return null;

  // `MERCHANT*SUBMERCHANT` collapses to MERCHANT (`04` §3.6).
  const candidate = parts.reduce((a, b) => (b.length > a.length ? b : a));
  const collapsed = candidate.split("*")[0]!.trim();
  // B63: removing the trailing reference used to leave the separator that
  // attached it, so "UPI-TEST MERCHANT-9876" became the payee "Test Merchant-".
  // The separator goes with the number it introduced; a hyphen with a name on
  // both sides ("Big-Bazaar") is untouched, because only a *trailing* run is
  // stripped.
  const cleaned = collapsed
    /*
     * A reference in brackets is not part of anybody's name. Axis writes
     * "UPI TRANSFER TO ANITA RAO (500100000001)" and the number is different
     * every time, so each payment to the same person became a different payee:
     * over a real three-year corpus that was 119 rows and 52 payees that should
     * have been one. The bare trailing form below was already stripped; this is
     * the same number with brackets round it.
     */
    .replace(/\s*\(\d{4,}\)\s*$/, "")
    .replace(/\s*\d{4,}\s*$/, "")
    .replace(/[\s\-–—_:.,*#]+$/, "")
    .trim();
  return cleaned ? titleCase(cleaned) : null;
}

function capitalise(value: string): string {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function titleCase(value: string): string {
  // ALL-CAPS merchant strings are the norm and read as shouting (`04` §3.6).
  if (value !== value.toUpperCase()) return value;
  return value
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

function fieldValue(subject: RuleSubject, field: ConditionField): string | number | string[] | null {
  switch (field) {
    case "narration": return subject.narration;
    case "channel": return subject.channel;
    case "vpa": return subject.vpa;
    case "merchant": return subject.merchant;
    case "reference": return subject.reference;
    case "importedPayee": return subject.importedPayee;
    case "payee": return subject.payee;
    case "account": return subject.accountId;
    case "amount": return subject.amount;
    case "absoluteAmount": return Math.abs(subject.amount);
    case "direction": return subject.amount < 0 ? "out" : "in";
    case "date": return subject.date;
    case "dayOfMonth": return Number(subject.date.slice(8, 10));
    case "memo": return subject.memo;
    case "tags": return subject.tags;
    case "category": return subject.categoryId;
    case "cleared": return subject.cleared ? "yes" : "no";
    case "source": return subject.source;
    case "cardLast4": return subject.cardLast4;
    default: return null;
  }
}

/**
 * Fields a rule's text actions may interpolate, written `{field}`.
 *
 * The case this exists for: a bank narration carries a UPI reference and a VPA
 * that the household actually wants on the transaction, and until now a rule
 * could only set a *constant* memo. Every imported row got the same words, so
 * the one piece of information worth keeping — which payment this was — had to
 * be typed in by hand or lost.
 *
 * Deliberately not an expression language. No arithmetic, no conditionals, no
 * function calls: substitution only, from a fixed list of fields that already
 * exist on the subject. A rules engine that evaluates expressions is a rules
 * engine that can loop, fail at run time, or be handed something hostile from a
 * bank statement, and none of that is worth being able to write a rule slightly
 * more cleverly.
 */
export const TEMPLATE_FIELDS = [
  "narration", "channel", "vpa", "merchant", "reference",
  "importedPayee", "payee", "memo", "date", "cardLast4",
] as const;

export type TemplateField = (typeof TEMPLATE_FIELDS)[number];

/**
 * Substitute `{field}` from the subject.
 *
 * An unknown placeholder is left exactly as written rather than replaced with
 * nothing: `{refrence}` that silently became "" would look like the rule
 * working, and the household would find empty memos and no reason for them. A
 * *known* field that happens to be empty does become "", because that is the
 * value — the transaction genuinely had no VPA.
 */
export function renderTemplate(subject: RuleSubject, template: string): string {
  const known = new Set<string>(TEMPLATE_FIELDS);
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (whole, name: string) => {
    if (!known.has(name)) return whole;
    const value = (subject as unknown as Record<string, unknown>)[name];
    return value === null || value === undefined ? "" : String(value);
  }).replace(/[ \t]{2,}/g, " ").trim();
}

/**
 * The ops a single typed value cannot carry: a list, or a low–high pair.
 * EXTRA-2 · The rules form sends one value, so these are refused there.
 */
export const LIST_OPERATORS: readonly Operator[] = ["oneOf", "notOneOf", "between"];

export const OPERATORS: readonly Operator[] = [
  "is", "isNot", "contains", "doesNotContain", "startsWith", "endsWith",
  "matches", "oneOf", "notOneOf", "greaterThan", "lessThan", "between",
];

export const CONDITION_FIELDS: readonly ConditionField[] = [
  "narration", "channel", "vpa", "merchant", "reference",
  "importedPayee", "payee", "account", "amount", "absoluteAmount",
  "direction", "date", "dayOfMonth", "memo", "tags", "category",
  "cleared", "source", "cardLast4",
];

/*
 * EXTRA-2 · A stored condition is read as it is, whatever wrote it. "oneOf"
 * with the text "Zomato" rather than a list (a crafted form post) threw
 * `value.some is not a function` in the middle of an import, and every import
 * after it answered 500. A lone value is a list of one; anything else in a
 * list is read as text.
 */
function valueList(value: Condition["value"]): string[] {
  const list: unknown[] = Array.isArray(value) ? value : [value];
  return list.filter((v) => v !== null && v !== undefined).map((v) => String(v).toLowerCase());
}

/** Decision 12 · The most one row's patterns may take, all rules together. */
export const PATTERN_ROW_BUDGET_MS = 100;
/** Decision 12 · The most one import (a file, a fetch, a rule test) may spend on patterns. */
export const PATTERN_FILE_BUDGET_MS = 2_000;

/**
 * Decision 12 (25-11 decision 7) · A time budget for "matches a pattern",
 * whatever patternProblem let through. The static check has been slipped past
 * four times; this does not depend on it.
 *
 * A RegExp cannot be stopped once it starts, so the budget is kept between
 * calls. A pattern that takes longer than PATTERN_ROW_BUDGET_MS on one row is
 * not run again in this import; a row whose patterns have used that much
 * runs no more of them; and once the import has spent PATTERN_FILE_BUDGET_MS
 * in all, no pattern runs for the rest of it. A pattern that is not run does
 * not match, so the row lands in Review as if the rule were not there, and
 * `cutShort` counts those rows so the import can say so.
 */
export class PatternBudget {
  private fileSpent = 0;
  private rowSpent = 0;
  private rowCut = false;
  private readonly retired = new Set<string>();
  /** Rows on which some pattern was left out. */
  cutShort = 0;
  /** The patterns retired for taking too long, in the order it happened. */
  readonly slow: string[] = [];

  private readonly perRowMs: number;
  private readonly perFileMs: number;
  private readonly now: () => number;

  constructor(
    perRowMs = PATTERN_ROW_BUDGET_MS,
    perFileMs = PATTERN_FILE_BUDGET_MS,
    now: () => number = () => performance.now(),
  ) {
    this.perRowMs = perRowMs;
    this.perFileMs = perFileMs;
    this.now = now;
  }

  /** Call before each row's rules. */
  startRow(): void {
    this.rowSpent = 0;
    this.rowCut = false;
  }

  /** Runs `test` for `pattern` if the budget allows, or answers false. */
  run(pattern: string, test: () => boolean): boolean {
    if (this.retired.has(pattern) || this.rowSpent >= this.perRowMs || this.fileSpent >= this.perFileMs) {
      if (!this.rowCut) { this.rowCut = true; this.cutShort++; }
      return false;
    }
    const started = this.now();
    try {
      return test();
    } finally {
      const took = this.now() - started;
      this.rowSpent += took;
      this.fileSpent += took;
      if (took >= this.perRowMs && !this.retired.has(pattern)) {
        this.retired.add(pattern);
        this.slow.push(pattern);
        console.warn(`rules: a "matches a pattern" condition took ${Math.round(took)} ms on one row ` +
          `and was left out for the rest of this import: ${JSON.stringify(pattern.slice(0, 80))}`);
      }
    }
  }
}

export function evaluateCondition(
  subject: RuleSubject, condition: Condition, budget?: PatternBudget,
): boolean {
  const actual = fieldValue(subject, condition.field);
  const { op, value } = condition;

  if (Array.isArray(actual)) {
    // Only `tags` is list-valued.
    const list = actual.map((t) => t.toLowerCase());
    const needle = String(value).toLowerCase();
    switch (op) {
      case "contains": case "is": return list.includes(needle);
      case "doesNotContain": case "isNot": return !list.includes(needle);
      case "oneOf": return valueList(value).some((v) => list.includes(v));
      case "notOneOf": return !valueList(value).some((v) => list.includes(v));
      default: return false;
    }
  }

  if (op === "greaterThan" || op === "lessThan" || op === "between") {
    const n = typeof actual === "number" ? actual : Number(actual);
    if (!Number.isFinite(n)) return false;
    if (op === "greaterThan") return n > Number(value);
    if (op === "lessThan") return n < Number(value);
    // EXTRA-2 · A pair, or nothing matches — not a crash on a lone figure.
    if (!Array.isArray(value) || value.length !== 2) return false;
    const [low, high] = value.map(Number) as [number, number];
    return n >= low && n <= high;
  }

  const text = actual === null ? "" : String(actual).toLowerCase();
  const needle = Array.isArray(value) ? "" : String(value).toLowerCase();

  switch (op) {
    case "is": return text === needle;
    case "isNot": return text !== needle;
    case "contains": return text.includes(needle);
    case "doesNotContain": return !text.includes(needle);
    case "startsWith": return text.startsWith(needle);
    case "endsWith": return text.endsWith(needle);
    case "oneOf": return valueList(value).some((v) => v === text);
    case "notOneOf": return !valueList(value).some((v) => v === text);
    case "matches": {
      /*
       * Decision 10 (P2) · A pattern runs over every narration of every
       * import, and on the demo anyone can write one. One saved before
       * patternProblem existed is skipped, not run; and only the first
       * PATTERN_INPUT_LIMIT characters are tested, so even an accepted pattern
       * has a bounded amount of text to backtrack over.
       */
      const pattern = String(value);
      const problem = patternProblem(pattern);
      if (problem) {
        warnSkippedPattern(pattern, problem);
        return false;
      }
      try {
        const subjectText = actual === null ? "" : String(actual);
        const test = () => new RegExp(pattern, "i").test(subjectText.slice(0, PATTERN_INPUT_LIMIT));
        return budget ? budget.run(pattern, test) : test();
      } catch {
        return false;
      }
    }
    default: return false;
  }
}

/** Weekly 18-11 · How much of a narration its channel, VPA, merchant and reference are read from. */
export const NARRATION_READ_LIMIT = 500;

/** Decision 10 · The longest pattern a rule may hold. */
export const PATTERN_MAX_LENGTH = 200;
/** Decision 10 · How much of a narration (or any field) a pattern is tested against. */
export const PATTERN_INPUT_LIMIT = 500;
/**
 * Decision 10 · How many open-ended repeats (`*`, `+`, `{n,}`, or `{n,m}` with
 * m over 20) one pattern may hold. Two is "UPI.*SWIGGY.*"; three, even with
 * text between them (".*a.*a.*x"), backtracks for over ten seconds on a
 * crafted 500-character narration.
 */
export const PATTERN_MAX_OPEN_REPEATS = 2;
/**
 * Weekly 18-11 · The estimated backtracking a pattern may cost on a
 * PATTERN_INPUT_LIMIT-character narration: four times that of two open
 * repeats ("UPI.*SWIGGY.*"), so two open repeats and two ? still pass.
 */
export const PATTERN_MAX_WORK = (4 * PATTERN_INPUT_LIMIT ** 3) / 6;

const warnedPatterns = new Set<string>();
function warnSkippedPattern(pattern: string, problem: string): void {
  if (warnedPatterns.has(pattern)) return;
  warnedPatterns.add(pattern);
  console.warn(`rules: skipped a "matches a pattern" condition (${problem}): ${JSON.stringify(pattern.slice(0, 80))}`);
}

/** A first atom that could start the same text as another: any class, ., or a letter escape (\w, \x61). */
const BROAD_ATOM = /^(\.|\\[a-zA-Z0-9]|\[)/;

/**
 * Decision 10 (P2) · Why a "matches a pattern" value cannot be saved, or null.
 *
 * Refused: a pattern that is not one; longer than PATTERN_MAX_LENGTH; a
 * repeat inside a repeat — `(a+)+`, `(\w*)*`, `(\d{1,3})+` — or a repeated
 * alternation whose branches can start alike — `(a|a)+`, `(a|ab)*`, `(.|x)+`
 * — the shapes that backtrack exponentially; or more than
 * PATTERN_MAX_OPEN_REPEATS open-ended repeats, which backtrack polynomially.
 * Read the way a reader would, not as a full regex parser: it errs on refusing.
 */
export function patternProblem(pattern: string): string | null {
  if (pattern.length > PATTERN_MAX_LENGTH) {
    return `A pattern can be at most ${PATTERN_MAX_LENGTH} characters long; this one is ${pattern.length}.`;
  }
  try {
    new RegExp(pattern, "i");
  } catch {
    return `"${pattern}" isn't a pattern I can read.`;
  }

  /*
   * Weekly 25-11 · `ways` counts the bounded ways a group can match:
   * (most − least + 1) for each ?, {0,20}…, and also each choice between
   * options that can start alike, raised to the power of an exact repeat
   * around it. ((?:\w|\d){5}){5} is 2^25 ways and passed uncounted:
   * seventeen seconds on a 30-character narration.
   */
  interface Frame {
    repeats: boolean; variable: boolean; branches: string[]; current: string | null; atomsInBranch: number;
    ways: number; doneWays: number[];
    /** Open-ended repeats inside, counted as often as an exact repeat around them runs them. */
    open: number;
  }
  const newFrame = (): Frame => ({
    repeats: false, variable: false, branches: [], current: null, atomsInBranch: 0, ways: 1, doneWays: [], open: 0,
  });
  const stack: Frame[] = [newFrame()];
  let openRepeats = 0;
  const cap = (n: number) => Math.min(n, Number.MAX_SAFE_INTEGER);
  /** Whether a choice's options can start the same way (or one can be empty). */
  const optionsOverlap = (firsts: string[]): boolean => {
    if (firsts.length < 2) return false;
    const lowered = firsts.map((f) => f.toLowerCase());
    return lowered.some((f) => f === "" || BROAD_ATOM.test(f) || f.startsWith("("))
      || new Set(lowered).size < lowered.length;
  };
  const firstsOf = (f: Frame) => [...f.branches, f.atomsInBranch > 0 ? f.current! : ""];
  /** A finished group's ways: options that can start alike add up; ones that cannot, at most one runs. */
  const waysOf = (f: Frame): number => {
    const all = [...f.doneWays, f.ways];
    return optionsOverlap(firstsOf(f)) ? cap(all.reduce((a, b) => a + b, 0)) : Math.max(...all);
  };
  const nested =
    "A pattern can't repeat something that itself repeats (like (a+)+ or (\\w*)*): " +
    "on a long narration it can take minutes to give up. Repeat the inside once, e.g. (a+) or a+.";
  const overlapping =
    "A pattern can't repeat a choice whose options can start the same way (like (a|ab)+ or (.|x)*): " +
    "on a long narration it can take minutes to give up.";

  /** Reads a quantifier at i; returns its length and kind, or null. */
  const quantifierAt = (i: number): { len: number; repeats: boolean; open: boolean; choices: number; most: number } | null => {
    const c = pattern[i];
    let len = 0, repeats = false, open = false, choices = 1, most = 1;
    if (c === "*" || c === "+") { len = 1; repeats = true; open = true; }
    else if (c === "?") { len = 1; choices = 2; }
    else if (c === "{") {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(i));
      if (!m) return null;
      len = m[0].length;
      const lo = Number(m[1]);
      const hi = m[2] === undefined ? lo : m[3] === "" ? Infinity : Number(m[3]);
      repeats = hi > 1 && hi !== lo;
      open = hi > 20;
      most = hi;
      if (!open) choices = hi - lo + 1;
    } else return null;
    if (pattern[i + len] === "?") len++; // lazy
    return { len, repeats, open, choices, most };
  };

  /** One atom was read, its text `atom`, ending before i. Applies any quantifier; returns the new i. */
  const afterAtom = (i: number, atom: string, inner: Frame | null): number => {
    const frame = stack[stack.length - 1]!;
    if (frame.atomsInBranch === 0) frame.current = atom;
    frame.atomsInBranch++;
    const q = quantifierAt(i);
    const innerWays = inner ? waysOf(inner) : 1;
    const innerOpen = inner?.open ?? 0;
    if (!q) {
      if (inner?.repeats) frame.repeats = true;
      if (inner?.variable || innerWays > 1) frame.variable = true;
      frame.ways = cap(frame.ways * innerWays);
      frame.open += innerOpen;
      return i;
    }
    // Weekly 25-11 · (?:\w*){5} is five open repeats, not one: an exact count
    // is not "a repeat" to the nesting check, so its runs are counted here.
    const runs = Number.isFinite(q.most) ? Math.max(1, q.most) : 1;
    openRepeats += innerOpen * (runs - 1);
    frame.open += innerOpen * runs;
    if (q.open) {
      openRepeats++;
      frame.open++;
      // (?:a|a){25}: an exact count over 20 still multiplies the choice each time.
      frame.ways = cap(frame.ways * (Number.isFinite(q.most) ? innerWays ** q.most : innerWays));
    } else {
      frame.ways = cap(frame.ways * q.choices * innerWays ** q.most);
    }
    if (q.repeats && inner) {
      // Weekly 18-11 · Not only a repeat inside a repeat: anything optional
      // inside one, (\w?\w){1,20}, backtracks the same way.
      if (inner.repeats || inner.variable) throw new Error(nested);
      if (optionsOverlap(firstsOf(inner))) throw new Error(overlapping);
    }
    if (q.repeats || inner?.repeats) frame.repeats = true;
    if (q.repeats || q.open || q.choices > 1 || inner?.variable || innerWays > 1) frame.variable = true;
    return i + q.len;
  };

  try {
    let i = 0;
    while (i < pattern.length) {
      const c = pattern[i]!;
      if (c === "\\") {
        const end = i + escapeLength(pattern, i);
        i = afterAtom(end, pattern.slice(i, end), null);
      } else if (c === "[") {
        /*
         * IMPORT-2 (td 01-12) · Read as the "i"-flag RegExp reads it: "[^]" is
         * a whole class (any character) and "[]" an empty one; a "]" right
         * after the bracket does not stand for itself. Taking it as a literal
         * ran the class on to the next "]", so `[^](\w+)+!]` was one harmless
         * atom here and a nested repeat to the RegExp.
         */
        let j = i + 1;
        if (pattern[j] === "^") j++;
        while (j < pattern.length && pattern[j] !== "]") j += pattern[j] === "\\" ? 2 : 1;
        i = afterAtom(j + 1, pattern.slice(i, j + 1), null);
      } else if (c === "(") {
        stack.push(newFrame());
        i++;
        if (pattern[i] === "?") {
          const m = /^\?(:|=|!|<=|<!|<[^>]*>)/.exec(pattern.slice(i));
          i += m ? m[0].length : 1;
        }
      } else if (c === ")") {
        const inner = stack.pop()!;
        if (stack.length === 0) return `"${pattern}" isn't a pattern I can read.`;
        i = afterAtom(i + 1, `(`, inner);
      } else if (c === "|") {
        const frame = stack[stack.length - 1]!;
        frame.branches.push(frame.atomsInBranch > 0 ? frame.current! : "");
        frame.doneWays.push(frame.ways);
        frame.ways = 1;
        frame.atomsInBranch = 0;
        frame.current = null;
        i++;
      } else if (c === "^" || c === "$") {
        i++;
      } else if (quantifierAt(i)) {
        i += quantifierAt(i)!.len; // stray; the RegExp check above would have refused most
      } else {
        i = afterAtom(i + 1, c, null);
      }
    }
  } catch (e) {
    return (e as Error).message;
  }
  if (openRepeats > PATTERN_MAX_OPEN_REPEATS) {
    return `A pattern can use open-ended repeats (*, + or {n,}) at most ${PATTERN_MAX_OPEN_REPEATS} times; ` +
      `this one has ${openRepeats}. More can take minutes to give up on a long narration.`;
  }
  // Weekly 18-11 · Bounded repeats and ? multiply too: \w{0,20} eight times,
  // or \w? twenty times, never gave up on a 500-character narration. The work
  // is roughly the bounded choices, times the ways the open repeats can share
  // the text, at every starting point. Weekly 25-11: and choices between
  // options that can start alike, repeated an exact number of times.
  const n = PATTERN_INPUT_LIMIT;
  let work = waysOf(stack[0]!) * n;
  for (let k = 1; k <= openRepeats; k++) work = (work * n) / (k + 1);
  if (work > PATTERN_MAX_WORK) {
    return "A pattern has too many optional or repeated parts (?, *, + or {n,m}) for one rule: " +
      "together they can take minutes to give up on a long narration. Use fewer, or split it into two rules.";
  }
  return null;
}

/**
 * IMPORT-2 (td 01-12) · How many characters the escape at `i` takes, as a
 * RegExp with only the "i" flag reads it (no "u": Annex B). There `\p{…}`,
 * `\u{…}` and `\k<…>` (with no named group to refer to) are a letter and
 * then ordinary text, `\x` and `\u` need their hex digits, and `\c` a
 * letter. Reading them as one atom up to the "}" or ">" hid whatever stood
 * between: `\p{(\w+)+!}` passed as a single atom and backtracked
 * exponentially.
 */
function escapeLength(pattern: string, i: number): number {
  const rest = pattern.slice(i + 1, i + 6);
  const next = rest[0];
  if (next === "x" && /^x[0-9a-f]{2}/i.test(rest)) return 4;
  if (next === "u" && /^u[0-9a-f]{4}/i.test(rest)) return 6;
  if (next === "c" && /^c[a-z]/i.test(rest)) return 3;
  if (next === "k" && /\(\?<[A-Za-z_$]/.test(pattern)) {
    const m = /^k<[A-Za-z_$][\w$]*>/.exec(pattern.slice(i + 1));
    if (m) return 1 + m[0].length;
  }
  return 2;
}

export function ruleMatches(subject: RuleSubject, rule: Rule, budget?: PatternBudget): boolean {
  if (!rule.enabled || rule.conditions.length === 0) return false;
  return rule.match === "all"
    ? rule.conditions.every((c) => evaluateCondition(subject, c, budget))
    : rule.conditions.some((c) => evaluateCondition(subject, c, budget));
}

/**
 * R-E2 · Specificity, used to order rules within a stage.
 *
 * More conditions is more specific; an exact match is more specific than a
 * substring; `all` is more specific than `any`. Users never see this — that is
 * the point.
 */
export function specificity(rule: Rule): number {
  let score = rule.conditions.length * 10;
  if (rule.match === "all") score += 5;
  for (const c of rule.conditions) {
    switch (c.op) {
      case "is": case "oneOf": score += 4; break;
      case "startsWith": case "endsWith": score += 3; break;
      case "matches": score += 2; break;
      case "contains": score += 1; break;
      default: break;
    }
    // A condition on an extracted field is narrower than one on raw narration.
    if (["vpa", "merchant", "reference", "cardLast4"].includes(c.field)) score += 2;
  }
  return score;
}

const STAGE_ORDER: RuleStage[] = ["pre", "default", "post"];

/** Order rules for execution: stage first, then least-specific to most (R-E2). */
export function orderRules(rules: Rule[]): Rule[] {
  return [...rules]
    .filter((r) => r.enabled)
    .sort(
      (a, b) =>
        STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage) ||
        specificity(a) - specificity(b) ||
        a.name.localeCompare(b.name),
    );
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

/**
 * Pass one `budget` for a whole import and every row shares it (decision
 * 12); without one, patterns run unbudgeted, as for a single row.
 */
export function applyRules(subject: RuleSubject, rules: Rule[], budget?: PatternBudget): RuleOutcome {
  const outcome: RuleOutcome = {
    subject: { ...subject, tags: [...subject.tags] },
    appliedRuleIds: [],
    splits: null,
    markedForReview: false,
    autoApprovable: false,
    ignored: false,
  };

  budget?.startRow();
  for (const rule of orderRules(rules)) {
    if (!ruleMatches(outcome.subject, rule, budget)) continue;
    outcome.appliedRuleIds.push(rule.id);

    for (const action of rule.actions) {
      applyAction(outcome, action);
      if (outcome.ignored) return outcome; // Never import; nothing else matters.
    }
  }

  return outcome;
}

function applyAction(outcome: RuleOutcome, action: Action): void {
  const s = outcome.subject;
  switch (action.type) {
    case "setCategory": s.categoryId = action.categoryId; break;
    case "setPayee": s.payee = renderTemplate(s, action.payee); break;
    case "setMemo": {
      /*
       * Rendered against the subject as it is *now*, so a prepend or append
       * that mentions {memo} sees what is already there rather than itself.
       */
      const rendered = renderTemplate(s, action.memo);
      s.memo =
        action.mode === "prepend" ? `${rendered} ${s.memo ?? ""}`.trim()
        : action.mode === "append" ? `${s.memo ?? ""} ${rendered}`.trim()
        : rendered;
      break;
    }
    case "addTag":
      if (!s.tags.some((t) => t.toLowerCase() === action.tag.toLowerCase())) s.tags.push(action.tag);
      break;
    case "removeTag":
      s.tags = s.tags.filter((t) => t.toLowerCase() !== action.tag.toLowerCase());
      break;
    case "setOwner": break; // Carried on the staged row, not the rule subject.
    case "setCleared": s.cleared = action.cleared; break;
    case "setAccount": s.accountId = action.accountId; break;
    case "setDate": s.date = action.date; break;
    case "splitFixed":
      outcome.splits = action.parts.map((p) => ({ categoryId: p.categoryId, amount: p.amount }));
      s.categoryId = null;
      break;
    case "splitPercent": {
      // Percentages must still land on exact paise, so the last part takes the
      // remainder rather than everything being rounded independently.
      let assigned = 0;
      outcome.splits = action.parts.map((p, i) => {
        const amount =
          i === action.parts.length - 1
            ? s.amount - assigned
            : Math.round((s.amount * p.percent) / 100);
        assigned += amount;
        return { categoryId: p.categoryId, amount };
      });
      s.categoryId = null;
      break;
    }
    case "markForReview": outcome.markedForReview = true; break;
    case "markAutoApprovable": outcome.autoApprovable = true; break;
    case "ignore": outcome.ignored = true; break;
  }
}

/**
 * `04` §6.5 · The auto-approve gate.
 *
 * Every condition must hold. Auto-approval is off by default and earned per
 * payee, never granted globally.
 */
export function mayAutoApprove(
  outcome: RuleOutcome,
  opts: { payeeExists: boolean; duplicateSuspected: boolean },
): boolean {
  return (
    outcome.autoApprovable &&
    opts.payeeExists &&
    (outcome.subject.categoryId !== null || outcome.splits !== null) &&
    !opts.duplicateSuspected &&
    !outcome.markedForReview
  );
}

/**
 * F6.7 · Test a rule against historical transactions before saving, with a
 * before/after preview and a match count.
 */
export function testRule(
  rule: Rule,
  subjects: RuleSubject[],
  budget = new PatternBudget(),
): { matched: number; samples: { before: RuleSubject; after: RuleSubject }[]; cutShort: number } {
  const samples: { before: RuleSubject; after: RuleSubject }[] = [];
  let matched = 0;
  for (const subject of subjects) {
    budget.startRow();
    if (!ruleMatches(subject, rule, budget)) continue;
    matched++;
    if (samples.length < 10) {
      samples.push({ before: subject, after: applyRules(subject, [rule], budget).subject });
    }
  }
  return { matched, samples, cutShort: budget.cutShort };
}
