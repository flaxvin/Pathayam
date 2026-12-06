/**
 * CSV / delimited parsing, and the mapping profiles that turn a bank's columns
 * into raw records (`04` §3.2).
 *
 * The scope guard from `04` §3.3 applies here too: handle what the household's
 * banks actually emit rather than attempting universal CSV. What they emit,
 * per §3.2, is separate debit/credit columns *or* one signed column, amounts
 * with Indian grouping, `Cr`/`Dr` suffixes, trailing balance columns, footer
 * rows, multi-line narration, and a header that is often not row 1.
 *
 * An unrecognised file is a mapping task, not an error (§3.2).
 */

import { parseAmount, type Paise } from "../core/money.ts";
import { calendarDate, fullYear, parseDate, type IsoDate } from "../core/dates.ts";

export type CsvEncoding = "UTF-8" | "UTF-16LE" | "UTF-16BE";

/**
 * IMP-6 · An uploaded CSV file's bytes as text.
 *
 * Decoded by its byte-order mark: Excel's "Unicode text" export is UTF-16
 * little-endian with a mark, its "CSV UTF-8" has a UTF-8 one. A file with no
 * mark is read as UTF-8, unless its zero bytes show it is UTF-16 saved without
 * one. Bytes that are not UTF-8 (an old Windows-1252
 * export) become U+FFFD rather than refusing the file, and `fellBack` says
 * so, so the import can tell the person why a name may look wrong.
 */
export function decodeCsvBytes(
  bytes: Uint8Array,
): { text: string; encoding: CsvEncoding; fellBack: boolean } {
  let encoding: CsvEncoding = "UTF-8";
  let body = bytes;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = "UTF-16LE";
    body = bytes.subarray(2);
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = "UTF-16BE";
    body = bytes.subarray(2);
  } else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    body = bytes.subarray(3);
  } else {
    // td 06-12 · UTF-16 saved without its mark: every other byte of an
    // ASCII statement is zero. Read as UTF-8 it was a NUL between every two
    // letters, which no column could be found in.
    encoding = unmarkedUtf16(bytes) ?? "UTF-8";
  }
  const label = encoding.toLowerCase();
  try {
    return { text: new TextDecoder(label, { fatal: true, ignoreBOM: true }).decode(body), encoding, fellBack: false };
  } catch {
    return { text: new TextDecoder(label, { ignoreBOM: true }).decode(body), encoding, fellBack: true };
  }
}

/** UTF-16 with no byte-order mark, told by where its zero bytes fall. */
function unmarkedUtf16(bytes: Uint8Array): CsvEncoding | null {
  const length = Math.min(bytes.length, 4096) & ~1;
  if (length < 8) return null;
  let even = 0;
  let odd = 0;
  for (let i = 0; i < length; i += 2) {
    if (bytes[i] === 0) even++;
    if (bytes[i + 1] === 0) odd++;
  }
  const pairs = length / 2;
  if (odd > pairs * 0.6 && even < pairs * 0.05) return "UTF-16LE";
  if (even > pairs * 0.6 && odd < pairs * 0.05) return "UTF-16BE";
  return null;
}

/**
 * td 06-12 (decision 12) · Why a file chosen on the CSV form is not a CSV, as
 * a sentence for the person who chose it, or null when it is text.
 *
 * A PNG, a workbook or a PDF chosen there went to "Which column is which?"
 * as a table of replacement characters. The kinds people really choose by
 * mistake are named by their first bytes, with what to do about each; anything
 * else is judged by its control characters, which text does not have and
 * every binary format does. Bytes that are merely not UTF-8 (a Windows-1252
 * or other 8-bit export) are not held against a file: that still imports,
 * with the note about replaced characters.
 */
