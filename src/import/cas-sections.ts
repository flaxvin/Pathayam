/**
 * CAS-NPS / CAS-DEP · The two sections of a depository CAS that are not
 * securities: the NPS holding, and (from about 01-01-2027) bank deposits.
 *
 * Both are read out of the statement's lines before the demat and folio
 * parsers see them, and everything else is handed back untouched. That order
 * matters: a CDSL NPS section prints its table under the same "HOLDING
 * STATEMENT AS ON …" heading as the demat holdings, and the demat reader would
 * otherwise take it, find no ISIN and drop every scheme without a word.
 *
 * ## What is known about the layouts, and what is assumed
 *
 * See docs/loans-and-assets.md ("CAS: NPS and bank deposits") for the list,
 * with sources. In short:
 *
 *   · NPS (CDSL): verified only second-hand. No official sample is published.
 *     The shape here follows the fixtures of an independent parser built on
 *     real CDSL statements (casparser, adityadhikale, MIT, 25-11-2026): an
 *     "NPS-SP : <CRA>  PRAN ID : <PRAN>" line, a "STATEMENT OF TRANSACTIONS"
 *     block, then "HOLDING STATEMENT AS ON dd-mm-yyyy" with one row per
 *     scheme — the name ("NPS TRUST- A/C <PFM> … SCHEME G - TIER I") wrapped
 *     over two lines, the fund manager beside it, units and NAV to four
 *     places — closed by "Portfolio Value ` … as on dd-mm-yyyy".
 *   · NPS (NSDL): not found. The same reader is used, with one-line rows
 *     (name, units, NAV, value) also accepted.
 *   · Bank deposits: no layout is published at all. RBI's statement of
 *     07-10-2026 lets depositories include deposit accounts in the CAS
 *     through Account Aggregators by 31-12-2026, and says nothing of the
 *     format. This reader is a guess made tolerant on purpose: a heading
 *     that is only "Bank Deposits" / "Deposit Accounts", then either a table
 *     under a header row or "Label : value" blocks.
 *
 * The rule for both: a line that looks like data and cannot be read is
 * returned in `notRead` with the reason, and shown on the review screen. A
 * figure is never guessed — not a tier, not which column is the balance.
 */

import { calendarDate, type IsoDate } from "../core/dates.ts";
import type { Paise } from "../core/money.ts";

export type CasNpsTier = "I" | "II";
export type CasNpsClass = "E" | "C" | "G" | "A";

export interface CasNpsScheme {
  /** As printed, with its line breaks joined. Not its identity: PFRDA renamed every scheme from 01-12-2026. */
  name: string;
  /**
   * CASJAN-2 · The scheme's ID, when the statement prints one. The CRAs give
   * each scheme an ID of the form SM followed by six digits; whether a CAS
   * prints it is not known (no sample is published), so it is taken only
   * when it is there.
   */
  schemeId?: string | null;
  /** The pension fund manager, when printed. */
  pfm: string | null;
  schemeClass: CasNpsClass | null;
  tier: CasNpsTier;
  /** Ten-thousandths of a unit: NPS prints four places. */
  units: number;
  /** Micro-rupees. */
  nav: number;
  value: Paise;
}

export interface CasNpsAccount {
  /** The PRAN's last four digits; the rest is never kept. */
  pranLast4: string | null;
  /** The CRA, as printed after "NPS-SP" ("PROT", "KFIN", "CAMS"). */
  cra: string | null;
  asOn: IsoDate | null;
  /** The statement's own total, to check the schemes against. */
  reportedValue: Paise | null;
  schemes: CasNpsScheme[];
}

export type CasDepositType = "fd" | "rd" | "savings" | "current";

export interface CasDeposit {
  bank: string;
  type: CasDepositType;
  /** The account's last four digits, as the statement masks the rest. */
  last4: string;
  balance: Paise;
  principal: Paise | null;
  rateBp: number | null;
  maturity: IsoDate | null;
  asOn: IsoDate | null;
}

export interface CasNotRead {
  section: "nps" | "deposits";
  /** The line, with any long run of digits masked to its last four. */
  line: string;
  reason: string;
}

