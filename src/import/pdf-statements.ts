/**
 * `04` §3.3 · PDF statement parsing for HDFC, ICICI, Axis and SBI.
 *
 * The PDF reader already exists (`src/pdf/`, built for the CAS). This is the
 * layer above it: recognise which bank produced a statement, and pull
 * transaction rows out of its particular table.
 *
 * Every parser here produces the same `RawRecord[]` the CSV parser produces, so
 * everything downstream — dedupe, rules, the review queue, the auto-approve
 * gate — is untouched. That is `04` §1's whole point: *"adding email or SMS
 * parsing later changes nothing downstream, because they produce the same raw
 * records and land in the same review queue."* A PDF is just another source.
 *
 * ---
 *
 * **The running balance decides the sign, not the column position.**
 *
 * The first version of this read each figure's position and matched it to the
 * table heading it sat under. That is the obvious approach and it is wrong,
 * which only became clear against a real statement: across 848 rows of an Axis
 * account, debit figures occupied character columns 67–85 and credit figures
 * 81–99. **They overlap.** The columns are right-aligned to a ragged edge, so
 * a ₹640 debit sits further right than a ₹2,500 debit and lands squarely under
 * the "Credit" heading. Position cannot decide, and a parser that thinks it can
 * inverts roughly half the transactions while looking completely healthy.
 *
 * The balance column can. Every Indian bank statement prints a running balance,
 * and the movement between two rows *is* the amount, sign included. On that
 * same file it resolved 845 of 848 rows to the exact printed figure. It is the
 * statement checking itself, and it needs no assumption about layout at all.
 *
 * So: balance movement first, column position as the fallback for a statement
 * with no balance column, and the printed figure used to **verify** the
 * movement rather than to derive it. Where the two disagree the row is reported
 * rather than guessed (IL3).
 */

import { calendarDate, fullYear, monthFromName, type IsoDate } from "../core/dates.ts";
import { wellGrouped, type Paise } from "../core/money.ts";
import type { RawRecord, ParseError, ParseResult } from "./csv.ts";
import { readDocument, expandObjectStreams } from "../pdf/objects.ts";
import { decryptDocument, isEncrypted, WrongPassword } from "../pdf/decrypt.ts";
import { extractText } from "../pdf/text.ts";

export { WrongPassword };

export type BankId =
  | "hdfc" | "icici" | "axis" | "sbi"
  | "union" | "canara" | "yes" | "indusind" | "kotak" | "rbl" | "hsbc" | "sc"
  /** Contract notes and funds statements from a broker, not a bank. */
  | "broker";

export interface BankProfile {
  id: BankId;
  name: string;
  /**
   * What the household will actually be typing into the password box. Taken
   * from the banks' own emails, because "it is usually your PAN" is the
   * difference between an import that works and one that is abandoned.
   */
  passwordHint: string;
  /** Phrases that identify the producer. All must be absent to rule it out. */
  signatures: RegExp[];
}

export const BANKS: BankProfile[] = [
  {
    id: "hdfc",
    name: "HDFC Bank",
    passwordHint:
      "Usually your customer ID, or the first four letters of your name in " +
      "capitals followed by your date of birth as DDMM.",
    // An IFSC prefix is the one identifier a statement cannot be vague about,
    // and it survives a letterhead that is just the customer's address.
    signatures: [/HDFC\s*BANK/i, /hdfcbank\.com/i, /\bIFSC\b[^\n]{0,24}?\bHDFC\d/i],
  },
  {
    id: "icici",
    name: "ICICI Bank",
    passwordHint:
      "All letters in lower case, no spaces or salutation — usually the first " +
      "four letters of your name followed by your date of birth as DDMM.",
    signatures: [/ICICI\s*Bank/i, /icicibank\.com/i, /\bIFSC\b[^\n]{0,24}?\bICIC\d/i],
  },
  {
    id: "axis",
    name: "Axis Bank",
    passwordHint:
      "Account statement: the first four letters of your name in capitals, " +
      "followed by your 9-digit customer ID. Credit card statement: the first " +
      "four letters in lower case, followed by your date and month of birth as DDMM.",
    signatures: [
      /AXIS\s*BANK/i, /axisbank\.com/i,
      // UTIB is Axis's IFSC prefix, from the days it was UTI Bank.
      /\bIFSC\b[^\n]{0,24}?\bUTIB\d/i, /Statement\s+of\s+Axis\s+Account/i,
      // The monthly "Relationship Statement" names the bank nowhere above its
      // table: only its reward-points heading, and the IFSC printed as a cell
      // under an "IFSC Code" heading on the line above.
      /Axis\s*eDGE/i, /(?:^|\s{2})UTIB0[A-Z0-9]{6}(?=\s{2}|$)/m,
    ],
  },
  {
    id: "sbi",
    name: "State Bank of India",
    passwordHint:
      "Usually your date of birth as DDMMYYYY, or the password you set when " +
      "you registered for e-statements.",
    signatures: [
      /State\s*Bank\s*of\s*India/i, /\bSBI\b/, /onlinesbi/i,
      /\bIFSC\b[^\n]{0,24}?\bSBIN\d/i,
    ],
  },
];

/**
 * The rest of what arrives in this household's inbox.
 *
 * Added from a 180-day sweep. The password rules are quoted from each
 * institution's own statement email, which is the only place they are stated
 * accurately — Union Bank wants uppercase and Axis wants lowercase, and no
 * documentation anywhere says so.
 */
BANKS.push(
  {
    id: "union",
    name: "Union Bank of India",
    // Quoted: "first four characters of your name in uppercase followed by
    // Date/Month(DDMM) of your birth."
    passwordHint:
      "The first four characters of your name in CAPITALS, then your date and " +
      "month of birth as DDMM. For Ravi Kumar born 01/01/1970: RAVI0101.",
    signatures: [/Union\s*Bank\s*of\s*India/i, /unionbankofindia/i, /\bIFSC\b[^\n]{0,24}?\bUBIN\d/i],
  },
  {
    id: "canara",
    name: "Canara Bank",
    passwordHint:
      "Usually your date of birth as DDMMYYYY, or the first four letters of " +
      "your name in capitals followed by DDMM.",
    signatures: [/Canara\s*Bank/i, /canarabank\.com/i, /\bIFSC\b[^\n]{0,24}?\bCNRB\d/i],
  },
  {
    id: "yes",
    name: "YES Bank",
    passwordHint:
      "The first four letters of your name in capitals followed by your date " +
      "and month of birth as DDMM.",
    signatures: [/\bYES\s*BANK\b/i, /yesbank\.in/i, /\bIFSC\b[^\n]{0,24}?\bYESB\d/i],
  },
  {
    id: "indusind",
    name: "IndusInd Bank",
    passwordHint:
      "Usually your date of birth as DDMMYYYY, or the first four letters of " +
      "your name followed by DDMM.",
    signatures: [/IndusInd\s*Bank/i, /indusind\.com/i, /\bIFSC\b[^\n]{0,24}?\bINDB\d/i],
  },
  {
    id: "kotak",
    name: "Kotak Mahindra Bank",
    passwordHint:
      "The first four letters of your name in lower case followed by your " +
      "date and month of birth as DDMM.",
    signatures: [/Kotak\s*Mahindra/i, /kotak\.com/i, /\bIFSC\b[^\n]{0,24}?\bKKBK\d/i],
  },
  {
    id: "rbl",
    name: "RBL Bank",
    passwordHint:
      "The first four letters of your name in capitals followed by your date " +
      "of birth as DDMMYY — a two-digit year, unusually.",
    signatures: [/\bRBL\s*Bank/i, /rblbank\.com/i, /\bIFSC\b[^\n]{0,24}?\bRATN\d/i],
  },
  {
    id: "hsbc",
    name: "HSBC India",
    passwordHint:
      "Usually your date of birth as DDMMYYYY, or the password you set for " +
      "e-statements.",
    signatures: [/\bHSBC\b/i, /hsbc\.co\.in/i, /\bIFSC\b[^\n]{0,24}?\bHSBC\d/i],
  },
  {
    id: "sc",
    name: "Standard Chartered",
    // Quoted: "first 4 letters of your name as embossed on your credit card,
    // followed by your date of birth … DDMMYY … entered in uppercase".
    passwordHint:
      "The first four letters of your name as embossed on the card, in " +
      "capitals, then your date of birth as DDMMYY.",
    signatures: [/Standard\s*Chartered/i, /\bsc\.com\b/i, /\bIFSC\b[^\n]{0,24}?\bSCBL\d/i],
  },
  {
    id: "broker",
    name: "Your broker",
    // Quoted from Upstox: "use your PAN (in lowercase)".
    passwordHint: "Your PAN, in lower case.",
    signatures: [
      /UPSTOX\s*SECURITIES/i, /INDstocks|INDmoney/i, /Zerodha/i, /Groww/i,
      /Contract\s*Note/i,
    ],
  },
);

/**
 * Which bank an account is with, from what the household typed when they added
 * it — before a single byte of the statement has been read.
 *
 * `detectBank` reads the text, which is no use when the file is still locked:
 * the bank's own password rule is exactly what is needed to open it. The
 * account knows, so ask the account.
 */
export function bankForInstitution(institution: string | null | undefined): BankId | null {
  if (!institution) return null;
  const text = institution.trim();
  if (text === "") return null;
  for (const bank of BANKS) {
    if (bank.id === "broker") continue;
    if (bank.name.toLowerCase() === text.toLowerCase()) return bank.id;
    if (bank.signatures.some((pattern) => pattern.test(text))) return bank.id;
  }
  return null;
}