export function whyNotCsv(
  file: { filename: string; bytes: Uint8Array },
  text: string,
  opts: { pdfForm?: boolean } = {},
): string | null {
  const name = file.filename.slice(0, 120) || "That file";
  const b = file.bytes;
  const starts = (...sig: number[]) => sig.every((v, i) => b[i] === v);
  const csvInstead = "Download the statement from your bank as CSV and choose that file";
  const pdfAbove = opts.pdfForm === false ? "" : ", or use \u201cA statement PDF\u201d on this page if you have it as a PDF";

  if (starts(0x25, 0x50, 0x44, 0x46)) {
    return opts.pdfForm === false
      ? `${name} is a PDF, and this form reads CSV text. ${csvInstead}.`
      : `${name} is a PDF, and this form reads CSV text. Choose it under \u201cA statement PDF\u201d on this page instead.`;
  }
  const workbook = /\.(xlsx|xlsm|xlsb|xls|ods)$/i.test(file.filename);
  if (starts(0xd0, 0xcf, 0x11, 0xe0) || (starts(0x50, 0x4b) && workbook)) {
    return `${name} is a spreadsheet workbook, and this form reads CSV text. Open it and save it as CSV ` +
      `(in Excel: Save As, then \u201cCSV UTF-8\u201d), then choose the file it saves.`;
  }
  if (starts(0x50, 0x4b, 0x03, 0x04)) {
    return `${name} is a zip file, and this form reads CSV text. Unzip it and choose the CSV inside.`;
  }
  const picture =
    starts(0x89, 0x50, 0x4e, 0x47) || starts(0xff, 0xd8, 0xff) || starts(0x47, 0x49, 0x46, 0x38) ||
    (starts(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50);
  if (picture) {
    return `${name} is a picture, and a picture of a statement cannot be read. ${csvInstead}${pdfAbove}.`;
  }

  if (text.trim() === "") {
    return `${name} has no text in it, so there is nothing to read. Download the statement again, then choose it.`;
  }
  // Control characters other than tab, line breaks, form feed and the Ctrl-Z
  // some DOS exports end with. Counted over the start of the file: enough to
  // tell, and a 12 MB file is not walked twice.
  const sample = text.length > 65_536 ? text.slice(0, 65_536) : text;
  let controls = 0;
  for (let i = 0; i < sample.length; i++) {
    const c = sample.charCodeAt(i);
    if (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d && c !== 0x0c && c !== 0x1a) controls++;
  }
  if (controls > 0 && controls * 200 > sample.length) {
    return `${name} is not a text file, so it cannot be read as a CSV. ${csvInstead}${pdfAbove}.`;
  }
  return null;
}

/**
 * Parse delimited text into rows, honouring quotes and embedded newlines.
 *
 * A quote opens a quoted field only at the very start of a field (RFC 4180).
 * The old reader opened one anywhere, so a narration like `12" PIZZA` began a
 * quoted field that never closed, and every later row of the file vanished
 * into that one cell — 10 rows in, 5 staged, no error reported.
 *
 * A field that does start with a quote but never closes it is the same trap
 * from the other side: the rest of the file would be one cell. When that
 * happens the quote is taken as a literal character and the text is read
 * again, so every row still arrives and is judged on its own.
 */
export function parseDelimited(text: string, delimiter = ","): string[][] {
  const literal = new Set<number>();
  for (;;) {
    const attempt = parseDelimitedOnce(text, delimiter, literal);
    if (attempt.unclosedQuoteAt === null) return attempt.rows;
    literal.add(attempt.unclosedQuoteAt);
  }
}

function parseDelimitedOnce(
  text: string, delimiter: string, literal: Set<number>,
): { rows: string[][]; unclosedQuoteAt: number | null } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let quoteOpenedAt = -1;
  // True until the current field has taken any character, quote included.
  let atFieldStart = true;
  let i = 0;

  // A BOM survives Excel exports and would otherwise poison the first header.
  if (text.charCodeAt(0) === 0xfeff) i = 1;

  while (i < text.length) {
    const ch = text[i]!;

    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }

    if (ch === '"' && atFieldStart && !literal.has(i)) {
      quoted = true;
      quoteOpenedAt = i;
      atFieldStart = false;
      i++;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = "";
      atFieldStart = true;
      i++;
      continue;
    }
    if (ch === "\r") {
      i++;
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      atFieldStart = true;
      i++;
      continue;
    }

    /*
     * IMPORT-1 (td 01-12) · The field has now taken a character, so a quote
     * later in it is literal. This was never cleared, so `12" PIZZA` opened a
     * quoted field after all; the retry below hid that when nothing closed
     * it, but a quoted cell further down ("CAFE, KOCHI") did close it, and
     * every row between was merged into one narration. Leading spaces leave
     * the field open, as `a, "x,y"` has always been read.
     */
    if (ch !== " " && ch !== "\t") atFieldStart = false;
    field += ch;
    i++;
  }

  if (quoted) return { rows, unclosedQuoteAt: quoteOpenedAt };

  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return { rows, unclosedQuoteAt: null };
}

/**
 * Guess the delimiter from the first few lines. Some banks emit TSV or `;`.
 *
 * Judged by which delimiter cuts the lines into a steady number of columns,
 * not by which character is most frequent. Counting characters chose the
 * comma for a tab-separated statement whenever lakh figures ("1,23,456.78")
 * and narrations ("CAFE, KOCHI, KL") put more commas than tabs in the first
 * ten lines: the header became one cell, nothing could be guessed, and the
 * mapping screen offered comma-split columns it gives no way to change.
 */