export interface CasSections {
  nps: CasNpsAccount[];
  deposits: CasDeposit[];
  notRead: CasNotRead[];
  /** Every line neither section took, in order, for the other readers. */
  rest: string[];
}

// ---------------------------------------------------------------------------
// Small readers
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const DATE = /\b(\d{1,2})[-/ ]([A-Za-z]{3,9}|\d{1,2})[-/ ](\d{4})\b/;

/** "2028-06-15": how Account Aggregator data writes a date, and so perhaps a CAS built from it. */
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/;

function readDate(text: string): IsoDate | null {
  const iso = ISO_DATE.exec(text);
  if (iso) return calendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const m = DATE.exec(text);
  if (!m) return null;
  const month = /^\d+$/.test(m[2]!) ? Number(m[2]) : MONTHS[m[2]!.slice(0, 3).toLowerCase()];
  if (!month) return null;
  return calendarDate(Number(m[3]), month, Number(m[1]));
}

/** A figure with a decimal point: "1,23,456.78", "27.6140", "(12.50)". */
const FIGURE = /^\(?[-₹`]?\s*\d[\d,]*\.\d+\)?%?$/;

/**
 * td 03-12 · Brackets, or a minus, are a negative figure: "(12,345.00)" read
 * as +12,345 once the brackets were stripped. No deposit balance, NPS unit
 * count, NAV or value is negative, so the readers below send one to notRead.
 */
function readFigure(text: string): number | null {
  const t = text.trim();
  if (!FIGURE.test(t)) return null;
  const n = Number(t.replace(/[(),₹`%\s-]/g, ""));
  if (!Number.isFinite(n)) return null;
  return /^\(.*\)%?$/.test(t) || /^\(?-/.test(t) ? -n : n;
}

/**
 * td 03-12 · A figure in paise, or null past what paise can hold exactly
 * ("99999999999999999999" is 1e22 paise, which SQLite stores as a REAL).
 */
function safePaise(figure: number): Paise | null {
  const paise = Math.round(figure * 100);
  return Number.isSafeInteger(paise) ? paise as Paise : null;
}