/**
 * Documents that arrive from a statement sender but are not a bank's.
 *
 * A mutual-fund statement prints the payout bank ("Bank Name : AXIS BANK",
 * an Axis IFSC), so detection took it for an Axis account and the parser read
 * a unit purchase as a payment. These belong to the portfolio importer, and an
 * exchange's funds-and-securities balance belongs nowhere: neither has a row
 * that is a movement of money in a bank account.
 */
/** What `nonBankDocument` calls a SafeGold statement, so its callers can send it to the gold importer. */
export const SAFEGOLD_STATEMENT = "a SafeGold statement";

/**
 * IMP-35 · What `nonBankDocument` calls the statement SafeGold mails for gold
 * bought through a partner bank's app (Axis Bank's, until it moved its
 * customers' gold to SafeGold): one balance, no wallet, no transactions.
 */
export const SAFEGOLD_DISTRIBUTOR_BALANCE = "a SafeGold balance held through a partner bank";

const NOT_A_BANK: { pattern: RegExp; what: string }[] = [
  { pattern: /\bFolio\s*(?:No|Number)\b/i, what: "a mutual fund statement" },
  { pattern: /\bAdvisor\s*\/\s*Distributor\b|\bARN\s*Code\b|\bEUIN\b/i, what: "a mutual fund statement" },
  { pattern: /Consolidated\s+Account\s+Statement/i, what: "a consolidated account statement (CAS)" },
  { pattern: /funds\s+and\s+securities\s+balances?\b|\bNSE\/INSP\//i, what: "an exchange's funds and securities balance" },
  // IMP-32 · Digital gold: grams bought and sold, read by `safegold.ts`.
  { pattern: /Gold\s+Wallet\s+Balance/i, what: SAFEGOLD_STATEMENT },
  // After the wallet: a wallet statement prints "…SafeGold Distributors" too.
  { pattern: /Gold\s+Balance\s+with\s+SafeGold\s+Distributor\b/i, what: SAFEGOLD_DISTRIBUTOR_BALANCE },
];

export function nonBankDocument(text: string): string | null {
  const head = text.split("\n").filter((line) => findDate(line) === null).slice(0, 40).join("\n");
  return NOT_A_BANK.find((n) => n.pattern.test(head))?.what ?? null;
}

export function detectBank(text: string): BankProfile | null {
  if (nonBankDocument(text) !== null) return null;
  /*
   * Everything above the first transaction row decides.
   *
   * Not "the first dozen lines": a real Axis statement opens with the
   * customer's postal address, and the only thing naming the bank is the IFSC
   * code eight lines down and the account line below that. And not the whole
   * document, because "UPI-DMART-dmart@hdfcbank" appears in ICICI statements
   * every month and a narration must never decide the producer.
   */
  /*
   * The head is the first stretch of the document with its **transaction rows
   * removed**, rather than everything before the first row.
   *
   * Both halves matter. Excluding rows is what stops a narration deciding:
   * "UPI-DMART-dmart@hdfcbank" appears in ICICI statements every month. And
   * looking past the first row is what finds Axis's "Relationship Statement",
   * which prints its first transaction four lines in and names the bank well
   * below that.
   */
  const lines = text.split("\n");
  const head = lines
    .filter((line) => findDate(line) === null)
    .slice(0, 40)
    .join("\n");

  /*
   * Matched against the text with its spaces removed as well as as-is.
   *
   * Some generators position every glyph individually, and the extractor then
   * reports what is genuinely there: "R elationship Statement", "A XIS BANK".
   * A signature written the way a human reads it would never match, and the
   * statement would be treated as coming from an unknown bank.
   */
  const squashed = head.replace(/\s+/g, "");

  return BANKS.find((bank) =>
    bank.signatures.some((s) => s.test(head) || s.test(squashed)),
  ) ?? null;
}

// ---------------------------------------------------------------------------
// Shared row parsing
// ---------------------------------------------------------------------------

/**
 * The four date shapes these statements use.
 *
 * Two-digit years are the trap: `01/04/26` is 2026, and treating it as 1926
 * puts the transaction a century out where no dedupe tier will ever see it.
 *
 * The calendar check is the shared one (`calendarDate`). This reader used to
 * accept any day up to 31 in any month, so "31/02/2026" became the string
 * "2026-02-31" — a date that does not exist, stored as though it did.
 */
export function parseStatementDate(raw: string): IsoDate | null {
  const text = raw.trim();

  const named = /^(\d{1,2})[-\s/]([A-Za-z]{3})[a-z]*[-\s/](\d{2,4})$/.exec(text);
  if (named) {
    const month = monthFromName(named[2]!);
    return month === null ? null : calendarDate(fullYear(named[3]!), month, Number(named[1]));
  }

  const numeric = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/.exec(text);
  if (numeric) return calendarDate(fullYear(numeric[3]!), Number(numeric[2]), Number(numeric[1]));

  return null;
}

/** `1,234.56`, `1,234.56 Cr`, `(1,234.56)`, `1,234.56 Dr`. */
export function parseStatementAmount(raw: string): { value: number; credit: boolean } | null {
  const text = raw.trim();
  if (text === "" || text === "-") return null;

  // The marker may sit straight against the figure: "1,200.00Cr". A `\b`
  // before it never matched there (0 and C are both word characters), so the
  // cell read as unrecognised, where CSV read the same text as ₹120 crore.
  // Both paths now agree it is a ₹1,200 credit (see `parseAmount`).
  const credit = /(?<![a-z])cr\.?$/i.test(text);
  const debit = /(?<![a-z])dr\.?$/i.test(text);
  const bracketed = /^\(.*\)$/.test(text);

  /*
   * A leading currency mark is stripped, including the letter "C".
   *
   * That is not a typo. HDFC's card statement embeds the rupee sign in a font
   * whose encoding maps it to code 0x43, so a faithful extractor reports
   * "C 491.00" where the page shows "₹ 491.00". Leaving it attached means the
   * cell is not recognised as money — so it lands in the payee instead, and
   * the row's sign is decided by the wrong rule.
   */
  const withoutCurrency = text
    .replace(/(?<![a-z])[cd]r\.?$/i, "")
    .replace(/^\s*(?:Rs\.?|INR|₹|C)\s*(?=[\d(])/i, "");

  // IMP-11 · Commas are read as grouping only when they group: "1,23" is a
  // mangled cell, refused as `parseAmount` refuses it, not ₹123.
  const grouped = withoutCurrency.replace(/[()\s₹]/g, "").replace(/^[-+]/, "");
  if (!wellGrouped(grouped.split(".")[0]!)) return null;

  const digits = withoutCurrency.replace(/[(),\s₹]/g, "");
  // A leading "+" is how HDFC marks a refund on a card, so it has to survive
  // as far as the sign logic rather than making the cell unreadable.
  if (!/^[-+]?\d*\.?\d+$/.test(digits)) return null;

  const value = Math.abs(Number(digits));
  if (!Number.isFinite(value)) return null;

  return { value, credit: credit && !debit && !bracketed };
}

/**
 * td 03-12 · The decimals this statement's figures are written with: 2, or 3
 * for an account in KWD, BHD or OMR, whose statement prints "12.345". Set by
 * `parseStatementText` for the length of one synchronous read (nothing in it
 * awaits), so every helper below sees the same figure shape.
 */
let fraction = 2;

/** `\.\d{2}` for a rupee statement, `\.\d{3}` for a dinar one. */
function cents(): string {
  return `\\.\\d{${fraction}}`;
}

/** The statement's figure in its minor units (paise, or fils). */
function toPaise(value: number): Paise {
  return Math.round(value * 10 ** fraction) as Paise;
}

/**
 * A statement line, split into columns.
 *
 * The PDF text extractor separates columns with two or more spaces (see
 * `src/pdf/text.ts`), which is the seam every parser below relies on.
 */
function columns(line: string): string[] {
  // A tab is one whitespace character but always a column boundary, so it is
  // widened before splitting — some generators emit tabs instead of spacing.
  return line
    .replace(/\t/g, "  ")
    .split(/\s{2,}/)
    .map((c) => c.trim())
    .filter((c) => c !== "");
}

interface RowShape {
  date: IsoDate;
  narration: string;
  reference: string | null;
  amount: Paise;
}

/**
 * Where each column sits on the line.
 *
 * This is the part that makes the whole module work, and it is worth being
 * explicit about why. Splitting a row on whitespace looks sufficient until an
 * **empty column vanishes**:
 *
 *     03/08/26  UPI-SWIGGY  431202847592  03/08/26  450.00        144550.00
 *     05/08/26  NEFT-SALARY  N123456789   05/08/26          145000.00  289550.00
 *
 * Both rows come back as "date, text, ref, date, figure, figure". Nothing in
 * that tells you the first row's ₹450 is a withdrawal and the second row's
 * ₹1,45,000 is a deposit — and getting it backwards does not fail loudly, it
 * silently inverts a transaction.
 *
 * So the header line is read once, the character offset of each heading is
 * recorded, and each figure is assigned to the column it is printed under.
 * `src/pdf/text.ts` preserves horizontal position precisely so this is
 * possible; it is the reason that extractor keeps positions at all.
 */
interface Span {
  start: number;
  end: number;
}

interface HeaderColumns {
  debit: Span | null;
  credit: Span | null;
  balance: Span | null;
  reference: Span | null;
}

const HEADINGS: { key: keyof HeaderColumns; patterns: RegExp[] }[] = [
  { key: "debit", patterns: [/withdrawal(\s+amt\.?|\s+amount)?/i, /\bdebit\b/i, /\bwithdrawals?\b/i] },
  { key: "credit", patterns: [/deposit(\s+amt\.?|\s+amount)?/i, /\bcredit\b/i, /\bdeposits?\b/i] },
  { key: "balance", patterns: [/closing\s+balance/i, /\bbalance\b/i] },
  { key: "reference", patterns: [/chq\.?\s*\/?\s*ref\.?\s*no/i, /cheque\s+number/i, /ref\s*no/i] },
];

/**
 * Find the table header and the span each column occupies.
 *
 * The **span**, not a single offset. Matching a figure to a heading by their
 * end positions compares the right edge of a six-character number against the
 * right edge of a seventeen-character phrase, which is only correct when the
 * bank right-aligns both — and they do not agree with each other about that.
 * A span survives either convention.
 */
/**
 * The same word, for a page that draws it in pieces.
 *
 * A generator that splits "27,333.00" into four runs splits "WITHDRAWALS" too,
 * and the layout leaves "WITH D RAWA LS" — with "DAT E", "DE POSITS" and
 * "BAL ANCE" beside it. The header is then unrecognisable, so no column is
 * known, so a row's figures cannot be told apart: the balance gets read as the
 * amount and every row comes out as the running total rather than the movement.
 *
 * That is worse than reading nothing, which is why the dates and figures below
 * are no use on their own. A statement is only readable when its header is.
 */
function piecedWord(word: string): string {
  // Up to three spaces between letters, because the pieces of a split word are
  // placed at their own columns and so are padded apart: the real header reads
  // "WITH  D RAWA  LS". Only ever used on a line that already looks like a
  // header and only when the strict pass found none.
  return word.split("").join("[ ]{0,3}");
}

/**
 * A pieced heading that is a word of its own, optionally plural.
 *
 * Unbounded, "debited" in a sentence of SBI Card's terms ("date of such EMI
 * plans shall be debited to the Credit Card") read as a Debit heading beside a
 * Credit one, that sentence became the table header, and every row was signed
 * by which of two prose words its figure sat under (PDF-3).
 */
function piecedHeading(word: string): RegExp {
  return new RegExp(`(?<![a-z])${piecedWord(word)}s?(?![a-z])`, "i");
}

const PIECED_HEADINGS: { key: keyof HeaderColumns; patterns: RegExp[] }[] = [
  { key: "debit", patterns: [piecedHeading("withdrawal"), piecedHeading("debit")] },
  { key: "credit", patterns: [piecedHeading("deposit"), piecedHeading("credit")] },
  { key: "balance", patterns: [piecedHeading("balance")] },
  { key: "reference", patterns: [new RegExp(piecedWord("refno"), "i")] },
];

const PIECED_DATE_HEADING = new RegExp(`\\b${piecedWord("date")}\\b`, "i");
const PIECED_MONEY_HEADING = new RegExp(
  [["withdrawal"], ["deposit"], ["debit"], ["credit"]].map(([w]) => piecedWord(w!)).join("|"),
  "i",
);

/**
 * Where a transaction table's left edge is, when the page puts something else
 * beside it.
 *
 * A header line that names a date, a description and an amount is the table
 * announcing itself, and the column its Date heading starts at is the column
 * the table starts at. Anything to the left belongs to another block.
 *
 * Zero unless the indent is real. A table that already starts at the left edge
 * is every other statement in the corpus, and slicing those at 0 changes
 * nothing — but returning a small offset for a table merely indented by a
 * space or two would shift every column for no reason.
 */
export function tableLeftEdge(lines: string[]): number {
  for (const line of lines) {
    if (!/\bdate\b/i.test(line)) continue;
    if (!/\b(description|particulars|narration|details|transaction)\b/i.test(line)) continue;
    if (!/\b(amount|withdrawal|deposit|debit|credit)\b/i.test(line)) continue;
    const at = line.search(/\bdate\b/i);
    if (at >= 8) return at;
    return 0;
  }
  return 0;
}

export function readHeader(lines: string[]): HeaderColumns | null {
  // Strict first; the pieced patterns are a second pass over the same lines, so
  // a statement that reads today cannot start reading differently tomorrow.
  return readHeaderWith(lines, /\bdate\b/i, /withdrawal|deposit|debit|credit/i, HEADINGS)
    ?? readHeaderWith(lines, PIECED_DATE_HEADING, PIECED_MONEY_HEADING, PIECED_HEADINGS);
}

function readHeaderWith(
  lines: string[],
  dateHeading: RegExp,
  moneyHeading: RegExp,
  headings: { key: keyof HeaderColumns; patterns: RegExp[] }[],
): HeaderColumns | null {
  for (const line of lines) {
    // A header names a date column and at least one money column.
    if (!dateHeading.test(line)) continue;
    if (!moneyHeading.test(line)) continue;

    const found: HeaderColumns = { debit: null, credit: null, balance: null, reference: null };
    for (const { key, patterns } of headings) {
      for (const pattern of patterns) {
        const match = pattern.exec(line);
        if (match && found[key] === null) {
          found[key] = { start: match.index, end: match.index + match[0].length };
          break;
        }
      }
    }

    /*
     * Both columns, or none.
     *
     * A single match is almost always a false positive — the words "credit
     * card" appear all over a card statement, and one stray hit put every
     * purchase on the credit side, turning ₹61,000 of spending into ₹61,000 of
     * income. A real debit/credit table names both.
     */
    if (found.debit !== null && found.credit !== null) return found;
  }
  return null;
}

/**
 * 01-01-2027 · A table headed by one Amount column and a Balance column.
 *
 * `readHeader` wants a debit and a credit heading, and with neither the last
 * figure of a row was taken for its amount. Under "Date  Narration  Amount
 * Balance" the last figure is the running balance, so "28/12/26 UPI/SWIGGY
 * 450.00 Dr 9,550.00" imported as ₹9,550.00 out, with no row error.
 *
 * Narrow on purpose. Every word of the line has to be a column-heading word,
 * with exactly one "Amount" and, after it, exactly one "Balance", a date and
 * a description heading. A summary line ("Payment Due Date  Total Amount Due
 * ...  Previous Balance", "Credit Limit", "Available Balance") carries a word
 * that is not on the list, and a sentence does too.
 */
const AMOUNT_BALANCE_WORDS = new Set([
  "sr", "sl", "s", "no", "date", "txn", "tran", "trans", "transaction", "value", "post", "posting",
  "description", "particulars", "narration", "details", "remarks",
  "ref", "reference", "number", "chq", "cheque",
  "amount", "balance", "closing", "running",
  "dr", "cr", "type", "inr", "rs", "in",
]);

export function hasAmountBalanceHeading(lines: string[]): boolean {
  for (const line of lines) {
    if (line.length > 240 || !/\bamount\b/i.test(line) || !/\bbalance\b/i.test(line)) continue;
    const words = line.toLowerCase().split(/[^a-z0-9₹]+/).filter((w) => w !== "" && w !== "₹");
    if (words.length > 16 || !words.every((w) => AMOUNT_BALANCE_WORDS.has(w))) continue;
    if (words.filter((w) => w === "amount").length !== 1) continue;
    if (words.filter((w) => w === "balance").length !== 1) continue;
    if (words.indexOf("amount") > words.indexOf("balance")) continue;
    if (!words.includes("date")) continue;
    if (!words.some((w) => /^(description|particulars|narration|details|remarks)$/.test(w))) continue;
    return true;
  }
  return false;
}

/**
 * Blank out anything that is a date, so the figure scan cannot mistake one for
 * money. `03/08/26` otherwise reads as the three numbers 3, 8 and 26, and the
 * 26 lands under whichever column heading happens to be nearest.
 *
 * Replaced with spaces rather than removed, because every offset after it has
 * to stay where it was.
 */
function maskDates(line: string): string {
  return line.replace(
    /\b\d{1,2}[-\s/](?:\d{1,2}|[A-Za-z]{3,9})[-\s/]\d{2,4}\b/g,
    (match) => " ".repeat(match.length),
  );
}

/** Every figure on a line, with the span of characters it occupies. */
/** What one amount looks like once the page's stray spaces are out of it. */
const ONE_AMOUNT = /^(?:Rs\.?|INR|₹|C)?\(?[-+]?\d[\d,]*(?:\.\d{1,2})?\)?(?:Cr|Dr)?\.?$/i;

function figuresWithOffsets(line: string): { text: string; start: number; end: number }[] {
  const out: { text: string; start: number; end: number }[] = [];
  const masked = maskDates(line);
  /*
   * The span a figure *might* occupy, single internal spaces included: a page
   * that draws "3,807.04" as "3,", "8", "07", ".04" leaves "3,807 .04" behind,
   * and read strictly that is ₹3,807 with four paise lost. Two spaces is never
   * part of a figure — a column is reached by padding — so "3,000.00      807.04"
   * cannot be swallowed whole.
   *
   * Generous on purpose, then checked: what the span contains has to still look
   * like one amount once the spaces are out, or the strict pattern reads the
   * span instead and the tolerance costs nothing.
   */
  /*
   * Spaces are allowed only *after* a mark that is present. Three optional
   * marks each followed by `\s*` let a run of spaces with no figure at its end
   * be divided among them every possible way, from every position in it: one
   * 500-space gap took half a minute.
   */
  const span =
    /(?:(?:Rs\.?|INR|₹|C)\s*)?(?:\(\s*)?(?:[-+]\s*)?\d(?:[\d,.]| (?=[\d,.]))*(?:\s*\))?(?:\s*(?:Cr|Dr)\.?)?/gi;
  const strict =
    /(?:(?:Rs\.?|INR|₹|C)\s*)?(?:\(\s*)?(?:[-+]\s*)?\d[\d,]*\.?\d*(?:\s*\))?(?:\s*(?:Cr|Dr)\.?)?/gi;

  const emit = (text: string, start: number, end: number) => {
    // A reference or account number is not a figure: it is a long digit run
    // with no decimal separator.
    if (!/[.,]/.test(text) && text.replace(/\D/g, "").length > 4) return;
    if (parseStatementAmount(text) === null) return;
    out.push({ text, start, end });
  };

  let match: RegExpExecArray | null;
  while ((match = span.exec(masked)) !== null) {
    const raw = match[0];
    const leading = raw.length - raw.trimStart().length;
    const start = match.index + leading;
    const end = match.index + raw.trimEnd().length;
    const closed = raw.trim().replace(/(?<=[\d,.]) (?=[\d,.])/g, "");

    /*
     * One amount, or two that happened to land a single space apart. The shape
     * decides: grouped digits, at most one decimal point, at most two places
     * after it. "1,234.56 789.00" fails it and is read strictly instead, so two
     * figures never silently become one enormous one.
     */
    if (ONE_AMOUNT.test(closed)) {
      emit(closed, start, end);
      continue;
    }
    strict.lastIndex = match.index;
    let inner: RegExpExecArray | null;
    while ((inner = strict.exec(masked)) !== null && inner.index < match.index + raw.length) {
      const innerLead = inner[0].length - inner[0].trimStart().length;
      emit(inner[0].trim(), inner.index + innerLead, inner.index + inner[0].trimEnd().length);
    }
  }
  return out;
}

/**
 * Where the date sits on a line, if it does.
 *
 * Found by regex rather than by taking the first column, because real
 * statements put things in front of it and around it:
 *
 *   `  1   11-02-2026   UPIAR/…`   — Union Bank prints a serial number first
 *   `17/03/2026| 23:08  PYU*Swiggy` — HDFC's card appends a time with a pipe
 *   `15/02/2026 UPI_ZOOMCAR IND`    — YES Bank uses a single space, so column
 *                                     splitting never separates them
 *
 * Only the first stretch of the line is searched: a date inside a narration
 * ("EMI due 05-09-2026") must not be mistaken for the transaction date.
 */
const DATE_ANYWHERE =
  /(\b\d{1,2}[-\s/](?:\d{1,2}|[A-Za-z]{3,9})[-\s/]\d{2,4}\b)/;

/**
 * The same date, for a page that draws it in pieces.
 *
 * Some generators emit one figure as several text runs — ICICI's savings
 * statement draws "27-03-2026" as "2", "7-03", "-202", "6" — and the layout
 * pass, which places each run at the column its position implies, leaves a
 * single space between them: "2 7-03 -202 6". Every date on the page stops
 * matching, so no line is recognised as a transaction, so the statement parses
 * to nothing while looking perfectly healthy. The file opened, the text is all
 * there, and it is unreadable one character at a time.
 *
 * A single space *between two digits* is the signature. Columns are reached by
 * padding, so a column boundary is a run of spaces, never one; and this pattern
 * is only ever tried on a line the strict one has already failed on, so a
 * statement that reads today cannot start reading differently tomorrow.
 *
 * The match keeps its place in the line. That matters more than it sounds:
 * repairing the *text* instead — closing the spaces up and re-reading — shifts
 * every column offset after it, and a parse that then reads the balance column
 * as the amount invents transactions that look entirely plausible.
 */
const PIECED_DAY = String.raw`\d(?: ?\d)?`;
const PIECED_YEAR = String.raw`\d(?: ?\d){1,3}`;
// A separator the page may have put a space on either side of, or a bare single
// space where the separator itself was drawn as its own run.
const PIECED_SEP = String.raw`(?: ?[-/] ?| )`;
const DATE_IN_PIECES = new RegExp(
  `(\\b${PIECED_DAY}${PIECED_SEP}(?:${PIECED_DAY}|[A-Za-z]{3,9})${PIECED_SEP}${PIECED_YEAR}\\b)`,
);

export function findDate(line: string, within = 46): {
  date: IsoDate; start: number; end: number;
} | null {
  // Measured from the first non-space character, not from column zero. HDFC's
  // card statement indents its table by forty characters, and a window fixed
  // to the left edge of the page never reaches the date.
  const indent = line.length - line.trimStart().length;
  const head = line.slice(indent, indent + within);

  /*
   * Strict first, and the pieced pattern only where the strict one produced
   * nothing readable. Both are tried because the strict pattern can *match* and
   * still not parse: on "0 1-03 -202 6" it takes "0 1-03" and stops, which is
   * not a date, and the line would be abandoned on the strength of a match that
   * was never any good.
   */
  let match: RegExpExecArray | null = null;
  let date: IsoDate | null = null;
  for (const pattern of [DATE_ANYWHERE, DATE_IN_PIECES]) {
    match = pattern.exec(head);
    if (!match) continue;
    // Spaces the page put inside the date, removed for reading only — the match
    // keeps its original start and end, so every other column stays put.
    date = parseStatementDate(match[1]!.replace(/(?<=\d)\s(?=[\d\-/])|(?<=[-/])\s(?=\d)/g, ""));
    if (date) break;
  }
  if (!match || !date) return null;

  // Anything before the date must be a serial number or blank — otherwise this
  // is prose that happens to contain a date.
  const before = head.slice(0, match.index).trim();
  if (before !== "" && !/^\d{1,4}[.)]?$/.test(before)) return null;

  return {
    date,
    start: indent + match.index,
    end: indent + match.index + match[1]!.length,
  };
}

/**
 * Lines that end a transaction table.
 *
 * Deliberately almost empty, and that is the lesson. The obvious candidates —
 * "Summary", "Closing Balance", "IMPORTANT INFORMATION" — all turned out to
 * appear *above* the transactions in at least one real statement: Axis prints
 * a Summary block and a closing-balance footnote first, HDFC's card leads with
 * IMPORTANT INFORMATION. Each one silently discarded every row of the file it
 * appeared in.
 *
 * What survives is the case with no ambiguity: Union Bank's "LINKED LOAN &
 * ADVANCES" appendix, whose rows carry a date and a balance and would
 * otherwise import as transactions worth ₹18 lakh.
 */
const TABLE_END = [
  /^linked\s+(casa|deposits|loan|lockers)/i,
  /^end\s+of\s+statement/i,
  // RBL closes with a "know your charges" legend whose specimen rows carry
  // dates and amounts — nine parse errors per statement until this line.
  /^sample\s+transactions?\b/i,
];

/**
 * A marker that says which way the money went, when there is no balance column
 * to work it out from.
 *
 * Credit cards need this: they print one amount column, and a refund is marked
 * with `Cr`, a leading `+`, or a minus sign depending on the issuer.
 */
function markedSign(line: string, from: number): 1 | -1 | null {
  const tail = line.slice(from);
  // Not `\bcr`: "40.00Cr" has no word boundary between the 0 and the C, and
  // a refund printed that way fell through to rule 4 as a purchase.
  if (/(?<![a-z])cr\.?\s*$/i.test(tail)) return 1;
  if (/(?<![a-z])dr\.?\s*$/i.test(tail)) return -1;
  // SBI Card prints a lone C or D in a column of its own after the amount
  // (its legend: "C=Credit ; D=Debit"). Unread, a payment imported as a
  // purchase (PDF-3).
  if (new RegExp(`\\d${cents()}\\s+C\\s*$`).test(tail)) return 1;
  if (new RegExp(`\\d${cents()}\\s+D\\s*$`).test(tail)) return -1;
  // ICICI prints a bare minus in front of a refund; HDFC a plus. Not one
  // glued to a word before it: "AMAZON PAY-  499.00" is a narration's
  // hyphen, and read as the minus a ₹499 purchase imported as a refund (IMP-2).
  if (/(?<![A-Za-z0-9])[+]\s*[₹C]?\s*[\d,]+\.\d{2}/.test(tail)) return 1;
  if (/(?<![A-Za-z0-9])-\s*[₹C]?\s*[\d,]+\.\d{2}/.test(tail)) return 1;
  return null;
}

/**
 * A statement row.
 *
 * `previousBalance` is what makes the sign trustworthy — see the module
 * header. The printed figure is used to *check* the balance movement, not to
 * derive it.
 */
function parseRow(
  line: string,
  header: HeaderColumns | null,
  previousBalance: number | null,
  continuation: string[],
  amountThenBalance = false,
  /** 01-01-2027 · Amount-then-balance because the table's own heading says so. */
  headed = false,
): {
  row: RowShape; balance: number | null; suspect: boolean;
  /** Whether the printed figure was checked against the balance movement, and how it came out. */
  movement: "agrees" | "disagrees" | null;
  raw: { date: string; amount: string };
} | {
  /** A headed amount-and-balance row whose direction nothing states. */
  unsigned: "first" | "still"; balance: number;
} | null {
  const found = findDate(line);
  if (!found) return null;

  const figures = figuresWithOffsets(line);
  if (figures.length === 0) return null;

  // Narration is what is left of the line after the date, once figures, dates
  // and bare reference numbers are taken out.
  const after = line.slice(found.end);
  // Zeros fill the column on rows the bank gave no reference; taken as one,
  // every such row of an amount was "the same event" to the strong dedupe tier.
  const referenceCell = columns(after)
    .find((c) => /^[A-Z]?\d{6,20}$/.test(c.trim()) && !/^0+$/.test(c.trim()));
  const own = columns(after)
    .filter((c) => parseStatementDate(c) === null)
    .filter((c) => findDate(c, c.length) === null)
    .filter((c) => c !== referenceCell)
    // Any cell *containing* a figure, not just one that parses cleanly as
    // money: HDFC prints a bullet glyph after the amount, and "491.00 l" is
    // not a number but is certainly not a payee either.
    .filter((c) => !/\d[\d,]*\.\d{2}/.test(c))
    .filter((c) => parseStatementAmount(c) === null)
    // SBI Card's lone C / D sign column, which says which way the money
    // went and is no part of who it went to (PDF-4) — and a Cr / Dr set a
    // few spaces after its figure, as Canara prints both its amount's and
    // its balance's ("… USED-  300.00  Dr  285.00  Dr" read "USED- Dr Dr",
    // PDF-7).
    .filter((c) => !/^(?:[CD]|Cr\.?|Dr\.?)$/i.test(c))
    // A stray time from "17/03/2026| 23:08", and column rules.
    .map((c) => c.replace(/^[|\s]+/, "").replace(/^\d{1,2}:\d{2}(:\d{2})?$/, ""))
    // A lone currency mark, sign or bullet left over once the figure beside it
    // was removed. Keeping them puts "C" and "+" in the payee name, which then
    // reaches payee matching and rules.
    .map((c) => c.replace(/[\s+*·•|]*(?:Rs\.?|INR|₹|C)?[\s+*·•|]*$/i, "").trim())
    .filter((c) => c.trim() !== "");

  const narration = [...continuation, ...own].join(" ").replace(/\s+/g, " ").trim();
  if (narration === "") return null;

  const value = (f: { text: string }): number | null =>
    parseStatementAmount(f.text)?.value ?? null;

  // Figures with paise are money. A trailing branch code — Axis prints "1460"
  // after the balance — is a bare integer, and reading it as a balance would
  // corrupt every row after it.
  const withPaise = figures.filter((f) => new RegExp(`${cents()}\\b`).test(f.text));
  const money = withPaise.length > 0 ? withPaise : figures;

  // A balance column only exists if the header says so. Without that, the last
  // figure is the amount, not a running total — unless the layout is known to
  // print one after every amount (Canara's card, whose headings name no debit
  // or credit column for `readHeader` to find).
  const hasBalance = (header?.balance != null || amountThenBalance) && money.length >= 2;
  const balanceFigure = hasBalance ? money[money.length - 1]! : null;
  const balance = balanceFigure ? balanceOf(balanceFigure.text) : null;

  const amountFigure = hasBalance
    ? money[money.length - 2] ?? null
    : money[money.length - 1] ?? null;
  const printed = amountFigure ? value(amountFigure) : null;

  let amount: number | null = null;
  let suspect = false;
  let movement: "agrees" | "disagrees" | null = null;

  // The amount's own Cr / Dr, for a headed amount-and-balance table. Not the
  // line's last marker, which there is the balance's.
  const ownSign: 1 | -1 | null = !headed || !amountFigure ? null
    : /(?<![a-z])cr\.?$/i.test(amountFigure.text.trim()) ? 1
    : /(?<![a-z])dr\.?$/i.test(amountFigure.text.trim()) ? -1
    : null;

  // 1 · The balance moved. That movement is the amount, sign and all.
  if (balance !== null && previousBalance !== null) {
    const unit = 10 ** fraction;
    const moved = Math.round((balance - previousBalance) * unit) / unit;
    if (moved !== 0) {
      amount = moved;
      movement = "agrees";
      if (printed !== null && Math.abs(Math.abs(moved) - printed) > 1.1 / unit) suspect = true;
      // A row that says Dr while its balance rose is not read right either.
      if (ownSign !== null && ownSign !== Math.sign(moved)) suspect = true;
      if (suspect) movement = "disagrees";
    }
  }

  /*
   * 01-01-2027 · Under an Amount and a Balance heading the movement is the
   * only thing that says which way the money went, unless the amount carries
   * its own Cr or Dr. With neither (the first row of a statement that prints
   * no opening balance, or a row whose balance stands still) the row is
   * reported, not guessed as a payment out; its balance still anchors the
   * next row. A row with one figure cannot be told from its balance at all.
   */
  if (headed && amount === null) {
    if (balance === null || printed === null) return null;
    if (ownSign === null) return { unsigned: previousBalance === null ? "first" : "still", balance };
    amount = ownSign * printed;
    if (previousBalance !== null) { suspect = true; movement = "disagrees"; }
  }

  // 2 · A marker says which way it went — Cr, Dr, a leading + or -. This is
  //     how every credit card states it, since they print no running balance.
  if (amount === null && printed !== null && amountFigure) {
    const sign = markedSign(line, amountFigure.start - 3);
    if (sign !== null) amount = sign * printed;
  }

  // 3 · Which column the figure sits under. Weakest — real debit and credit
  //     columns overlap — so it is last and it flags the row.
  if (amount === null && header && printed !== null && amountFigure) {
    const overlap = (span: Span | null): number =>
      span === null
        ? -Infinity
        : Math.min(amountFigure.end, span.end) - Math.max(amountFigure.start, span.start);

    const debit = overlap(header.debit);
    const credit = overlap(header.credit);
    if (debit > -Infinity || credit > -Infinity) {
      amount = credit > debit ? printed : -printed;
      suspect = true;
    }
  }

  // 4 · Nothing said otherwise. On a card statement a bare figure is a
  //     purchase, which is the overwhelming majority of rows.
  if (amount === null && printed !== null) amount = -printed;

  if (amount === null || amount === 0) return null;

  return {
    row: {
      date: found.date,
      narration,
      reference: referenceCell?.trim() ?? null,
      amount: toPaise(amount),
    },
    balance,
    suspect,
    movement,
    // What the page printed, not what was computed from it: the date cell as
    // it stands on the line, and the amount figure with its Cr/Dr or
    // brackets. When the balance movement overrides a suspect figure, the
    // figure the bank printed is exactly what someone checking needs to see.
    raw: {
      date: line.slice(found.start, found.end).trim(),
      amount: amountFigure ? amountFigure.text.trim() : "",
    },
  };
}

/**
 * A running, opening or closing balance, with its sign.
 *
 * `parseStatementAmount` gives the figure; which side of zero it sits on is
 * the marker's. An overdrawn account prints "5,000.00 Dr" — or brackets, or a
 * minus — and read as the bare figure, a withdrawal from 5,000 Dr to 6,000 Dr
 * looked like the balance *rising*: every row of an overdraft or OD account
 * imported with the wrong sign, and the reconciliation, reading the opening
 * and closing just as blindly, agreed with it to the paisa.
 */
function balanceOf(text: string): number | null {
  const figure = parseStatementAmount(text)?.value;
  if (figure === undefined) return null;
  const t = text.trim();
  const overdrawn =
    /(?<![a-z])dr\.?$/i.test(t) || /^\(.*\)$/.test(t) || /^(?:Rs\.?|INR|₹|C)?\s*-/i.test(t);
  return overdrawn ? -figure : figure;
}

/**
 * A balance line with its Dr/Cr marker, when the marker wrapped.
 *
 * Union Bank's summary prints "Opening Balance : 17,63,499.00" with "Dr" alone
 * on the line below. Read without it, a loan's opening balance was positive and
 * every row after it was out by twice the debt.
 */
function withWrappedMarker(lines: string[], i: number): string {
  const line = lines[i]!;
  if (!new RegExp(`\\d${cents()}\\s*$`).test(line)) return line;
  // Scanned forward in place: copying the rest of the page for every line
  // made a long statement quadratic.
  let j = i + 1;
  while (j < lines.length && lines[j]!.trim() === "") j++;
  const next = lines[j];
  if (next !== undefined && /^(?:Dr|Cr)\.?$/i.test(next.trim())) {
    return line.trimEnd() + " " + next.trim();
  }
  return line;
}

/**
 * The column a row's description starts at: its first cell after the date
 * with a letter in it that is not a figure, a date or a Cr / Dr marker. Null
 * when the dated line carries no description of its own (Union Bank wraps the
 * whole cell above and below it).
 */
function narrationColumn(line: string, from: number): number | null {
  const cell = /\S+(?: \S+)*/g;
  cell.lastIndex = from;
  let match: RegExpExecArray | null;
  while ((match = cell.exec(line)) !== null) {
    const text = match[0];
    if (!/[A-Za-z]/.test(text)) continue;
    if (/^(?:Cr|Dr|C|D)\.?$/i.test(text)) continue;
    if (parseStatementAmount(text) !== null || findDate(text, text.length) !== null) continue;
    return match.index;
  }
  return null;
}

/** An opening-balance line, which anchors the fallback path's first row. */
function openingBalanceOf(line: string, previous = false): number | null {
  // "Previous Balance" only where the layout says it is the running balance's
  // start: on most card statements it is a summary heading over figures on
  // another line, and it means nothing to a table without a balance column.
  const pattern = previous
    ? /opening\s+balance|previous\s+balance|b\/?f\b|brought\s+forward/i
    : /opening\s+balance|b\/?f\b|brought\s+forward/i;
  const named = pattern.exec(line);
  if (!named) return null;
  /*
   * A previous balance is the figure printed after its label. Canara's summary
   * puts the Total Amount Due on the same line, left of a "Previous Balance"
   * heading whose figure is a line below; taken as the opening, it made the
   * first row's movement a debit of the wrong size (PDF-8).
   */
  const figures = figuresWithOffsets(line)
    .filter((f) => !/previous/i.test(named[0]) || f.start >= named.index + named[0].length);
  const last = figures[figures.length - 1];
  return last ? balanceOf(last.text) : null;
}

// ---------------------------------------------------------------------------
// The parsers
// ---------------------------------------------------------------------------

/**
 * Per-bank behaviour, kept to the two things that actually differ between
 * them. Everything else is shared, which is why adding a fifth bank is a row
 * in this table rather than a new file.
 */
const LAYOUTS: Partial<Record<BankId, {
  separateColumns: boolean;
  skip: RegExp[];
  /**
   * Every row prints its amount and then the running balance, opened by a
   * "Previous Balance" line, under headings `readHeader` cannot place.
   */
  amountThenBalance?: boolean;
}>> = {
  hdfc: {
    separateColumns: true,
    skip: [/^date\b/i, /opening balance/i, /closing balance/i, /statement of account/i],
  },
  icici: {
    separateColumns: true,
    skip: [/^s\s*no\b/i, /^date\b/i, /transaction remarks/i, /^page\b/i],
  },
  axis: {
    separateColumns: true,
    skip: [/^tran date/i, /^particulars/i, /opening balance/i, /closing balance/i],
  },
  sbi: {
    separateColumns: true,
    skip: [
      /^txn date/i, /^value date/i, /^description/i, /account statement/i,
      // SBI Card: the banner over each cardholder's rows, and the heading of
      // the notices printed just below the table. Both sat close enough to a
      // row to be read as its payee (PDF-4).
      /^transactions\s+for\b/i, /^important\s+messages?$/i,
    ],
  },
  union: { separateColumns: true, skip: [/^date\b/i, /^particulars/i, /statement of account/i] },
  /*
   * Canara's card prints "Transaction Amount  Closing Balance", each with its
   * own Cr / Dr. Read without the balance, the last figure — the balance — was
   * taken for the amount, and a payment that cleared the card to "0.00 Dr" was
   * a row of nothing, reported as unreadable (PDF-5).
   */
  canara: {
    separateColumns: true, skip: [/^date\b/i, /^description/i, /statement/i],
    amountThenBalance: true,
  },
  yes: { separateColumns: true, skip: [/^date\b/i, /^description/i, /transaction details/i] },
  indusind: { separateColumns: true, skip: [/^date\b/i, /^particulars/i, /^description/i] },
  kotak: { separateColumns: true, skip: [/^date\b/i, /^narration/i, /^description/i] },
  // The GST line is the statement's tax summary — dated, zero, and not a row.
  rbl: { separateColumns: false, skip: [/^date\b/i, /account summary/i, /goods\s*&\s*service\s*tax/i] },
  hsbc: { separateColumns: false, skip: [/^date\b/i, /^description/i] },
  sc: { separateColumns: false, skip: [/^date\b/i, /^description/i] },
  broker: { separateColumns: true, skip: [/^date\b/i, /contract note/i] },
};

/** Lines that are never transactions, in any bank's statement. */
const UNIVERSAL_SKIP = [
  /computer generated/i,
  /^page \d+/i,
  /this is a system generated/i,
  /^total\b/i,
  /^\s*$/,
  /*
   * The balance carried into the statement is not a movement in it. It has a
   * date and a figure, so it reads as a transaction, and it is the one line
   * guaranteed to be the size of the whole account — ICICI's opens with
   * "01-03-2026 B/F 3,807.04" and that became a ₹3,807.04 payment out.
   *
   * Two banks already listed it in their own skip rules, one at a time, which
   * is the tell: it is not a quirk of theirs. Carried forward is the same line
   * at the other end of the page. The slash is required in the abbreviations so
   * a payee called "BF Traders" keeps its transactions.
   */
  /opening\s+balance|brought\s+forward|carried\s+forward|\bb\/f\b|\bc\/f\b/i,
  // Its other end. IndusInd dates it ("30-Sep-2025  Closing Balance  269.00"),
  // and a dated line with one figure read as a ₹269 payment out.
  /closing\s+balance/i,
];

export interface StatementParse extends ParseResult {
  bank: BankProfile | null;
  /** The extracted text, so an unrecognised file can still be mapped. */
  text: string;
  /**
   * Does the parse agree with the statement's own closing balance?
   *
   * Worth surfacing rather than keeping internal: it is an independent check
   * that every row was read and read correctly, computed from figures the
   * parser did not derive. On a real seven-month Axis statement — 848 rows —
   * opening ₹11,33,172.01 plus the parsed movements lands on ₹1,34,868.52,
   * which is exactly what the statement prints. Nothing else this app does
   * gets that kind of confirmation for free.
   *
   * Null when the statement prints no opening or closing balance to check
   * against, which is not a failure — most credit-card statements do not.
   */
  reconciliation: {
    opening: Paise;
    closing: Paise;
    /** opening + Σ amounts − closing. Zero when the statement reconciles. */
    difference: Paise;
    ok: boolean;
  } | null;
  /**
   * What the file is, when it is not a bank statement at all — a mutual fund
   * statement, a CAS, an exchange's balance report. Nothing is read from it.
   */
  notAStatement?: string | null;
  /**
   * 01-01-2027 · The PDF looks cut short (`PdfDocument.cutShort`), so rows
   * may be missing from what was read. Set only when it does.
   */
  cutShort?: boolean;
}

/** What is said beside a statement whose file looks cut short. */
export const CUT_SHORT_NOTE =
  "This file looks cut short, so rows may be missing: download the statement again and import that.";

/**
 * Parse an already-extracted statement text.
 *
 * Split from the PDF handling so the layouts are testable without a PDF, the
 * same way `parseCasText` is.
 */
export function parseStatementText(
  text: string, bankId?: BankId, opts: { alreadySliced?: boolean; decimals?: number } = {},
): StatementParse {
  const before = fraction;
  fraction = opts.decimals ?? 2;
  try {
    return { ...readStatementText(text, bankId, opts), decimals: fraction };
  } finally {
    fraction = before;
  }
}

function readStatementText(
  text: string, bankId: BankId | undefined, opts: { alreadySliced?: boolean },
): StatementParse {
  const notAStatement = bankId ? null : nonBankDocument(text);
  if (notAStatement !== null) {
    return { records: [], errors: [], rowsRead: 0, bank: null, text, reconciliation: null, notAStatement };
  }
  const bank = bankId ? BANKS.find((b) => b.id === bankId) ?? null : detectBank(text);
  const layout = bank ? LAYOUTS[bank.id] : null;
  // IMP-2 · The Unicode minus PDF generators emit, read as the minus it is
  // (as `parseAmount` does). One code unit for one, so no column moves.
  const all = text.replace(/−/g, "-").split("\n");
  const lines = all;
  const header = readHeader(lines);
  // Only where nothing else says how the table is laid out.
  const headed = header === null && layout?.amountThenBalance !== true && hasAmountBalanceHeading(lines);

  // The opening balance may be printed *after* the rows — Union Bank puts it
  // in a summary block below the table — so it is found in a pass of its own
  // rather than picked up on the way past.
  let openingBalance: number | null = null;
  for (const [i] of all.entries()) {
    const open = openingBalanceOf(withWrappedMarker(all, i), layout?.amountThenBalance === true);
    if (open !== null) { openingBalance = open; break; }
  }

  /*
   * Pass one: classify every line.
   *
   * Narration wraps around the dated line rather than before it. Axis prints
   * the payee's first half above; Union Bank prints one fragment above and
   * another below the same row:
   *
   *       UPIAR/400111222888/DR/
   *   1   11-02-2026            855.00       11,625.55 Cr
   *       CRED/UTIB/cred.utility@a
   *
   * because the cell is wrapped and the date is vertically centred in its row.
   * So a fragment is assigned to the **nearest** dated line, ties going to the
   * one above. Attaching everything to the row above — the obvious first
   * guess — glues each row's opening fragment onto its predecessor, and the
   * payee ends up on the wrong transaction.
   */
  type Line = { raw: string; kind: "row" | "fragment" | "ignore"; date?: IsoDate };
  const classified: Line[] = [];
  let ended = false;

  for (const raw of lines) {
    const bare = raw.trim();

    if (bare === "") { classified.push({ raw, kind: "ignore" }); continue; }

    if (TABLE_END.some((p) => p.test(bare))) {
      ended = true;
      classified.push({ raw, kind: "ignore" });
      continue;
    }
    if (UNIVERSAL_SKIP.some((p) => p.test(bare)) || layout?.skip.some((p) => p.test(bare))) {
      classified.push({ raw, kind: "ignore" });
      continue;
    }

    const found = findDate(raw);

    /*
     * A statement period is not a transaction.
     *
     * YES Bank heads its table with "15/02/2026 To 14/03/2026 … Credit Limit:
     * Rs. 3,00,000.00", which begins with a date and ends with a figure — so
     * it parses as a ₹3,00,000 debit unless the range is recognised for what
     * it is.
     */
    /*
     * Anchored at the row's own date. Tested anywhere on the line, IndusInd's
     * interest row ("30-Sep-2025  …:Int.Pd:01-07-2025 to 30-09-2025  2.00")
     * was a period too, and the statement read nothing.
     */
    const isPeriod =
      found !== null &&
      /^\d{1,2}[-\s/][\w]{2,9}[-\s/]\d{2,4}\s*(?:to|through|–|—)\s*\d{1,2}[-\s/][\w]{2,9}[-\s/]\d{2,4}/i
        .test(raw.slice(found.start));

    /*
     * A date that is the whole line, or that opens a sentence ("12-02-26. For
     * details, visit …"), is the tail of wrapped prose — Union Bank wraps the
     * end of an interest period onto its own line. With no figure it could
     * never be read, and each one was reported as a broken row.
     */
    const isProse =
      found !== null &&
      figuresWithOffsets(raw).length === 0 &&
      /^\s*(?:[.,;:]\s.*)?$/.test(raw.slice(found.end));

    if (found && !ended && !isPeriod && !isProse) {
      classified.push({ raw, kind: "row", date: found.date });
      continue;
    }
    if (found) { classified.push({ raw, kind: "ignore" }); continue; }

    const fragment = bare.replace(/\s{2,}/g, " ");

    /*
     * A wrapped payee, not a label.
     *
     * Statements pack summary fields into the same vertical band as the table
     * — "Opening Balance 4,19,620.65", "Credit Limit:", "CKYC ID : …" — and
     * each one that slips through is glued onto a real transaction's payee,
     * where it then reaches payee matching, rules and dedupe. A genuine
     * wrapped payee does not carry a money figure.
     */
    const looksLikeLabel =
      /\d[\d,]*\.\d{2}/.test(fragment) ||
      /\b(balance|limit|summary|statement\s+period|ckyc|customer\s+id|total|due\s+date)\b/i
        .test(fragment);

    /*
     * The table's own column headings. SBI Card indents "Date  Transaction
     * Details  Amount" past its rows' date column, so it read as the first
     * row's wrapped payee (PDF-4).
     */
    const looksLikeHeading =
      /\bdate\b/i.test(fragment) &&
      /\b(description|particulars|narration|details|transaction)\b/i.test(fragment) &&
      /\b(amount|withdrawal|deposit|debit|credit)\b/i.test(fragment);

    const looksLikeNarration =
      fragment.length < 120 &&
      /[A-Za-z]/.test(fragment) &&
      !/^[\d,.\s]+$/.test(fragment) &&
      !looksLikeLabel &&
      !looksLikeHeading;

    classified.push({ raw, kind: looksLikeNarration ? "fragment" : "ignore" });
  }

  // Pass two: give each fragment to its nearest row.
  const rowIndexes = classified.flatMap((l, i) => (l.kind === "row" ? [i] : []));
  const extra = new Map<number, string[]>();

  // The first row at or after the line, walked forward with it: only that row
  // and the one before it can be nearest. Every row was compared with every
  // fragment, and a crafted file of forty thousand of each took minutes.
  let next = 0;
  for (const [i, line] of classified.entries()) {
    while (next < rowIndexes.length && rowIndexes[next]! < i) next++;
    if (line.kind !== "fragment") continue;

    let nearest = -1;
    let best = Infinity;
    for (const r of [rowIndexes[next - 1], rowIndexes[next]]) {
      if (r === undefined) continue;
      // Ties go above, and a fragment more than three lines from any row is
      // page furniture rather than a wrapped cell.
      const distance = Math.abs(r - i) + (r < i ? 0 : 0.5);
      if (distance < best) { best = distance; nearest = r; }
    }
    if (nearest === -1 || best > 3) continue;

    /*
     * A wrapped cell is indented past its row's date column; a letterhead or a
     * page heading starts at the left margin. Without this the bank's own name
     * is glued onto the first transaction as part of the payee.
     */
    const rowDate = findDate(classified[nearest]!.raw);
    const indent = line.raw.length - line.raw.trimStart().length;
    if (rowDate && indent <= rowDate.start) continue;

    /*
     * And it starts in its row's description column, not left of it. Canara
     * sets a notice ("For details of Complimentary Insurance …") below its
     * table, indented past the date but well short of the description, and
     * the paragraph became the last row's payee (PDF-6).
     */
    const described = rowDate ? narrationColumn(classified[nearest]!.raw, rowDate.end) : null;
    if (described !== null && indent < described - 2) continue;

    const list = extra.get(nearest) ?? [];
    list.push(line.raw.trim().replace(/\s{2,}/g, " "));
    extra.set(nearest, list);
  }

  /*
   * Pass three: parse, in the order given.
   *
   * 01-01-2027 · Each row's amount is the balance's movement from the row
   * read before it, so the order the rows are read in has to be the order
   * they happened in. A statement printed newest-first, read top to bottom,
   * gave every row its neighbour's amount with the sign reversed (a ₹10,000
   * withdrawal imported as ₹1,234.50 in), each flagged. Such a table is read
   * bottom to top instead; a row keeps the number of its place on the page.
   */
  const placeOf = new Map(rowIndexes.map((index, i) => [index, i + 1]));
  const readRows = (order: number[]) => {
    const records: RawRecord[] = [];
    const errors: ParseError[] = [];
    let previousBalance = openingBalance;
    let compared = 0;
    let disagreed = 0;
    for (const index of order) {
      const line = classified[index]!;
      const rowNumber = placeOf.get(index)!;

      const parsed = parseRow(
        line.raw, header, previousBalance, extra.get(index) ?? [],
        layout?.amountThenBalance === true || headed, headed,
      );
      if (!parsed) {
        errors.push({
          rowNumber,
          cells: columns(line.raw.trim()),
          reason: "This looked like a transaction but its columns could not be read.",
        });
        continue;
      }

      if ("unsigned" in parsed) {
        previousBalance = parsed.balance;
        errors.push({
          rowNumber,
          cells: columns(line.raw.trim()),
          reason: parsed.unsigned === "first"
            ? "This is the statement's earliest row and no opening balance is printed before it, so the " +
              "balance cannot say whether it was money in or out. It has not been imported — add it by hand."
            : "The balance did not move on this row, so it cannot say whether the amount was money in or " +
              "out. It has not been imported — add it by hand.",
        });
        continue;
      }

      if (parsed.balance !== null) previousBalance = parsed.balance;
      if (parsed.movement !== null) compared++;
      if (parsed.movement === "disagrees") disagreed++;

      if (parsed.suspect) {
        errors.push({
          rowNumber,
          cells: columns(line.raw.trim()),
          reason:
            "The amount printed on this row does not match how the balance moved. " +
            "It has been imported at the balance movement — check it.",
        });
      }

      records.push({
        rowNumber,
        date: parsed.row.date,
        amount: parsed.row.amount,
        narration: parsed.row.narration,
        reference: parsed.row.reference,
        // P4 / I1: raw is source text. It was the line's first twelve
        // characters (a serial number and half a payee on ICICI) and the
        // computed signed rupees ("-1450.5" for "1,450.50").
        raw: {
          date: parsed.raw.date,
          amount: parsed.raw.amount,
          narration: parsed.row.narration,
        },
      });
    }
    records.sort((x, y) => x.rowNumber - y.rowNumber);
    errors.sort((x, y) => x.rowNumber - y.rowNumber);
    return { records, errors, compared, disagreed };
  };

  let read = readRows(rowIndexes);
  /*
   * Bottom to top, when that is the order the balances agree with: every row
   * agrees with the row below where some disagree with the row above (or the
   * dates themselves run newest-first), or most rows disagree with the row
   * above and fewer than half as many with the row below (a newest-first
   * table with a misprint in it). Never when the dates run oldest-first.
   */
  const firstDate = classified[rowIndexes[0] ?? -1]?.date;
  const lastDate = classified[rowIndexes[rowIndexes.length - 1] ?? -1]?.date;
  const datesNewestFirst = firstDate !== undefined && lastDate !== undefined && firstDate > lastDate;
  const datesOldestFirst = firstDate !== undefined && lastDate !== undefined && firstDate < lastDate;
  if (!datesOldestFirst && read.compared > 0 && (read.disagreed >= 1 || datesNewestFirst)) {
    const upward = readRows([...rowIndexes].reverse());
    const everyRowAgrees = upward.compared > 0 && upward.disagreed === 0;
    const mostDisagree = read.disagreed * 2 > read.compared;
    if (everyRowAgrees || (mostDisagree && upward.disagreed * 2 < read.disagreed)) read = upward;
  }
  const { records, errors } = read;
  const rowNumber = rowIndexes.length;

  const result: StatementParse = {
    records, errors, rowsRead: rowNumber, bank, text,
    reconciliation: reconcile(all, records),
  };

  // Nothing read, and the page may be two columns with the table on the right.
  return records.length === 0 && !opts.alreadySliced
    ? retryAsTwoColumn(text, bankId, result)
    : result;
}

/**
 * A page that puts something else beside the table.
 *
 * RBL prints its statement as two columns: the account summary down the left,
 * the transactions down the right, sharing lines. So a transaction row reads
 *
 *   Card Number  XXXXXXXXXXXXXX27     21 Apr 2026  PYU*Swiggy Food  338.00
 *
 * and the date is forty-six characters in, behind text that is not a serial
 * number — past the window a date is looked for in, and past the guard that
 * stops a date inside a narration being taken for the transaction's own. Both
 * of those are right, and together they read nothing. Two real transactions sat
 * in that file; what the parser found instead was the worked example RBL prints
 * to explain how to read a statement.
 *
 * The table says where it starts: its own Date heading. Slicing every line
 * there drops the left-hand column — but only ever as a second attempt, after
 * the ordinary read has come back with nothing. Tried first, it is a disaster:
 * measured across seventy-seven real statements, slicing whenever an indented
 * header exists took the corpus from 1,860 rows to 422 and broke every one of
 * the twelve balance reconciliations. A statement that reads today is never
 * re-read.
 */
function retryAsTwoColumn(
  text: string, bankId: BankId | undefined, first: StatementParse,
): StatementParse {
  const edge = tableLeftEdge(text.split("\n"));
  if (edge === 0) return first;

  const sliced = text
    .split("\n")
    .map((line) => (line.length > edge ? line.slice(edge) : ""))
    .join("\n");
  const second = parseStatementText(sliced, bankId, { alreadySliced: true, decimals: fraction });
  return second.records.length > 0 ? { ...second, text } : first;
}

/**
 * Check the parse against the statement's own closing balance.
 *
 * The point of doing this at all: every other signal here is something the
 * parser worked out. This one is a number the bank printed, and it either
 * matches or it does not.
 */
function reconcile(
  lines: string[], records: RawRecord[],
): StatementParse["reconciliation"] {
  let opening: number | null = null;
  let closing: number | null = null;

  for (const [i] of lines.entries()) {
    const line = withWrappedMarker(lines, i);
    const open = openingBalanceOf(line);
    if (open !== null && opening === null) opening = open;

    // ICICI's TDS summary below the table has its own "Closing Balance
    // (Cumulative) 704.00 0.00" — interest to date, not the account balance.
    if (/closing\s+balance/i.test(line) && !/cumulative/i.test(line)) {
      const figures = figuresWithOffsets(line).filter((f) => new RegExp(`${cents()}\\b`).test(f.text));
      const last = figures[figures.length - 1];
      if (last) closing = balanceOf(last.text);
    }
  }

  if (opening === null || closing === null) return null;

  const summed = records.reduce((total, r) => total + r.amount, 0);
  const difference = toPaise(opening) + summed - toPaise(closing);

  return {
    opening: toPaise(opening),
    closing: toPaise(closing),
    difference: difference as Paise,
    ok: difference === 0,
  };
}

/**
 * Read a statement from its PDF bytes.
 *
 * `password` is used and discarded — PR5, the same as the CAS path. It is a
 * parameter and is never assigned to anything that outlives the call.
 */
export function parseStatementPdf(bytes: Uint8Array, password: string): StatementParse {
  const doc = readDocument(bytes);
  if (isEncrypted(doc)) decryptDocument(doc, password);
  expandObjectStreams(doc);
  const parse = parseStatementText(extractText(doc));
  // After the text: a missing page is only found on the way through them.
  if (doc.cutShort) parse.cutShort = true;
  return parse;
}

/**
 * Open a statement, trying each derived password until one works.
 *
 * The order matters only for speed: a wrong password is cheap to test against
 * a local file, there is no server to rate-limit and no account to lock. What
 * it buys is that the household types a PAN once instead of every month.
 *
 * Returns which candidate opened it — described, never the value — so the
 * screen can say "opened with your PAN" rather than leaving them guessing.
 */
export function openStatement(
  bytes: Uint8Array,
  candidates: string[],
): { parse: StatementParse; candidate: string } | null {
  let sawWrongPassword = false;

  for (const candidate of candidates) {
    try {
      const parse = parseStatementPdf(bytes, candidate);
      // A file that opens but yields nothing is not a success worth stopping
      // on — unless nothing else works, which the caller decides.
      return { parse, candidate };
    } catch (error) {
      if (error instanceof WrongPassword) {
        sawWrongPassword = true;
        continue;
      }
      throw error;
    }
  }

  if (sawWrongPassword) return null;
  return null;
}

/**
 * `04` §3.4 · Which sender means which institution.
 *
 * Compiled from this household's own inbox on 28-08-2026. It is here rather
 * than in the Gmail adapter because it is the same fact either way — the
 * address that sends a statement is the address that will send an alert — and
 * because the Gmail adapter does not exist yet.
 */
export interface StatementSender {
  pattern: RegExp;
  bank: BankId | null;
  what: string;
  /**
   * What the Gmail search names for this sender: a full address, or `@domain`
   * for a whole domain. Kept beside the pattern so a sender recognised here is
   * also one the fetch asks Gmail for; the two lists used to drift apart.
   */
  query: string[];
}

/*
 * IMPORT-SND-1 · Banks moved to `.bank.in` during 2025-26, and for years
 * before that the same statements came from `hdfcbank.net`, `icicibank.com`,
 * `axisbank.com`, `alerts.sbi.co.in` and `unionbankofindia.com` — Union Bank's
 * quarterly statement still does. Only the new domains were listed, so every
 * older statement in a mailbox was neither recognised nor fetched.
 */
export const STATEMENT_SENDERS: StatementSender[] = [
  {
    pattern: /^hdfcbanksmartstatement@hdfcbank\.(bank\.in|net)$/i, bank: "hdfc",
    what: "HDFC account statement",
    query: ["hdfcbanksmartstatement@hdfcbank.bank.in", "hdfcbanksmartstatement@hdfcbank.net"],
  },
  {
    pattern: /@hdfcbank\.(bank\.in|net)$/i, bank: "hdfc", what: "HDFC credit card statement",
    query: ["@hdfcbank.bank.in", "emailstatements.cards@hdfcbank.net"],
  },
  {
    pattern: /^estatement@icici(\.bank\.in|bank\.com)$/i, bank: "icici", what: "ICICI account statement",
    query: ["estatement@icici.bank.in", "estatement@icicibank.com"],
  },
  {
    pattern: /^credit_cards@icici(\.bank\.in|bank\.com)$/i, bank: "icici",
    what: "ICICI credit card statement",
    query: ["credit_cards@icici.bank.in", "credit_cards@icicibank.com"],
  },
  {
    pattern: /^(statements|alerts|cc\.statements)@axis(\.bank\.in|bank\.com)$/i, bank: "axis",
    what: "Axis statement",
    query: ["@axis.bank.in", "statements@axisbank.com", "cc.statements@axisbank.com"],
  },
  {
    pattern: /@alerts\.sbi\.(bank\.in|co\.in)$/i, bank: "sbi", what: "SBI account statement",
    query: ["@alerts.sbi.bank.in", "cbssbi.cas@alerts.sbi.co.in"],
  },
  { pattern: /^statements@sbicard\.com$/i, bank: "sbi", what: "SBI Card statement", query: ["statements@sbicard.com"] },
  {
    pattern: /(@ubi\.bank\.in|^noreplyunionbank@unionbankofindia\.com)$/i, bank: "union",
    what: "Union Bank account statement",
    query: ["@ubi.bank.in", "noreplyunionbank@unionbankofindia.com"],
  },
  {
    pattern: /^estatement@yes(\.bank\.in|bank\.in)$/i, bank: "yes", what: "YES Bank credit card statement",
    query: ["estatement@yes.bank.in", "estatement@yesbank.in"],
  },
  { pattern: /@canarabank\.com$/i, bank: "canara", what: "Canara Bank credit card statement", query: ["@canarabank.com"] },
  { pattern: /@rbl\.bank\.in$/i, bank: "rbl", what: "RBL Bank credit card statement", query: ["@rbl.bank.in"] },
  { pattern: /@mail\.hsbc\.co\.in$/i, bank: "hsbc", what: "HSBC statement", query: ["@mail.hsbc.co.in"] },
  { pattern: /@indusind\.com$/i, bank: "indusind", what: "IndusInd statement", query: ["@indusind.com"] },
  // IMPORT-SND-2 · Statement senders in a real mailbox that had no entry at
  // all. None has a bank profile yet, so each is recognised and named but, like
  // a CAS, resolves to no account on its own.
  {
    pattern: /^global\.e-statement-in@sc\.com$/i, bank: "sc", what: "Standard Chartered credit card statement",
    query: ["global.e-statement-in@sc.com"],
  },
  { pattern: /^alerts@esafbank\.com$/i, bank: null, what: "ESAF Bank account statement", query: ["alerts@esafbank.com"] },
  { pattern: /^estatements@safegold\.in$/i, bank: null, what: "SafeGold statement", query: ["estatements@safegold.in"] },
  {
    pattern: /@mailer\.proteantech\.in$/i, bank: null, what: "NPS transaction statement",
    query: ["@mailer.proteantech.in"],
  },
  {
    pattern: /@transactions\.upstox\.com$/i, bank: "broker", what: "Upstox funds or demat statement",
    query: ["@transactions.upstox.com"],
  },
  {
    pattern: /@transactions\.indmoney\.com$/i, bank: "broker", what: "INDmoney statement",
    query: ["@transactions.indmoney.com"],
  },
  {
    pattern: /^eCAS@cdslstatement\.com$/i, bank: null, what: "CDSL CAS — goes to the portfolio importer",
    query: ["eCAS@cdslstatement.com"],
  },
  { pattern: /@camsonline\.com$/i, bank: null, what: "CAMS mutual fund statement", query: ["@camsonline.com"] },
  { pattern: /@kfintech\.com$/i, bank: null, what: "KFintech mutual fund statement", query: ["@kfintech.com"] },
];

export function senderFor(address: string): { bank: BankId | null; what: string } | null {
  const hit = STATEMENT_SENDERS.find((s) => s.pattern.test(address.trim()));
  return hit ? { bank: hit.bank, what: hit.what } : null;
}