export function detectDelimiter(text: string): string {
  const sample = text.split("\n").slice(0, 10).filter((l) => l.trim() !== "").join("\n");
  let best = { delimiter: ",", rows: 0, width: 1 };
  for (const d of [",", "\t", ";", "|"]) {
    if (!sample.includes(d)) continue;
    const widths = new Map<number, number>();
    for (const row of parseDelimited(sample, d)) {
      if (row.length < 2) continue;
      widths.set(row.length, (widths.get(row.length) ?? 0) + 1);
    }
    // The most common width, and how many lines share it; wider wins a tie.
    for (const [width, rows] of widths) {
      if (rows > best.rows || (rows === best.rows && width > best.width)) {
        best = { delimiter: d, rows, width };
      }
    }
  }
  return best.delimiter;
}

// ---------------------------------------------------------------------------
// Mapping profiles
// ---------------------------------------------------------------------------

export interface ColumnMapping {
  /** Zero-based index of the row holding the headers. */
  headerRow: number;
  date: number;
  narration: number;
  /** Either a single signed column… */
  amount?: number;
  /** …or a separate debit and credit pair, which most Indian banks use. */
  debit?: number;
  credit?: number;
  /**
   * With a single `amount` column: the column that says which way it went —
   * "Dr" / "Cr", "Debit" / "Credit" — when the amount itself is unsigned.
   */
  direction?: number;
  balance?: number;
  reference?: number;
  /**
   * Overrides the two-digit-year guess when a bank is ambiguous, and says a
   * file writes its month first ("09/13/2026") — see `dateOrderOf`.
   */
  dateFormat?: DateFormat;
}

export type DateFormat = "dd-mm-yyyy" | "mm-dd-yyyy" | "yyyy-mm-dd";

export interface ImportProfile {
  name: string;
  /** Auto-detected on later imports by matching this (`04` §3.2). */
  headerSignature: string;
  mapping: ColumnMapping;
}

/** A normalised, unparsed row — the "raw record" of `04` §2. */
export interface RawRecord {
  rowNumber: number;
  date: IsoDate;
  amount: Paise;
  narration: string;
  reference: string | null;
  /** P4 / I1: retained forever, unchanged, alongside the final transaction. */
  raw: { date: string; amount: string; narration: string };
  /**
   * R6.e · The card, when the source already knows it. A card alert names the
   * card by its last four, which the narration (a merchant) does not repeat.
   */
  cardId?: string | null;
  /**
   * IMPORT-1 · What a budgeting app's export had already decided about the
   * row: its payee, memo, envelope, the account on the other side of a
   * transfer, a split. All proposals, staged for Review like a rule's.
   */
  proposed?: ProposedFields;
  /**
   * IMPORT-3 · What tells this row from an identical one that arrived on its
   * own: a forwarded alert's Message-ID. Two ₹99 orders at the same shop on
   * one day are two messages, each ingested alone, so counting occurrences
   * within the batch could not tell them apart and the second was skipped as
   * already imported. Absent for a file, whose rows arrive together.
   */
  sourceKey?: string;
}

export interface ProposedFields {
  payee: string | null;
  memo: string | null;
  categoryId: string | null;
  transferAccountId: string | null;
  splits: ProposedSplit[] | null;
}

export interface ProposedSplit {
  categoryId: string | null;
  amount: Paise;
  memo: string | null;
}

export interface ParseError {
  rowNumber: number;
  /** IL3: shown with the offending row, never swallowed. */
  cells: string[];
  reason: string;
}

export interface ParseResult {
  records: RawRecord[];
  errors: ParseError[];
  rowsRead: number;
  /**
   * td 03-12 · The minor-unit exponent the records' amounts are in: 2
   * (hundredths, as every rupee statement is written) unless the reader was
   * told the account's currency has other minor units. `ingest` takes it.
   */
  decimals?: number;
}

/**
 * A stable fingerprint of a file's header row, so a saved profile can be
 * recognised automatically next month (`04` §3.2).
 */
export function headerSignature(headers: string[]): string {
  return headers
    .map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, ""))
    .filter(Boolean)
    .join("|");
}

const DATE_HINTS = ["date", "txn date", "transaction date", "value date", "tran date", "txndate", "transactiondate", "valuedate", "trandate"];
const TXN_DATE_HINTS = ["txn date", "transaction date", "tran date", "txndate", "transactiondate", "trandate"];
const VALUE_DATE_HINTS = ["value date", "valuedate"];
const NARRATION_HINTS = ["narration", "description", "particulars", "remarks", "details", "transaction remarks"];
const DEBIT_HINTS = ["withdrawal", "withdrawals", "debit", "debits", "withdrawal amt", "dr", "withdrawalamt"];
const CREDIT_HINTS = ["deposit", "deposits", "credit", "credits", "deposit amt", "cr", "depositamt"];
const AMOUNT_HINTS = ["amount", "transaction amount", "amt"];
const BALANCE_HINTS = ["balance", "closing balance", "running balance", "closingbalance"];
const REFERENCE_HINTS = ["ref", "reference", "chq", "cheque", "ref no", "chq/ref no", "transaction id", "utr"];