/** Cells of a line: runs separated by two or more spaces, with where each starts. */
function cells(line: string): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  const re = /\S+(?:\s\S+)*/g;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    // A figure set one space after the words before it is still its own cell.
    const tail = /^(.*[^\s:])\s(\(?[-₹`]?\d[\d,]*\.\d+\)?%?)$/.exec(m[0]);
    if (tail) {
      out.push({ text: tail[1]!, at: m.index });
      out.push({ text: tail[2]!, at: m.index + m[0].length - tail[2]!.length });
    } else {
      out.push({ text: m[0], at: m.index });
    }
  }
  return out;
}

/** Long runs of digits — a PRAN, an account number — cut to their last four. */
export function maskDigits(text: string): string {
  return text.replace(/\d{6,}/g, (run) => `••••${run.slice(-4)}`);
}

// ---------------------------------------------------------------------------
// Where sections start and stop
// ---------------------------------------------------------------------------

/** An NPS section opens on its PRAN or CRA line, or a heading naming the system. */
const NPS_START = /NPS[-\s]*SP\s*:|\bPRAN\b\s*(?:ID|No\.?|Number)?\s*:|^\s*national\s+pension\s+system\b/i;
const PRAN = /\bPRAN\b\s*(?:ID|No\.?|Number)?\s*:?\s*([0-9Xx*•]{4,16})/i;
const CRA = /NPS[-\s]*SP\s*:\s*([A-Za-z0-9]+)|\bCRA\s*:\s*([A-Za-z0-9]+)/i;

/** Text that belongs to an NPS holding row, as opposed to page furniture. */
const NPS_ROW_TEXT = /NPS\s+TRUST|\b[A-Z][A-Za-z0-9&.'-]*\s+NPS\s+(?!TRUST\b)\S|\bSM\d{6}\b|PENSION\s+FUNDS?\b|MANAGEMENT\s+(?:CO(?:MPANY)?\.?\s+)?(?:PRIVATE\s+)?LIMITED|SCHEME\s+[A-Z0-9]\b|\bTIER\s*[-\s]*(?:I{1,2}|[12])\b/i;
const NPS_TIER = /\bTIER\s*[-\s]*(II|I|2|1)\b/i;
/** CASJAN-2 · A scheme ID: "SM008001". */
const NPS_SCHEME_ID = /\b(SM\d{6})\b/;
/**
 * CASJAN-2 · A scheme name in PFRDA's form from 01-12-2026: the pension fund's
 * short name, "NPS", then the scheme's own name ("ALPHA NPS Steady Growth",
 * "ALPHA NPS Steady Growth Tier II"). Circular PFRDA/2026/47/REG-PF/10
 * (28-08-2026), as amended by PFRDA/2026/52/REG-PF/12 (02-11-2026): "Tier II"
 * ends a Tier II name and a Tier I name carries no tier at all; the A to E
 * category code is no longer part of the name. Not "NPS TRUST", the old form.
 */
const NPS_NEW_NAME = /^(?!NPS\b)([A-Z][A-Za-z0-9&.'-]*(?:\s+[A-Z][A-Za-z0-9&.'-]*){0,3})\s+NPS\s+(?!TRUST\b)\S/;
const NPS_CLASS = /\bSCHEME\s+([ECGA])\b/i;

/**
 * A deposits heading: the whole line, and nothing else, says so. "SBI Fixed
 * Deposit Fund" in a folio is not one.
 *
 * CASJAN-3 · No depository has published the section's layout (searched
 * 03-12-2026: NSDL, CDSL, and the news of RBI's statement of 07-10-2026 say
 * only that deposits come through Account Aggregators from about 01-01-2027).
 * So the heading may be any of the plain ways of saying it: "Bank Deposits",
 * "Deposit Accounts", "Fixed Deposits", "Term Deposits", "Bank Deposit
 * Accounts", "Deposits held with banks", with "as on <date>" or a note of
 * where it came from ("(through Account Aggregator)") after it.
 */
const DEPOSIT_START = new RegExp(
  String.raw`^\s*(?:summary\s+of\s+|details\s+of\s+)?(?:your\s+)?` +
  String.raw`(?:(?:bank\s+)?deposit(?:s|\s+accounts?)|(?:fixed|term|recurring)\s+deposits|bank\s+deposit\s+accounts?|deposits\s+(?:held\s+)?with\s+banks?)` +
  String.raw`(?:\s+(?:held|details|summary|holdings?|statement))?` +
  // Where it came from, and its date, in either order.
  String.raw`(?:\s*(?:[-–(]?\s*(?:through|via|from)\s+(?:the\s+)?account\s+aggregators?\s*\)?|(?:as\s+on|as\s+of)\s+\S+)){0,2}\s*$`,
  "i",
);

/** The start of something else: a demat account, a folio, an AMC, an ISIN row. */
const OTHER_SECTION = /^\s*(?:DP\s*Name|BO\s*ID|DP\s*ID|folio\s*(?:no\.?|number)?\s*:)|asset\s+management|mutual\s+fund\s*$|^\s*IN[EF][A-Z0-9]{9}\b/i;

const HOLDING_HEADING = /holding\s+statement\s+as\s+on/i;
const ISIN_ROW = /^\s*IN[EF][A-Z0-9]{9}\b/;

// ---------------------------------------------------------------------------
// The reader
// ---------------------------------------------------------------------------

export function takeCasSections(lines: string[]): CasSections {
  const nps: CasNpsAccount[] = [];
  const deposits: CasDeposit[] = [];
  const notRead: CasNotRead[] = [];
  const rest: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (NPS_START.test(line)) {
      i = readNps(lines, i, nps, notRead);
      continue;
    }
    if (DEPOSIT_START.test(line)) {
      i = readDeposits(lines, i, deposits, notRead);
      continue;
    }
    rest.push(line);
    i++;
  }
  return { nps, deposits, notRead, rest };
}

// ---------------------------------------------------------------------------
// NPS
// ---------------------------------------------------------------------------

interface RowBuffer { name: string[]; pfm: string[]; figures: number[]; lines: string[] }

/** Reads one NPS section from `start`; returns the index of the first line it did not take. */
function readNps(lines: string[], start: number, out: CasNpsAccount[], notRead: CasNotRead[]): number {
  const account: CasNpsAccount = { pranLast4: null, cra: null, asOn: null, reportedValue: null, schemes: [] };
  out.push(account);
  let mode: "head" | "txn" | "holding" = "head";
  let row: RowBuffer | null = null;
  /*
   * W23-15 · What the holding table's column headings name. A row with two
   * figures is read as units and NAV; under headings that name a value and no
   * NAV ("Units / Value") the second figure is the value, and 100.0000 units
   * beside 2,000.00 became ₹2,00,000. Such a row goes to "not read".
   */
  const headings = { value: false, nav: false };

  const identify = (text: string): void => {
    const pran = PRAN.exec(text);
    if (pran && !account.pranLast4) {
      const digits = pran[1]!.replace(/\D/g, "");
      if (digits.length >= 4) account.pranLast4 = digits.slice(-4);
    }
    const cra = CRA.exec(text);
    if (cra && !account.cra) account.cra = (cra[1] ?? cra[2])!.toUpperCase();
  };

  const flush = (): void => {
    if (!row) return;
    const scheme = buildScheme(row, headings);
    if (typeof scheme === "string") {
      notRead.push({ section: "nps", line: maskDigits(row.lines.join(" / ")), reason: scheme });
    } else {
      account.schemes.push(scheme);
    }
    row = null;
  };

  let i = start;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    const text = line.trim();
    if (text === "") continue;

    // A second PRAN is a second account.
    if (i > start && NPS_START.test(text)) {
      const pran = PRAN.exec(text)?.[1]?.replace(/\D/g, "").slice(-4) ?? null;
      if (pran && account.pranLast4 && pran !== account.pranLast4) break;
      identify(text);
      continue;
    }
    if (i === start) { identify(text); continue; }

    // Something else begins. A holding table that never printed its total
    // ends here too, and its last row is read with what it had.
    if (OTHER_SECTION.test(text) || DEPOSIT_START.test(text)) break;
    if (mode === "holding" && HOLDING_HEADING.test(text) && !npsTableFollows(lines, i)) break;

    if (/statement\s+of\s+transactions/i.test(text)) { flush(); mode = "txn"; continue; }

    if (HOLDING_HEADING.test(text)) {
      // The demat holding table carries the same heading. Only take this one
      // if what follows is NPS, and leave a demat table for its own reader.
      if (!npsTableFollows(lines, i)) break;
      flush();
      mode = "holding";
      headings.value = false;
      headings.nav = false;
      account.asOn = readDate(text.slice(text.search(HOLDING_HEADING))) ?? account.asOn;
      continue;
    }

    if (/portfolio\s+value/i.test(text)) {
      flush();
      const figure = /portfolio\s+value[^\d]*([\d,]+\.\d+)/i.exec(text);
      if (figure) account.reportedValue = safePaise(Number(figure[1]!.replace(/,/g, "")));
      account.asOn = account.asOn ?? readDate(text);
      if (mode === "holding") { i++; break; }
      continue;
    }

    if (mode === "txn") {
      if (DATE.test(text.slice(0, 12))) {
        notRead.push({
          section: "nps", line: maskDigits(text),
          reason: "NPS transactions are not imported; the holding they add up to is.",
        });
      }
      continue;
    }

    if (mode !== "holding") continue;

    const parts = cells(line);
    const figures = parts.map((c) => readFigure(c.text)).filter((n): n is number => n !== null);
    const allWords = parts.filter((c) => readFigure(c.text) === null).map((c) => c.text);
    // CASJAN-2 · A scheme ID in a column of its own leads the row; it is read
    // from the row's lines, and is neither the name nor the fund manager.
    const idCell = /^SM\d{6}$/.test(allWords[0] ?? "");
    const words = idCell ? allWords.slice(1) : allWords;
    const joined = words.join(" ");

    // W23-15 · What the headings name, on any line of words that carries a
    // column word and is not a scheme's own row.
    if (figures.length === 0 && /\b(?:units?|nav|value|price)\b/i.test(joined) && !/^NPS\s*TRUST/i.test(joined)) {
      if (/\bnav\b|net\s+asset\s+value|\bprice\b/i.test(joined)) headings.nav = true;
      if (/\bvalue\b/i.test(joined.replace(/net\s+asset\s+value/gi, " "))) headings.value = true;
    }

    // Column headings, and nothing else on the line.
    if (figures.length === 0 && /^(?:scheme(?:\s+name)?|fund\s+manager|pfm|units?|nav|value|tier|\(?[`₹]\)?|\s)+$/i.test(joined)) {
      continue;
    }

    const complete = row !== null && (row as RowBuffer).figures.length >= 2 &&
      (NPS_TIER.test((row as RowBuffer).name.join(" ")) || NPS_NEW_NAME.test((row as RowBuffer).name.join(" ")));
    const startsRow =
      /^NPS\s*TRUST/i.test(words[0] ?? "") ||
      idCell || ((row === null || complete) && NPS_NEW_NAME.test(words[0] ?? "")) ||
      (row === null && NPS_ROW_TEXT.test(joined) && /PENSION\s+FUND|SCHEME\s+[ECGA]\b/i.test(joined)) ||
      (complete && words.length > 0 && (NPS_CLASS.test(joined) || /PENSION\s+FUND/i.test(joined)));

    if (startsRow) {
      flush();
      row = { name: [], pfm: [], figures: [], lines: [] };
    }
    if (row && (startsRow || NPS_ROW_TEXT.test(joined) || (words.length === 0 && figures.length > 0))) {
      const r: RowBuffer = row;
      if (words[0] !== undefined) r.name.push(words[0]);
      r.pfm.push(...words.slice(1));
      r.figures.push(...figures);
      r.lines.push(text);
      continue;
    }
    // Furniture across a page break is skipped; anything with a figure is not.
    if (figures.length > 0) {
      notRead.push({ section: "nps", line: maskDigits(text), reason: "In the NPS holding, but not a scheme row this app recognises." });
    }
  }
  flush();

  if (account.schemes.length === 0 && account.reportedValue !== null) {
    notRead.push({
      section: "nps", line: `NPS total ${(account.reportedValue / 100).toFixed(2)}`,
      reason: "The statement gives an NPS total, but no scheme in it could be read.",
    });
  }
  return i;
}

/** Whether the table under a holding heading at `at` is NPS rather than demat. */
function npsTableFollows(lines: string[], at: number): boolean {
  for (let j = at + 1; j < lines.length && j < at + 200; j++) {
    const text = lines[j]!;
    if (ISIN_ROW.test(text)) return false;
    if (/NPS\s*TRUST|\bTIER\s*[-\s]*(?:I{1,2}|[12])\b/i.test(text) || NPS_NEW_NAME.test(text.trim())) return true;
    if (/portfolio\s+value/i.test(text)) return false;
  }
  return false;
}

/** A scheme from its row, or why it could not be read. */
function buildScheme(row: RowBuffer, headings: { value: boolean; nav: boolean } = { value: false, nav: false }): CasNpsScheme | string {
  const asPrinted = row.name.join(" ").replace(/\s+/g, " ").trim();
  const schemeId = NPS_SCHEME_ID.exec(row.lines.join(" "))?.[1] ?? null;
  // The ID, when it is a column of its own, is not part of the name.
  const name = asPrinted.replace(NPS_SCHEME_ID, "").replace(/^[\s\-–:|]+|[\s\-–:|]+$/g, "").replace(/\s+/g, " ");
  const newStyle = NPS_NEW_NAME.exec(name);
  const tierMatch = NPS_TIER.exec(name) ?? NPS_TIER.exec(row.lines.join(" "));
  // A name in the new form with no tier is Tier I: the circular gives Tier I no suffix.
  if (!tierMatch && !newStyle) return "No tier (I or II) is printed for this scheme.";
  if (row.figures.length < 2) return "The units or the NAV is missing.";
  if (row.figures.length === 2 && headings.value && !headings.nav) {
    return "Two figures under column headings that name a value and no NAV: the second may be the value, not the NAV.";
  }
  const [units, nav, printed] = row.figures as [number, number, number | undefined];
  const computed = units * nav;
  if (printed !== undefined && Math.abs(computed - printed) > Math.max(1, printed * 0.01)) {
    return "Units × NAV does not come to the value printed beside them.";
  }
  if (row.figures.length > 3) return "More figures than units, NAV and value: the columns are not clear.";
  if (row.figures.some((f) => f < 0)) return "A figure is printed as negative, which units, a NAV or a value cannot be.";
  const value = safePaise(printed ?? computed);
  if (value === null || !Number.isSafeInteger(Math.round(units * 10_000)) || !Number.isSafeInteger(Math.round(nav * 1_000_000))) {
    return "A figure is too large to be a real holding.";
  }
  const tier: CasNpsTier = tierMatch && /^(II|2)$/i.test(tierMatch[1]!) ? "II" : "I";
  const pfmText = row.pfm.join(" ").replace(/\s+/g, " ").trim();
  const fromName = /A\/C\s+(.+?PENSION\s+FUNDS?(?:\s+MANAGEMENT)?(?:\s+(?:CO(?:MPANY)?\.?|PRIVATE))*(?:\s+(?:LIMITED|LTD\.?))?)/i.exec(name)?.[1];
  return {
    name,
    schemeId,
    pfm: pfmText !== "" ? pfmText : fromName?.trim() ?? newStyle?.[1] ?? null,
    schemeClass: (NPS_CLASS.exec(name)?.[1]?.toUpperCase() ?? null) as CasNpsClass | null,
    tier,
    units: Math.round(units * 10_000),
    nav: Math.round(nav * 1_000_000),
    value,
  };
}