/**
 * Propose a mapping by looking at the headers.
 *
 * A guess, never a decision: the mapping UI shows the raw rows throughout and
 * the user confirms (`04` §3.2). Returns null when no header row is findable,
 * which is a mapping task rather than a failure.
 */
export function guessMapping(rows: string[][]): ColumnMapping | null {
  // The header is often not row 1 — statements carry account details above it.
  for (let r = 0; r < Math.min(rows.length, 25); r++) {
    const cells = (rows[r] ?? []).map((c) => c.trim().toLowerCase());
    if (cells.filter(Boolean).length < 3) continue;

    /*
     * Hints match whole words, not substrings. "Description" contains "cr",
     * so a Date,Description,Debit,Credit file had its narration column taken
     * as the Credit column — every deposit read from the narration, refused,
     * and the wrong mapping then saved as the bank's profile. "Chq./Ref.No."
     * still finds "ref", because punctuation separates words.
     */
    const cellWords = cells.map((c) => ` ${c.split(/[^a-z0-9]+/).filter(Boolean).join(" ")} `);
    const find = (hints: string[]): number =>
      cellWords.findIndex((words) => hints.some((h) => words.includes(` ${h} `)));

    /*
     * IMPORTS-SCHEDULES-20 · The transaction date, not the value date. An
     * ICICI-style "S No.,Value Date,Transaction Date,…" header took whichever
     * date column came first, so a Swiggy order on 1 Aug valued 31 Jul landed
     * in July's budget. A column that says transaction/txn/tran wins, then any
     * other date column, and a value date only when it is the only one.
     */
    const isValueDate = (i: number) => VALUE_DATE_HINTS.some((h) => cellWords[i]!.includes(` ${h} `));
    const dateColumns = cellWords
      .map((_, i) => i)
      .filter((i) => DATE_HINTS.some((h) => cellWords[i]!.includes(` ${h} `)));
    const date = find(TXN_DATE_HINTS) >= 0 ? find(TXN_DATE_HINTS)
      : dateColumns.find((i) => !isValueDate(i)) ?? dateColumns[0] ?? -1;
    const narration = find(NARRATION_HINTS);
    if (date < 0 || narration < 0) continue;

    const debit = find(DEBIT_HINTS);
    const credit = find(CREDIT_HINTS);
    const amount = find(AMOUNT_HINTS);
    const balance = find(BALANCE_HINTS);
    const reference = find(REFERENCE_HINTS);

    const mapping: ColumnMapping = { headerRow: r, date, narration };
    if (debit >= 0 && credit >= 0 && debit !== credit) {
      mapping.debit = debit;
      mapping.credit = credit;
    } else if (amount >= 0) {
      mapping.amount = amount;
      /*
       * One column that matched both the debit and the credit hints — "Dr /
       * Cr", "Debit / Credit" — is not a pair: it says which way the unsigned
       * amount beside it went. It used to be dropped, and the amount read as
       * signed, so every "450.00, DR" imported as ₹450 *in* and the guess was
       * saved as the bank's profile for every month after.
       */
      const direction = directionColumn(rows, r, amount, balance);
      if (direction !== null) mapping.direction = direction;
    } else {
      continue; // No usable amount column; keep looking.
    }
    if (balance >= 0) mapping.balance = balance;
    if (reference >= 0) mapping.reference = reference;
    if (dateOrderOf(rows, r, date) === "mm-dd-yyyy") mapping.dateFormat = "mm-dd-yyyy";

    return mapping;
  }

  return null;
}

const DIRECTION_WORD = /^(?:dr|cr|debit|credit|d|c)\.?$/i;

/** Which way a Dr / Cr cell says the money went, or null when it does not say. */
function directionOf(cell: string): "out" | "in" | null {
  const word = cell.trim().toLowerCase().replace(/\.$/, "");
  if (word === "dr" || word === "debit" || word === "d") return "out";
  if (word === "cr" || word === "credit" || word === "c") return "in";
  return null;
}

/**
 * The column saying Dr / Cr for an unsigned amount, found by what it holds
 * rather than its heading ("Dr / Cr", "Type", "Debit/Credit" all occur): every
 * filled cell under it is one of those words. A statement that prints one after
 * the balance too ("Balance, Dr / Cr") has two; that one is the balance's, and
 * the one nearest after the amount is the amount's.
 *
 * Only for an amount column that is unsigned throughout: one that carries its
 * own minus signs or Dr / Cr suffixes already says which way it went.
 */