// ---------------------------------------------------------------------------
// Bank deposits
// ---------------------------------------------------------------------------

type DepositField = "bank" | "account" | "type" | "balance" | "principal" | "rate" | "maturity" | "ignore";

/** Header words for each column, and the labels a "Label : value" block uses. */
const FIELD_WORDS: [DepositField, RegExp][] = [
  // CASJAN-3 · Columns that are not read, kept so their cells are not taken
  // for the nearest column that is: what the deposit pays at maturity is not
  // its balance, and a holder's name is not the bank's.
  ["ignore", /^(?:maturity\s+(?:amount|value)|(?:opening|open|start)\s+date|date\s+of\s+(?:opening|deposit)|(?:account\s+)?holders?(?:\s+name)?|holding|nominee|ifsc|branch|tenure|period|ckyc|status)/i],
  ["principal", /^(?:principal|deposit\s+amount|amount\s+deposited)/i],
  ["balance", /^(?:balance|current\s+(?:balance|value)|closing\s+balance|value|outstanding|market\s+value|amount)/i],
  ["rate", /^(?:(?:interest\s+)?rate|roi|rate\s+of\s+interest)/i],
  ["maturity", /^maturity/i],
  ["type", /^(?:(?:deposit|account)\s+type|type|product)/i],
  ["account", /^(?:(?:masked\s+)?account\s*(?:no\.?|number)?|(?:masked\s+)?a\/c\s*(?:no\.?)?)/i],
  ["bank", /^(?:bank(?:\s+name)?|institution|fip)/i],
];