function directionColumn(
  rows: string[][], headerRow: number, amount: number, balance: number,
): number | null {
  const data = rows.slice(headerRow + 1, headerRow + 41)
    .filter((row) => row.some((c) => c.trim() !== ""));
  const signed = data.some((row) => /^[-−(+]|(?:cr|dr)\.?$/i.test((row[amount] ?? "").trim()));
  if (signed) return null;
  const width = Math.max(0, ...data.map((row) => row.length));
  const found: number[] = [];
  for (let col = 0; col < width; col++) {
    if (col === amount) continue;
    if (balance >= 0 && col === balance + 1 && col !== amount + 1) continue;
    const cells = data.map((row) => (row[col] ?? "").trim()).filter(Boolean);
    if (cells.length > 0 && cells.every((c) => DIRECTION_WORD.test(c))) found.push(col);
  }
  if (found.length === 0) return null;
  const after = found.filter((col) => col > amount);
  if (after.length > 0) return after[0]!;
  return found[found.length - 1]!;
}

/**
 * Apply a mapping to parsed rows.
 *
 * Footer rows — totals, disclaimers, blank separators — are skipped rather
 * than reported as errors, because every Indian bank statement has them and
 * an error per footer line would bury the real problems.
 */
export function applyMapping(rows: string[][], mapping: ColumnMapping, decimals = 2): ParseResult {
  const records: RawRecord[] = [];
  const errors: ParseError[] = [];
  let rowsRead = 0;
  const bare = bareSign(rows, mapping);
  const fromBalance = balanceSigns(rows, mapping, decimals);
  // td 03-12 · The header's width; a row wider than it was split somewhere.
  const width = (rows[mapping.headerRow] ?? []).length;

  for (let r = mapping.headerRow + 1; r < rows.length; r++) {
    const cells = rows[r] ?? [];
    if (cells.every((c) => c.trim() === "")) continue;

    const rawDate = (cells[mapping.date] ?? "").trim();
    const narration = (cells[mapping.narration] ?? "").trim().replace(/\s+/g, " ");

    // A footer line has no date where a date belongs — but neither does a row
    // whose date this reader cannot parse, and only one of them is safe to
    // skip. See `looksLikeFooter`.
    const date = readDate(rawDate, mapping);
    if (!date) {
      const early = readAnyDate(rawDate, mapping);
      if (!early && looksLikeFooter(cells, rawDate, readAmount(cells, mapping, bare, decimals).amount !== null)) continue;
      rowsRead++;
      errors.push({
        rowNumber: r + 1, cells,
        reason: early
          ? `"${rawDate}" is before 1950, which no bank statement goes back to. Check the year.`
          : `"${rawDate}" is not a date I can read.`,
      });
      continue;
    }

    rowsRead++;
    /*
     * td 03-12 · A row with more filled cells than its header has had a cell
     * split: an amount written "-1,23,456.78" without quotes is four cells,
     * and the amount column read "-1" — ₹1 for ₹1,23,456.78, no error. Which
     * column moved cannot be known, so the row is listed, not guessed at.
     * Empty cells past the header (a trailing comma) are not a split.
     */
    if (width > 0 && cells.slice(width).some((c) => c.trim() !== "")) {
      errors.push({
        rowNumber: r + 1, cells,
        reason: `This row has more columns than the header (${cells.length}, not ${width}), so a figure ` +
          `written with unquoted commas, such as 1,23,456.78, may have been split. Re-save the file with ` +
          `amounts in quotes or without thousands separators.`,
      });
      continue;
    }
    const { amount, rawAmount, reason } = readAmount(cells, mapping, bare, decimals);
    if (amount === null) {
      errors.push({ rowNumber: r + 1, cells, reason: reason ?? "No amount on this row." });
      continue;
    }
    const way = fromBalance?.get(r);
    if (way === null) {
      errors.push({
        rowNumber: r + 1, cells,
        reason: `"${rawAmount}" does not say whether it was money out or in, and no balance before this row shows which.`,
      });
      continue;
    }

    records.push({
      rowNumber: r + 1,
      date,
      amount: way === undefined ? amount : (way * Math.abs(amount)) as Paise,
      narration,
      reference: mapping.reference !== undefined ? readReference(cells[mapping.reference] ?? "") : null,
      raw: { date: rawDate, amount: rawAmount, narration },
    });
  }

  return { records, errors, rowsRead, decimals };
}

/** A figure with nothing on it saying which way it went. */
const BARE_FIGURE = /^(?:Rs\.?|INR|₹)?\s*\d[\d,]*(?:\.\d+)?$/i;
/** A figure marked as money in: "5,000.00 Cr", "+240.00". */
const MARKED_IN = /^\+|(?<![a-z])cr\.?$/i;
/** A figure marked as money out: "450.00 Dr", "-450.00", "(450.00)". */
const MARKED_OUT = /^[-−(]|(?<![a-z])dr\.?$/i;

/**
 * Which way a bare figure goes in a single amount column: 1 in, -1 out.
 *
 * A card's CSV marks the few payments and refunds ("5,000.00 Cr") and leaves
 * the purchases bare, the same convention the PDF reader's rule 4 already
 * follows. Read one figure at a time, every bare purchase was money in — a
 * ₹1,299 purchase credited to the card, no error row, and the guess saved as
 * next month's profile. So the file decides: where some figures are marked as
 * money in and none as money out, the bare ones are the other way. Anything
 * else — minus signs for debits, Dr suffixes, a mixture — keeps a bare figure
 * positive, as before.
 */
function bareSign(rows: string[][], mapping: ColumnMapping): 1 | -1 {
  if (mapping.amount === undefined || mapping.direction !== undefined) return 1;
  if (mapping.debit !== undefined && mapping.credit !== undefined) return 1;
  let markedIn = false;
  for (let r = mapping.headerRow + 1; r < rows.length; r++) {
    // IMP-3 · Only transaction rows vote. A "Total Amount Due … Dr" or
    // "Closing Balance … Cr" footer has no date, is skipped as a row, and
    // used to flip the sign of every bare figure in the file.
    if (!readDate((rows[r]?.[mapping.date] ?? "").trim(), mapping)) continue;
    const raw = (rows[r]?.[mapping.amount] ?? "").trim();
    if (raw === "" || BARE_FIGURE.test(raw)) continue;
    if (MARKED_OUT.test(raw)) return 1;
    if (MARKED_IN.test(raw)) markedIn = true;
  }
  return markedIn ? -1 : 1;
}

/** A line that states the balance before the first row. */
const OPENING_LINE = /opening\s+balance|brought\s+forward|\bb\/f\b/i;

/**
 * IMP-8 · Which way each row went, read from the balance column: 1 in, -1
 * out, keyed by row index. Null for the whole file when it does not apply.
 *
 * A single amount column that is bare throughout ("1,299.00") says nothing
 * about direction, and every row imported as money in. The running balance
 * does: its movement from one row to the next is the amount, sign included —
 * the PDF reader's rule 1. Only when every amount is bare (a file that marks
 * any of them already says), a balance column is mapped, and every movement
 * matches its printed amount, read top to bottom or, for a newest-first
 * export, bottom to top. The earliest row has no balance before it unless the
 * file prints an opening balance; without one it maps to null, and is
 * reported rather than guessed.
 */
function balanceSigns(rows: string[][], mapping: ColumnMapping, decimals: number): Map<number, 1 | -1 | null> | null {
  if (mapping.amount === undefined || mapping.balance === undefined) return null;
  if (mapping.direction !== undefined) return null;
  if (mapping.debit !== undefined && mapping.credit !== undefined) return null;

  const dated: { r: number; date: IsoDate; amount: number; balance: number }[] = [];
  let opening: number | null = null;
  for (let r = mapping.headerRow + 1; r < rows.length; r++) {
    const cells = rows[r] ?? [];
    const date = readDate((cells[mapping.date] ?? "").trim(), mapping);
    if (!date) {
      if (opening === null && dated.length === 0 && cells.some((c) => OPENING_LINE.test(c))) {
        opening = parseAmount((cells[mapping.balance] ?? "").trim(), "statement", decimals);
      }
      continue;
    }
    const raw = (cells[mapping.amount] ?? "").trim();
    if (!BARE_FIGURE.test(raw)) return null;
    const amount = parseAmount(raw, "statement", decimals);
    const balance = parseAmount((cells[mapping.balance] ?? "").trim(), "statement", decimals);
    if (amount === null || balance === null) return null;
    dated.push({ r, date, amount: Math.abs(amount), balance });
  }
  if (dated.length < 2 && opening === null) return null;
  if (dated.length === 0) return null;

  const moved = (row: { amount: number; balance: number }, before: number) =>
    Math.abs(Math.abs(row.balance - before) - row.amount) <= 1;
  const fits = (order: typeof dated) => order.every((row, i) => i === 0 || moved(row, order[i - 1]!.balance));
  const reversed = [...dated].reverse();
  const forward = fits(dated);
  const backward = fits(reversed);
  let chronological: typeof dated;
  if (forward && backward) chronological = dated[0]!.date > dated[dated.length - 1]!.date ? reversed : dated;
  else if (forward) chronological = dated;
  else if (backward) chronological = reversed;
  else return null;

  const out = new Map<number, 1 | -1 | null>();
  chronological.forEach((row, i) => {
    const before = i === 0 ? opening : chronological[i - 1]!.balance;
    out.set(row.r, before === null || !moved(row, before) ? null : row.balance >= before ? 1 : -1);
  });
  return out;
}

function readAmount(
  cells: string[],
  mapping: ColumnMapping,
  bare: 1 | -1 = 1,
  decimals = 2,
): { amount: Paise | null; rawAmount: string; reason?: string } {
  if (mapping.debit !== undefined && mapping.credit !== undefined) {
    return readDebitCredit(
      (cells[mapping.debit] ?? "").trim(),
      (cells[mapping.credit] ?? "").trim(),
      decimals,
    );
  }

  if (mapping.amount === undefined) {
    return { amount: null, rawAmount: "", reason: "This profile has no amount column." };
  }

  const raw = (cells[mapping.amount] ?? "").trim();
  const amount = parseAmount(raw, "statement", decimals);
  if (amount === null) {
    return { amount: null, rawAmount: raw, reason: `"${raw}" is not an amount I can read.` };
  }
  if (mapping.direction !== undefined) {
    // P4: the figure and the word the bank put beside it, both kept.
    const flag = (cells[mapping.direction] ?? "").trim();
    const rawAmount = flag ? `${raw} ${flag}` : raw;
    const way = directionOf(flag);
    if (!way) {
      return {
        amount: null, rawAmount,
        reason: `"${flag}" does not say whether this was money out (Dr) or in (Cr).`,
      };
    }
    if (amount < 0 && way === "in") {
      return {
        amount: null, rawAmount,
        reason: `The amount "${raw}" is money out, but the row says ${flag}; I cannot tell which is right.`,
      };
    }
    return { amount: (way === "out" ? -Math.abs(amount) : Math.abs(amount)) as Paise, rawAmount };
  }
  if (bare === -1 && BARE_FIGURE.test(raw)) return { amount: -Math.abs(amount) as Paise, rawAmount: raw };
  return { amount, rawAmount: raw };
}

/** What banks print in the column a row does not use. */
const EMPTY_CELL = /^(?:|-|–|—)$/;

/**
 * The bank's reference for a row, or null when the cell only fills space.
 *
 * A reference is what the strong dedupe tier treats as the same event, so a
 * placeholder read as one made every row printing it "the same transaction":
 * a ₹450 kirana payment the day after a ₹450 Swiggy order, both "-" in the
 * Ref No column, was folded into the order and never staged.
 */
function readReference(cell: string): string | null {
  const ref = cell.trim();
  return EMPTY_CELL.test(ref) || /^0+$/.test(ref) ? null : ref;
}

/**
 * A row from a statement with separate Debit and Credit columns.
 *
 * Exactly one of the two may carry money. This used to take the debit
 * whenever it was non-zero, so "100.00 | 50.00" staged a ₹100 debit and the
 * ₹50 credit vanished; an unreadable debit beside a readable credit was
 * ignored ("abc | 50.00" became a ₹50 credit); and "0.00 | 0.00" was refused
 * as '"0.00" is not an amount I can read', which it plainly is. Each of those
 * is now an error row that says what is actually wrong, because guessing
 * which column the bank meant inverts a transaction.
 */
function readDebitCredit(
  rawDebit: string,
  rawCredit: string,
  decimals: number,
): { amount: Paise | null; rawAmount: string; reason?: string } {
  const debitEmpty = EMPTY_CELL.test(rawDebit);
  const creditEmpty = EMPTY_CELL.test(rawCredit);
  if (debitEmpty && creditEmpty) {
    return { amount: null, rawAmount: "", reason: "Both the debit and credit columns are empty." };
  }

  const debit = debitEmpty ? null : parseAmount(rawDebit, "statement", decimals);
  const credit = creditEmpty ? null : parseAmount(rawCredit, "statement", decimals);
  if (!debitEmpty && debit === null) {
    return { amount: null, rawAmount: rawDebit, reason: `The debit "${rawDebit}" is not an amount I can read.` };
  }
  if (!creditEmpty && credit === null) {
    return { amount: null, rawAmount: rawCredit, reason: `The credit "${rawCredit}" is not an amount I can read.` };
  }

  const out = debit !== null && debit !== 0;
  const into = credit !== null && credit !== 0;
  if (out && into) {
    return {
      amount: null,
      rawAmount: `${rawDebit} | ${rawCredit}`,
      reason: `This row has both a debit (${rawDebit}) and a credit (${rawCredit}); I cannot tell which the bank meant.`,
    };
  }
  // Money leaving is negative regardless of how the column is signed.
  if (out) return { amount: -Math.abs(debit!), rawAmount: rawDebit };
  if (into) return { amount: Math.abs(credit!), rawAmount: rawCredit };
  return {
    amount: null,
    rawAmount: rawDebit || rawCredit,
    reason: "Both the debit and credit are zero, so nothing moved on this row.",
  };
}

/**
 * The mapping's date format, then the shared reader.
 *
 * `dateFormat` was stored on the profile and never read. It matters for one
 * shape: "26-08-15" is 15 Aug 2026 to a bank that writes year first, and
 * 26 Aug 2015 to everybody else.
 */
function readDate(raw: string, mapping: ColumnMapping): IsoDate | null {
  const date = readAnyDate(raw, mapping);
  return date !== null && date < EARLIEST_STATEMENT_DATE ? null : date;
}

/**
 * td 03-12 · No bank statement row is from before 1950. "15/11/1900" was
 * staged as a transaction 126 years old, where no month's budget would ever
 * show it; it is now an error row that says so.
 */
const EARLIEST_STATEMENT_DATE = "1950-01-01";

function readAnyDate(raw: string, mapping: ColumnMapping): IsoDate | null {
  if (mapping.dateFormat === "mm-dd-yyyy") {
    // Swapped into day-first and read by the shared reader, time and all.
    const mdy = NUMERIC_DATE.exec(raw.trim());
    if (mdy) return parseDate(`${mdy[3]}${mdy[2]}${mdy[1]}${mdy[2]}${mdy[4]}${mdy[5] ?? ""}`);
  }
  if (mapping.dateFormat === "yyyy-mm-dd") {
    const ymd = /^(\d{4}|\d{2})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(raw.trim());
    if (ymd) return calendarDate(fullYear(ymd[1]!), Number(ymd[2]), Number(ymd[3]));
  }
  return parseDate(raw);
}

/** `09/13/2026`, `13-09-26 10:32` — two parts of one or two digits, then a year. */
const NUMERIC_DATE = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{2}|\d{4})(\b.*)?$/;

/**
 * IMPORTS-SCHEDULES-30 · Which way round a column writes its day and month.
 *
 * Every date was read day first, so a US-style export — 09/03, 09/13, 09/21,
 * 09/05 for September — staged 09/03 as 9 March and 09/05 as 9 May, valid
 * rows months away, while 09/13 and 09/21 were "not a date I can read". A
 * first part over 12 proves day first; a second part over 12 proves month
 * first. Both, and the column is `mixed`; neither, and it cannot tell (null)
 * — day first, as Indian banks write it, unless the mapping screen says so.
 */
export function dateOrderOf(
  rows: string[][], headerRow: number, column: number,
): "dd-mm-yyyy" | "mm-dd-yyyy" | "mixed" | null {
  let dayFirst = false;
  let monthFirst = false;
  for (const row of rows.slice(headerRow + 1)) {
    const m = NUMERIC_DATE.exec((row[column] ?? "").trim());
    if (!m) continue;
    if (Number(m[1]) > 12) dayFirst = true;
    if (Number(m[3]) > 12) monthFirst = true;
  }
  if (dayFirst && monthFirst) return "mixed";
  return dayFirst ? "dd-mm-yyyy" : monthFirst ? "mm-dd-yyyy" : null;
}

const FOOTER_MARKERS = [
  "total", "opening balance", "closing balance", "statement", "generated",
  "end of", "page ", "please", "disclaimer", "unless",
];

/**
 * Whether a row with no readable date is a footer, safe to skip.
 *
 * It used to be enough for a marker to appear anywhere in the row, and "*"
 * was a marker — so "15-Jan-2026,SWIGGY*ORDER,450.00", whose date this reader
 * could not then parse, was skipped without a word, and so was any merchant
 * with "total" in its name. Now:
 *
 * - a date cell that itself says "Total", "Opening Balance", "Page 2 of 3" is
 *   a footer;
 * - a date cell holding something else, on a row with a readable amount, is a
 *   transaction whose date could not be read — reported, never dropped;
 * - an empty date cell is a footer when the row has no amount, or when it
 *   carries a marker (",Closing Balance,,50,000.00").
 */
function looksLikeFooter(cells: string[], rawDate: string, hasAmount: boolean): boolean {
  const joined = cells.join(" ").trim().toLowerCase();
  if (joined === "") return true;
  const dateCell = rawDate.toLowerCase() + " ";
  if (FOOTER_MARKERS.some((marker) => dateCell.includes(marker))) return true;
  if (rawDate !== "" && hasAmount) return false;
  if (rawDate === "" && !hasAmount) return true;
  return FOOTER_MARKERS.some((marker) => (joined + " ").includes(marker));
}

/** Parse a file end to end with a known or guessed mapping. */
export function parseStatement(
  text: string,
  profile?: ColumnMapping,
  decimals = 2,
): { result: ParseResult; mapping: ColumnMapping | null; headers: string[] } {
  const rows = parseDelimited(text, detectDelimiter(text));
  const mapping = profile ?? guessMapping(rows);
  if (!mapping) {
    return { result: { records: [], errors: [], rowsRead: 0 }, mapping: null, headers: rows[0] ?? [] };
  }
  return {
    result: applyMapping(rows, mapping, decimals),
    mapping,
    headers: rows[mapping.headerRow] ?? [],
  };
}