function fieldOf(label: string): DepositField | null {
  const t = label.trim();
  for (const [field, re] of FIELD_WORDS) if (re.test(t)) return field;
  return null;
}

function depositType(raw: string): CasDepositType | null {
  // Account Aggregator names its kinds TERM_DEPOSIT, RECURRING_DEPOSIT, SAVINGS, CURRENT.
  const text = raw.replace(/_/g, " ");
  if (/\b(?:fixed|term)\s+deposit|\bFD\b|\bTD\b|\bTDR\b|\bSTDR\b/i.test(text)) return "fd";
  if (/\brecurring|\bRD\b/i.test(text)) return "rd";
  if (/\bsavings?\b|\bSB\b|\bSA\b/i.test(text)) return "savings";
  if (/\bcurrent\b|\bCA\b/i.test(text)) return "current";
  return null;
}

/** "XXXXXXXX1234", "XX-1234", "****5678", "ending 1234". */
const MASKED = /(?:[Xx*•]{2,}[-\s]?)+(\d{3,6})\b|\bending\s+(?:in\s+)?(\d{4})\b|\b\d{6,}\b/;

function last4Of(text: string): string | null {
  const m = MASKED.exec(text);
  if (!m) return null;
  const digits = (m[1] ?? m[2] ?? m[0]).replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

interface DepositDraft {
  bank?: string; account?: string; type?: string; balance?: string;
  principal?: string; rate?: string; maturity?: string; line: string;
}

function readDeposits(lines: string[], start: number, out: CasDeposit[], notRead: CasNotRead[]): number {
  let asOn = readDate(lines[start]!);
  let header: { field: DepositField; at: number }[] | null = null;
  let block: DepositDraft | null = null;

  const finish = (draft: DepositDraft): void => {
    const result = buildDeposit(draft, asOn);
    if (typeof result === "string") notRead.push({ section: "deposits", line: maskDigits(draft.line), reason: result });
    else out.push(result);
  };
  const closeBlock = (): void => { if (block) finish(block); block = null; };

  let i = start + 1;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    const text = line.trim();
    if (text === "") continue;
    if (NPS_START.test(text) || HOLDING_HEADING.test(text) || OTHER_SECTION.test(text) || DEPOSIT_START.test(text)) break;
    if (/^(?:grand\s+)?total\b|portfolio\s+value/i.test(text)) { i++; break; }
    if (/^as\s+(?:on|of)\b/i.test(text)) { asOn = readDate(text) ?? asOn; continue; }

    const parts = cells(line);

    // "Label : value" pairs, one or several to a line.
    const pairs = parts.map((c) => /^([A-Za-z/ .()₹%]+?)\s*:\s*(.+)$/.exec(c.text)).filter((m): m is RegExpExecArray => m !== null);
    if (pairs.length > 0 && pairs.length === parts.length) {
      for (const pair of pairs) {
        const field = fieldOf(pair[1]!);
        if (!field || field === "ignore") continue;
        if (field === "bank") closeBlock();
        block ??= { line: "" };
        block[field] = pair[2]!.trim();
        block.line = block.line ? `${block.line}; ${pair[0]}` : pair[0]!;
      }
      continue;
    }
    closeBlock();

    // A header row: column words, no figures.
    const fields = parts.map((c) => ({ field: fieldOf(c.text), at: c.at }));
    if (parts.every((c) => readFigure(c.text) === null) &&
        fields.filter((f) => f.field && f.field !== "ignore").length >= 2) {
      // A heading this reader does not know is a column too, kept so its cells
      // are not handed to the nearest one it does.
      header = fields.map((f) => ({ field: f.field ?? "ignore", at: f.at }));
      continue;
    }

    const figures = parts.filter((c) => readFigure(c.text) !== null);
    if (figures.length === 0) {
      /*
       * WEALTH-71 (23-12-2026) · A row that carries an account number but no
       * figure with a decimal point ("Fictional Bank  XXXX4321  Fixed Deposit
       * 100000  7  15-06-2028  103512") is a deposit whose amounts are printed
       * whole. It was skipped here with the wording, so the deposit was in
       * neither the list nor "not read". A whole number is not taken for a
       * balance (it could as well be a tenure or a reference), but the row is
       * shown with the reason.
       */
      if (last4Of(text) !== null) {
        notRead.push({
          section: "deposits", line: maskDigits(text),
          reason: "No amount with paise (a decimal point) is printed on this row, so its balance could not be read.",
        });
      }
      // Otherwise wording under the table or a wrapped bank name: nothing to read.
      continue;
    }

    const draft: DepositDraft = { line: text };
    if (header) {
      for (const c of parts) {
        // The nearest column heading to where the cell starts.
        let best: { field: DepositField; at: number } | null = null;
        for (const h of header) if (!best || Math.abs(h.at - c.at) < Math.abs(best.at - c.at)) best = h;
        if (!best || best.field === "ignore") continue;
        draft[best.field] = draft[best.field] ? `${draft[best.field]} ${c.text}` : c.text;
      }
    } else {
      // No header to say which figure is which. One figure can only be the
      // balance; more than one is a guess this does not make.
      if (figures.length > 1) {
        notRead.push({
          section: "deposits", line: maskDigits(text),
          reason: "Several figures and no column headings: which is the balance is not clear.",
        });
        continue;
      }
      /*
       * WEALTH-80 (30-12-2026) · The one figure with a decimal point is the
       * balance only if nothing else on the row could be. "Fictional Bank
       * XXXX4321  Fixed Deposit  100000  7.10%  15-06-2028  103512" printed
       * its amounts whole, and the rate was taken for the balance: a ₹1,03,512
       * deposit read as ₹7.10. A percentage is a rate, and a whole number
       * beside a masked account number (or two of them) is an amount printed
       * without paise, so which is the balance is not clear.
       */
      const whole = parts.filter((c) => /^[₹`]?\d[\d,]*$/.test(c.text));
      const maskedCell = parts.some((c) => /[Xx*•]{2,}[-\s]?\d{3,6}\b/.test(c.text));
      /*
       * WEALTH-90 (31-12-2026) · The whole-rupee amount is not always a cell
       * of bare digits beside a masked number. "Other Bank Ltd  A/c
       * 123456789012  Savings  3.50  52310" has its account number in a cell
       * with a label, so the one whole cell passed as the account number and
       * the row read as a Rs 3.50 deposit; "XXXXXX9876  Fixed Deposit  7.25
       * Rs. 52310" and "52310/-" were not whole cells at all (Rs 7.25). So,
       * with the account number and any date taken out, a whole number of
       * three digits or more left anywhere on the row is an amount printed
       * without paise.
       */
      const leftover = text
        .replace(MASKED, " ")
        .replace(/\b\d{1,2}[-/. ](?:\d{1,2}|[A-Za-z]{3,9})[-/., ]+\d{2,4}\b/g, " ");
      const wholeAmount = leftover.split(/\s+/)
        .some((t) => /^(?:₹|`|Rs\.?|INR)?\d[\d,]*(?:\/-)?$/i.test(t) && t.replace(/\D/g, "").length >= 3);
      if (figures[0]!.text.endsWith("%") || wholeAmount || (whole.length > 0 && (maskedCell || whole.length > 1))) {
        notRead.push({
          section: "deposits", line: maskDigits(text),
          reason: "Amounts printed without paise and no column headings: which figure is the balance is not clear.",
        });
        continue;
      }
      draft.balance = figures[0]!.text;
      draft.account = text;
      draft.type = text;
      draft.bank = parts.filter((c) => readFigure(c.text) === null).map((c) => c.text)[0];
    }
    finish(draft);
  }
  closeBlock();
  return i;
}

function buildDeposit(draft: DepositDraft, asOn: IsoDate | null): CasDeposit | string {
  const everything = [draft.bank, draft.account, draft.type].filter(Boolean).join(" ");
  const bankText = (draft.bank ?? "")
    .replace(MASKED, " ")
    .replace(/\b(?:fixed|term|recurring)\s+deposit\b|\bsavings?\b|\bcurrent\b|\b(?:FD|RD|SB|TD|CA)\b/gi, " ")
    .replace(/\s+/g, " ").trim();
  if (!/[A-Za-z]{2}/.test(bankText)) return "No bank name could be read.";
  const last4 = last4Of(draft.account ?? everything);
  if (!last4) return "No account number (or its last four digits) could be read.";
  const type = depositType(draft.type ?? everything) ?? depositType(everything);
  if (!type) return "The kind of deposit (FD, RD, savings or current) is not printed.";
  const balance = draft.balance !== undefined ? readFigure(draft.balance.split(/\s+/).pop()!) : null;
  if (balance === null) return "The balance could not be read.";
  const principal = draft.principal !== undefined ? readFigure(draft.principal) : null;
  if (balance < 0 || (principal !== null && principal < 0)) {
    return "The balance or the principal is printed as negative, which a deposit cannot be.";
  }
  const balancePaise = safePaise(balance);
  const principalPaise = principal === null ? null : safePaise(principal);
  if (balancePaise === null || (principal !== null && principalPaise === null)) {
    return "The balance or the principal is too large to be a real deposit.";
  }
  const rateText = draft.rate?.replace(/%|p\.?a\.?/gi, "").trim();
  const rate = rateText ? Number(rateText) : NaN;
  return {
    bank: bankText,
    type,
    last4,
    balance: balancePaise,
    principal: principalPaise,
    // An interest rate is a small positive number; anything else was not one.
    rateBp: Number.isFinite(rate) && rate > 0 && rate <= 25 ? Math.round(rate * 100) : null,
    maturity: draft.maturity ? readDate(draft.maturity) : null,
    asOn,
  };
}
