/**
 * `04` §3.4 · Parsing bank transaction-alert emails into raw records.
 *
 * These arrive within seconds of a spend and are structured enough to read.
 * Every profile here was written against a real alert from this household's
 * inbox, so the formats are exact rather than assumed:
 *
 *   · **Axis account** — label/value pairs, one per line:
 *       Amount Debited: / INR 600.00 / Account Number: / XX8457 /
 *       Date & Time: / 28-08-26, 00:01:28 IST / Transaction Info: / UPI/P2A/…
 *   · **Axis credit card** — the same shape with Merchant Name and the card
 *       number, and crucially a "Dear <name>," that names the *cardholder* —
 *       which for an add-on card is not the inbox owner (§3.4, R6.e).
 *   · **YES Bank card** — one sentence:
 *       "INR 70.00 has been spent on your YES BANK Credit Card ending with
 *        8803 at UPI_DESI BITES FAST FO on 27-08-2026 at 06:46:36 pm."
 *   · **Axis account, sentence form** — NEFT and IMPS carry none of the
 *       labels above: "your A/c no. XX8457 has been debited with INR 23000.00
 *        on 16-09-2026 06:17:07 IST by NEFT/MB/…"
 *   · **SBI Card** — rupees rather than INR, a two-digit year, and a merchant
 *       with the spaces taken out: "Rs.591.00 spent on your SBI Credit Card
 *        ending 6779 at MSPRETAILPRIVATELIMITE on 05/09/26."
 *   · **IndusInd account** — one sentence, and the only one that states no
 *       date at all, so the message's own date stands in:
 *       "Account No. 15XXXXXX6620 has been Debited for INR 1.00 towards
 *        UPI/400111222333/DR/Moj/…"
 *
 * Output is the same `RawRecord` shape every other source produces, tagged
 * `email`, so it lands in the same review queue (`04` §1). Nothing here posts
 * anything: it reads a message and returns a record or null.
 */

import { calendarDate, fullYear, monthFromName, type IsoDate } from "../core/dates.ts";
import { parseAmount, type Paise } from "../core/money.ts";

export interface AlertRecord {
  /** Signed paise: negative for a debit/spend, positive for a credit. */
  amount: Paise;
  date: IsoDate;
  /**
   * The date and time as the alert wrote them — the raw date (P4 / I1). Empty
   * when the alert carries no date and the message's received date stood in.
   */
  when: string;
  /** The amount as the alert wrote it, "INR 600.00" — the raw amount. */
  rawAmount: string;
  /** Last four of the account or card the alert names, for F2.9 matching. */
  accountLast4: string | null;
  cardLast4: string | null;
  /** Merchant or the raw UPI/NEFT narration. */
  narration: string;
  reference: string | null;
  /** The cardholder the alert greets, when it does — R6.e owner defaulting. */
  cardholderName: string | null;
  /** Available balance, when the alert states one (a reconciliation hint). */
  balance: Paise | null;
  /**
   * IMPORT-SND-18 · For a wallet that names no digits (Amazon Pay balance):
   * the words an account's name or institution must contain to be the one
   * this alert belongs to.
   */
  walletHint?: string;
}

export interface AlertProfile {
  bank: string;
  /** Sender addresses this profile reads. */
  senders: RegExp[];
  /**
   * The same senders as the Gmail search names them. Spelled out rather than
   * derived from `senders`, because a pattern covering two domains has no
   * single address to strip it down to.
   */
  query: string[];
  parse: (subject: string, body: string) => AlertRecord | null;
}

/**
 * IMPORT-SND-3 · Axis moved its alerts from alerts@axisbank.com to
 * alerts@axis.bank.in in 2025; a year of the older ones were never read.
 */
const AXIS_ALERTS = [/^alerts@axis(\.bank\.in|bank\.com)$/i];
const AXIS_QUERY = ["alerts@axis.bank.in", "alerts@axisbank.com"];

// ---------------------------------------------------------------------------
// Shared field readers
// ---------------------------------------------------------------------------

/**
 * `28-08-26`, `28-08-2026`, `27-08-2026`, `27 Aug 2026`, `27-Aug-26`.
 *
 * Checked against the calendar (`calendarDate`), as every date reader is: this
 * one accepted any day up to 31, so an alert dated 31/02/2026 staged a row on
 * "2026-02-31".
 */
function parseAlertDate(raw: string): IsoDate | null {
  const numeric = /(\d{1,2})[-/](\d{1,2})[-/](\d{4}|\d{2})\b/.exec(raw);
  if (numeric) {
    return calendarDate(fullYear(numeric[3]!), Number(numeric[2]), Number(numeric[1]));
  }
  // IMPORTS-SCHEDULES-34 · A two-digit year too, as the statement reader
  // takes one. YES Bank writes "27-Aug-26"; its profile matched the alert and
  // then this answered null, and the spend was dropped without a word.
  const named = /(\d{1,2})[-\s]([A-Za-z]{3})[a-z]*[-\s](\d{4}|\d{2})\b/.exec(raw);
  if (named) {
    const month = monthFromName(named[2]!);
    if (month !== null) return calendarDate(fullYear(named[3]!), month, Number(named[1]));
  }
  return null;
}

/** `INR 1,234.56`, `INR 198`, `Rs. 600.00` → paise. */
function parseAlertAmount(raw: string): number | null {
  // "Rs. INR 26117.00" (Canara's loan alert) names the currency twice.
  const m = /(?:(?:Rs\.?\s*)?INR|Rs\.?|₹)\s*([\d,]+(?:\.\d{1,2})?)/i.exec(raw);
  if (!m) return null;
  // td 31-12 · The figure has to end where the match does. "Rs. 1.5 lakh" read
  // as ₹1.50, "INR 12.345" as ₹12.34 and "Rs 1.234,56" as ₹1.23: the start of
  // a figure written another way, taken for the whole of it.
  if (runsOn(raw.slice(m.index + m[0].length))) return null;
  // The same reader CSV uses, so "INR 1,23" is refused here as it is there
  // rather than stripped of its comma and read as ₹123.
  const strict = parseAmount(m[1]!, "statement");
  if (strict !== null) return strict;
  // IMPORT-SND-14 · HDFC's IMPS alert groups digits its own way: "INR
  // 2,00000.00", "INR 1,37094.20". Every group after a comma has three digits
  // or more, so no comma can be a decimal point; it is read without them. A
  // two-digit group ("1,23") still is refused.
  const groups = m[1]!.split(".")[0]!.split(",");
  if (groups.length > 1 && groups.slice(1).every((g) => g.length >= 3)) {
    return parseAmount(m[1]!.replace(/,/g, ""), "statement");
  }
  return null;
}

/**
 * td 31-12 · Whether the text straight after a matched amount is more of the
 * same figure: another digit, a separator and a digit, an exponent, a word
 * that multiplies it ("lakh", "lac", "crore"), or further groups of digits
 * set apart by spaces ("1 00 000").
 */
function runsOn(after: string): boolean {
  if (/^(?:\d|[.,]\d|e\d|\s*(?:lakhs?|lacs?|crores?)\b)/i.test(after)) return true;
  // Digits grouped with spaces: "INR 1 00 000" read as ₹1. Only a run that
  // ends in a group of exactly three, so "Rs 500 30-12-26" and "Rs 500 12
  // Dec" still end at the 500.
  return /^[ \u00a0](?:\d{2,3}[ \u00a0])*\d{3}(?![\d/:-])/.test(after);
}

const DEBIT_WORDS = /\b(debited|spent|withdrawn|paid|purchase|deducted)\b/i;
const CREDIT_WORDS = /\b(credited|received|deposited|refund(?:ed)?)\b/i;

function directionSign(text: string): -1 | 1 {
  // Debit is the safe default: the overwhelming majority of alerts are spends,
  // and a mis-signed credit is caught in Review far more easily than the
  // reverse would be.
  if (CREDIT_WORDS.test(text) && !DEBIT_WORDS.test(text)) return 1;
  return -1;
}

function last4(raw: string | null): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/**
 * Read a label's value.
 *
 * The value is whatever follows the label on its own line, or — when the label
 * is the whole line, as in Axis's layout — the next non-empty line. Only text
 * *after* the label counts: "Axis Bank Credit Card No." has "Axis Bank" before
 * the matched words, and that prefix is not the value.
 */
function labelled(body: string, label: RegExp): string | null {
  const lines = body.split("\n").map((l) => l.trim());

  for (let i = 0; i < lines.length; i++) {
    const m = label.exec(lines[i]!);
    if (!m) continue;
    // Everything after the matched label text, whatever groups it contains.
    const inline = lines[i]!.slice(m.index + m[0].length).replace(/^[:.\s]+/, "").trim();
    // Punctuation-only remainders ("No." leaves ".") are not the value.
    if (inline && /[A-Za-z0-9]/.test(inline)) return inline;
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j]!) return lines[j]!;
    }
    return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The profiles
// ---------------------------------------------------------------------------

const axisAccount: AlertProfile = {
  bank: "axis",
  senders: AXIS_ALERTS,
  query: AXIS_QUERY,
  parse(subject, body) {
    // Distinguish the account alert from the card alert by its labels.
    const amountText = labelled(body, /Amount (Debited|Credited)/i);
    if (!amountText) return null;

    const amount = parseAlertAmount(amountText);
    const when = labelled(body, /Date & Time/i) ?? "";
    const date = parseAlertDate(when);
    if (amount === null || !date) return null;

    const sign = /Credited/i.test(body.match(/Amount (Debited|Credited)/i)?.[0] ?? "") ? 1 : -1;
    const narration = labelled(body, /Transaction Info/i) ?? subject;
    const account = labelled(body, /Account Number/i);

    return {
      amount: (sign * amount) as Paise,
      date, when, rawAmount: amountText,
      accountLast4: last4(account),
      cardLast4: null,
      narration,
      reference: extractReference(narration),
      cardholderName: greetedName(body),
      balance: null,
    };
  },
};

const axisCard: AlertProfile = {
  bank: "axis",
  senders: AXIS_ALERTS,
  query: AXIS_QUERY,
  parse(subject, body) {
    const amountText = labelled(body, /Transaction Amount/i);
    if (!amountText) return null; // it is an account alert, not a card one

    const amount = parseAlertAmount(amountText);
    const when = labelled(body, /Date & Time/i) ?? "";
    const date = parseAlertDate(when);
    if (amount === null || !date) return null;

    const merchant = labelled(body, /Merchant Name/i) ?? subject;
    const card = labelled(body, /Credit Card No/i);
    const bal = labelled(body, /Available Limit/i);

    return {
      amount: (-amount) as Paise, // a card alert is always a spend
      date, when, rawAmount: amountText,
      accountLast4: null,
      cardLast4: last4(card),
      narration: merchant,
      reference: null,
      cardholderName: greetedName(body),
      balance: bal ? (parseAlertAmount(bal) as Paise) : null,
    };
  },
};

const yesCard: AlertProfile = {
  bank: "yes",
  senders: [/^alerts@yes(\.bank\.in|bank\.in)$/i],
  query: ["alerts@yes.bank.in", "alerts@yesbank.in"],
  parse(_subject, body) {
    // "INR 70.00 has been spent on your YES BANK Credit Card ending with 8803
    //  at UPI_DESI BITES FAST FO on 27-08-2026 at 06:46:36 pm. Avl Bal INR …"
    const flat = body.replace(/\s+/g, " ");
    const m = /(INR\s*[\d,]+(?:\.\d{1,2})?)\s+has been (spent|debited|credited)\b[\s\S]*?ending with\s+(\d{4})\s+at\s+([\s\S]+?)\s+on\s+(\d{1,2}[-/][\w]{2,9}[-/]\d{2,4})\s+at\s+([\d:]+\s*[ap]m)/i
      .exec(flat);
    if (!m) return null;

    const amount = parseAlertAmount(m[1]!);
    const date = parseAlertDate(m[5]!);
    if (amount === null || !date) return null;

    const balMatch = /Avl Bal\s*(INR\s*[\d,]+(?:\.\d{1,2})?)/i.exec(flat);
    const sign = m[2]!.toLowerCase() === "credited" ? 1 : -1;
    return {
      amount: (sign * amount) as Paise,
      date, when: `${m[5]} ${m[6]!.trim()}`, rawAmount: m[1]!,
      accountLast4: null,
      cardLast4: m[3]!,
      narration: m[4]!.trim(),
      reference: extractReference(m[4]!),
      cardholderName: null,
      balance: balMatch ? (parseAlertAmount(balMatch[1]!) as Paise) : null,
    };
  },
};

const indusind: AlertProfile = {
  bank: "indusind",
  senders: [/@indusind\.com$/i],
  query: ["@indusind.com"],
  parse(subject, body) {
    // "Account No. 15XXXXXX6620 has been Debited for INR 1.00 towards
    //  UPI/400111222333/DR/Moj/YESB0PTMUPI/-12345678@ptyb"
    const flat = body.replace(/\s+/g, " ");
    // The narration runs to the sentence's full stop — ". " or the end — not
    // the first dot: a UPI handle such as "swiggy.stores@icici" has one.
    const m = /Account No\.?\s*([\dxX*]+?\d{4}).*?has been (Debited|Credited)\s+for\s+(INR\s*[\d,]+(?:\.\d{1,2})?)\s+towards\s+(.+?)(?:\.\s|\.$|$)/is
      .exec(flat);
    if (!m) return null;

    const amount = parseAlertAmount(m[3]!);
    if (amount === null) return null;

    const sign = m[2]!.toLowerCase() === "credited" ? 1 : -1;
    const date = parseAlertDate(subject) ?? dateFromReceived(body);
    const dateText = ALERT_DATE_TEXT.exec(subject)?.[0] ?? ALERT_DATE_TEXT.exec(body)?.[0] ?? "";
    // "The balance available in your Account is INR 171.95" — the same
    // reconciliation hint the other banks give, and it was being dropped.
    const bal = /balance available in your Account is\s*(INR\s*[\d,]+(?:\.\d{1,2})?)/i.exec(flat);
    return {
      amount: (sign * amount) as Paise,
      date: date ?? ("" as IsoDate),
      when: date ? dateText : "",
      rawAmount: m[3]!,
      accountLast4: m[1]!.slice(-4),
      cardLast4: null,
      narration: m[4]!.trim(),
      reference: extractReference(m[4]!),
      cardholderName: null,
      balance: bal ? (parseAlertAmount(bal[1]!) as Paise) : null,
    };
  },
};

/**
 * Axis account alerts written as one sentence. Four wordings, all from
 * alerts@axis.bank.in:
 *
 *   "your A/c no. XX0000 has been debited with INR 23000.00 on 16-09-2026
 *    06:17:07 IST by NEFT/MB/…"                                  (NEFT, IMPS)
 *   "your A/c no. XX0000 has been credited with INR 4327.61 on 05-12-2026 at
 *    18:08:48 IST by NEFT/…"                         (IMPORT-SND-15: "at")
 *   "INR 2500.00 has been debited from your A/c no. XX420000 on 27-07-2026
 *    15:52:39 at ATM-WDL/…"                          (IMPORT-SND-15: ATM)
 *   "INR 1.00 has been credited to A/c no. XX0000 on 30-11-26 at 14:03:10
 *    IST. Reference no. - IMPS/P2A/…"               (IMPORT-SND-15: IMPS in)
 *
 * The narration runs to the sentence's full stop, which is also the decimal
 * separator's character, so it ends at ". " or the line's end.
 */
const axisSentence: AlertProfile = {
  bank: "axis",
  senders: AXIS_ALERTS,
  query: AXIS_QUERY,
  parse(_subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const WHEN = String.raw`(\d{1,2}-\d{1,2}-\d{2,4}(?:\s+(?:at\s+)?[\d:]+)?(?:\s*IST)?)`;
    const AMT = String.raw`(INR\s*[\d,]+(?:\.\d{1,2})?)`;
    const accountFirst = new RegExp(
      String.raw`your A\/c no\.?\s*[xX*]*\d*?(\d{4})\s+has been (debited|credited) with\s+` + AMT +
      String.raw`\s+on\s+` + WHEN + String.raw`\s+by\s+(.+?)(?:\.\s|\.$|$)`, "i",
    ).exec(flat);
    const amountFirst = accountFirst ? null : new RegExp(
      AMT + String.raw`\s+has been (debited|credited) (?:from|to) (?:your )?A\/c no\.?\s*[xX*]*\d*?(\d{4})\s+on\s+` +
      WHEN + String.raw`(?:\s+(?:at|by)\s+(.+?))?(?:\.\s|\.$|$)`, "i",
    ).exec(flat);
    if (!accountFirst && !amountFirst) return null;

    const [last, verb, rawAmount, when, info] = accountFirst
      ? [accountFirst[1]!, accountFirst[2]!, accountFirst[3]!, accountFirst[4]!, accountFirst[5]!]
      : [amountFirst![3]!, amountFirst![2]!, amountFirst![1]!, amountFirst![4]!, amountFirst![5]];
    const amount = parseAlertAmount(rawAmount);
    const date = parseAlertDate(when);
    if (amount === null || !date) return null;
    // "Reference no. - IMPS/P2A/633400000000/IDFCIMPS" follows the sentence
    // when the narration is not inside it.
    const refLine = /Reference no\.?\s*-?\s*(\S+)/i.exec(flat);
    const narration = (info ?? refLine?.[1] ?? "").trim() || "Axis Bank";
    const sign = verb.toLowerCase() === "credited" ? 1 : -1;
    return {
      amount: (sign * amount) as Paise,
      date, when: when.replace(/\s+at\s+/i, " "), rawAmount,
      accountLast4: last,
      cardLast4: null,
      narration,
      reference: extractReference(narration),
      cardholderName: greetedName(body),
      balance: null,
    };
  },
};

const sbiCard: AlertProfile = {
  bank: "sbicard",
  senders: [/@sbicard\.com$/i],
  query: ["@sbicard.com"],
  parse(_subject, body) {
    // "Rs.591.00 spent on your SBI Credit Card ending 6779 at
    //  MSPRETAILPRIVATELIMITE on 05/09/26."
    // Rupees rather than INR, a two-digit year, and the merchant runs to the
    // " on " before the date — which merchant names themselves never contain
    // because SBI strips the spaces out of them.
    const flat = body.replace(/\s+/g, " ");
    const m =
      /(Rs\.?\s*[\d,]+(?:\.\d{1,2})?)\s+(spent|debited|credited|refunded)\s+on your[^.]*?ending\s+(\d{4})\s+at\s+(.+?)\s+on\s+(\d{1,2}\/\d{1,2}\/\d{2,4})/i
        .exec(flat);
    if (!m) return null;

    const amount = parseAlertAmount(m[1]!);
    const date = parseAlertDate(m[5]!.replace(/\//g, "-"));
    if (amount === null || !date) return null;

    const sign = /credited|refunded/i.test(m[2]!) ? 1 : -1;
    return {
      amount: (sign * amount) as Paise,
      date, when: m[5]!, rawAmount: m[1]!,
      accountLast4: null,
      cardLast4: m[3]!,
      narration: m[4]!.trim(),
      reference: null,
      cardholderName: greetedName(body),
      balance: null,
    };
  },
};

/**
 * IMPORT-SND-4 · HDFC credit card. Three wordings in three years, all one
 * sentence, all from alerts@hdfcbank.net and then alerts@hdfcbank.bank.in:
 *
 *   "… using your HDFC Bank Credit Card ending 1111 for Rs 459.00 at SWIGGY
 *    on 01-12-2024 12:48:20."                                     (2024)
 *   "Rs.232.00 is debited from your HDFC Bank Credit Card ending 1111
 *    towards PayU*Swiggy Limited on 31 Aug, 2025 at 18:57:59."    (2025)
 *   "Rs. 203.00 has been debited from your HDFC Bank Credit Card ending 1111
 *    towards RAZ*Swiggy on 31 May, 2026 at 16:22:53."             (2026)
 */
const hdfcCard: AlertProfile = {
  bank: "hdfc",
  senders: [/^alerts@hdfcbank\.(bank\.in|net)$/i],
  query: ["alerts@hdfcbank.bank.in", "alerts@hdfcbank.net"],
  parse(_subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const DATE = String.raw`(\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2} [A-Za-z]{3,9},? \d{4})`;
    const TIME = String.raw`(?:\s+(?:at\s+)?(\d{1,2}:\d{2}(?::\d{2})?))?`;
    const older = new RegExp(
      String.raw`Credit Card ending\s+(\d{4})\s+for\s+(Rs\.?\s*[\d,]+(?:\.\d{1,2})?)\s+at\s+(.+?)\s+on\s+` + DATE + TIME, "i",
    ).exec(flat);
    const newer = older ? null : new RegExp(
      String.raw`(Rs\.?\s*[\d,]+(?:\.\d{1,2})?)\s+(?:is|has been)\s+(debited|credited)\s+(?:from|to)\s+your HDFC Bank Credit Card ending\s+(\d{4})\s+(?:towards|from|by)\s+(.+?)\s+on\s+` + DATE + TIME, "i",
    ).exec(flat);
    if (!older && !newer) return null;

    const [rawAmount, card, merchant, dateText, time, sign] = older
      ? [older[2]!, older[1]!, older[3]!, older[4]!, older[5], -1]
      : [newer![1]!, newer![3]!, newer![4]!, newer![5]!, newer![6], /credited/i.test(newer![2]!) ? 1 : -1];
    const amount = parseAlertAmount(rawAmount);
    const date = parseAlertDate(dateText.replace(",", ""));
    if (amount === null || !date) return null;

    return {
      amount: (sign * amount) as Paise,
      date, when: time ? `${dateText} ${time}` : dateText, rawAmount,
      accountLast4: null,
      cardLast4: card,
      narration: merchant.trim(),
      reference: null,
      cardholderName: greetedName(body),
      balance: null,
    };
  },
};

/**
 * IMPORT-SND-13 · HDFC savings-account UPI debit, from the same
 * alerts@hdfcbank.bank.in as the card alerts, under the subject "You have done
 * a UPI txn. Check details!". One sentence, the date day-first with a
 * two-digit year:
 *
 *   "Rs.1200.00 is debited from your account ending 0000 towards VPA
 *    zzspa@idfcbank (ZZ SPA) on 09-06-26. UPI transaction reference no.:
 *    400111222555."
 *
 * The card profile above never matched it ("your account ending", not
 * "Credit Card ending"), so every one was counted as unread. HDFC stops SMS
 * for UPI of Rs 500 or less from 1 January 2027 and keeps the email, which
 * makes this the only same-day alert for a small UPI spend.
 */
const hdfcAccount: AlertProfile = {
  bank: "hdfc",
  senders: [/^alerts@hdfcbank\.(bank\.in|net)$/i],
  query: ["alerts@hdfcbank.bank.in", "alerts@hdfcbank.net"],
  parse(_subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const m = /(Rs\.?\s*[\d,]+(?:\.\d{1,2})?)\s+(?:is|has been)\s+debited\s+from\s+your\s+(?:HDFC Bank\s+)?(?:a\/c|account)\s+ending\s+[\dxX*]*?(\d{4})\s+towards\s+(.+?)\s+on\s+(\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/i
      .exec(flat);
    if (!m) return null;
    const amount = parseAlertAmount(m[1]!);
    const date = parseAlertDate(m[4]!);
    if (amount === null || !date) return null;
    // "VPA zzspa@idfcbank (ZZ SPA)": the handle and the payee's name in
    // brackets stay together as the narration, as the other banks keep it.
    const narration = m[3]!.replace(/^VPA\s+/i, "").trim();
    const ref = /UPI transaction reference no\.?:?\s*(\d{9,20})/i.exec(flat);
    return {
      amount: (-amount) as Paise,
      date, when: m[4]!, rawAmount: m[1]!,
      accountLast4: m[2]!,
      cardLast4: null,
      narration,
      reference: ref ? ref[1]! : extractReference(narration),
      cardholderName: null,
      balance: null,
    };
  },
};

/**
 * IMPORT-SND-14 · HDFC savings-account alerts other than the UPI debit above,
 * from the same senders under the subject "View: Account update for your
 * HDFC Bank A/c":
 *
 *   "Rs. 25000.00 is successfully credited to your account **0000 by VPA
 *    zz@okaxis ZZ NAME on 19-01-26. Your UPI transaction reference number is
 *    400111222666."                                        (UPI money in)
 *   "Your A/c xxxxxxxxxx0000 is debited for INR 2,00000.00 on 28-04-24 and
 *    A/c xxxxxxxxxxx1111 is credited. (IMPS Ref No. 400111222777).
 *    Available balance is INR 1,37094.20."                 (IMPS, to 2024)
 *   "an amount of Rs. 100,000.00 has been debited from your account No.
 *    XXXX0000 on account of National Electronic Funds Transfer transaction
 *    using HDFC Bank NetBanking."                          (NEFT, no date)
 *
 * The NEFT notice states no date; the message's received date stands in, as
 * it does for IndusInd.
 */
const hdfcAccountMore: AlertProfile = {
  bank: "hdfc",
  senders: [/^alerts@hdfcbank\.(bank\.in|net)$/i],
  query: ["alerts@hdfcbank.bank.in", "alerts@hdfcbank.net"],
  parse(_subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const upiIn =
      /(Rs\.?\s*[\d,]+(?:\.\d{1,2})?)\s+is successfully credited to your account\s+[*xX]*(\d{4})\s+by\s+(.+?)\s+on\s+(\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/i
        .exec(flat);
    if (upiIn) {
      const amount = parseAlertAmount(upiIn[1]!);
      const date = parseAlertDate(upiIn[4]!);
      if (amount === null || !date) return null;
      const narration = upiIn[3]!.replace(/^VPA\s+/i, "").trim();
      const ref = /UPI transaction reference (?:number|no\.?)\s*(?:is|:)?\s*(\d{9,20})/i.exec(flat);
      return {
        amount: amount as Paise,
        date, when: upiIn[4]!, rawAmount: upiIn[1]!,
        accountLast4: upiIn[2]!, cardLast4: null,
        narration,
        reference: ref ? ref[1]! : extractReference(narration),
        cardholderName: null, balance: null,
      };
    }

    const imps =
      /Your A\/c\s+[xX*]*(\d{4})\s+is (debited|credited) for\s+(INR\s*[\d,]+(?:\.\d{1,2})?)\s+on\s+(\d{1,2}-\d{1,2}-\d{2,4})(?:\s+and\s+A\/c\s+[xX*]*(\d{4})\s+is (?:credited|debited))?/i
        .exec(flat);
    const impsRef = /\((IMPS|NEFT|RTGS) Ref No\.?\s*(\w+)\)/i.exec(flat);
    if (imps) {
      const amount = parseAlertAmount(imps[3]!);
      const date = parseAlertDate(imps[4]!);
      if (amount === null || !date) return null;
      const bal = /Available balance is\s*(INR\s*[\d,]+(?:\.\d{1,2})?)/i.exec(flat);
      const kind = impsRef?.[1]?.toUpperCase() ?? "IMPS";
      const narration = imps[5] ? `${kind} to A/c ending ${imps[5]}` : kind;
      return {
        amount: ((/credited/i.test(imps[2]!) ? 1 : -1) * amount) as Paise,
        date, when: imps[4]!, rawAmount: imps[3]!,
        accountLast4: imps[1]!, cardLast4: null,
        narration,
        reference: impsRef?.[2] ?? null,
        cardholderName: null,
        balance: bal ? (parseAlertAmount(bal[1]!) as Paise) : null,
      };
    }

    const neft =
      /amount of\s+(Rs\.?\s*[\d,]+(?:\.\d{1,2})?)\s+has been (debited|credited) (?:from|to) your account No\.?\s*[xX*]*(\d{4})\s+on account of\s+(.+?)(?:\s+transaction)?(?:\s+using\s+HDFC Bank\s+\w+)?\./i
        .exec(flat);
    if (!neft) return null;
    const amount = parseAlertAmount(neft[1]!);
    if (amount === null) return null;
    return {
      amount: ((/credited/i.test(neft[2]!) ? 1 : -1) * amount) as Paise,
      date: "" as IsoDate, when: "", rawAmount: neft[1]!,
      accountLast4: neft[3]!, cardLast4: null,
      narration: neft[4]!.trim(),
      reference: null, cardholderName: null, balance: null,
    };
  },
};

/**
 * IMPORT-SND-16 · ICICI savings account, from customernotification@icici.bank.in
 * and, before it, customercare@icicibank.com, under "Transaction alert for
 * your ICICI Bank account". The account is masked to its last *three* digits:
 *
 *   "Your ICICI Bank Account XX000 has been credited with INR 4 on 30-Sep-26.
 *    Info: XX000:Int.Pd:30-06-2026 to 29-09-2026."
 *
 * Three digits are carried as they are; routing matches them against the end
 * of an account's last four.
 */
const iciciAccount: AlertProfile = {
  bank: "icici",
  senders: [/^customernotification@icici\.bank\.in$/i, /^customercare@icicibank\.com$/i],
  query: ["customernotification@icici.bank.in", "customercare@icicibank.com"],
  parse(_subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const m =
      /ICICI Bank Account\s+[xX*]*(\d{3,4})\s+(?:has been|is)\s+(debited|credited) with\s+(INR\s*[\d,]+(?:\.\d{1,2})?)\s+on\s+(\d{1,2}-[A-Za-z]{3}-\d{2,4}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})(?:\.?\s*Info:\s*(.+?)\.(?:\s|$))?/i
        .exec(flat);
    if (!m) return null;
    const amount = parseAlertAmount(m[3]!);
    const date = parseAlertDate(m[4]!);
    if (amount === null || !date) return null;
    const narration = (m[5] ?? "ICICI Bank").trim();
    return {
      amount: ((/credited/i.test(m[2]!) ? 1 : -1) * amount) as Paise,
      date, when: m[4]!, rawAmount: m[3]!,
      accountLast4: m[1]!, cardLast4: null,
      narration,
      reference: extractReference(narration),
      cardholderName: null, balance: null,
    };
  },
};

/**
 * IMPORT-SND-5 · ICICI credit card, from credit_cards@icicibank.com and then
 * cards@icici.bank.in. A spend names the date month-first:
 *
 *   "Your ICICI Bank Credit Card XX1111 has been used for a transaction of
 *    INR 1,528.00 on Apr 10, 2026 at 06:36:10. Info: FLIPKART INTERNET PVT."
 *
 * and a standing instruction that has gone through says so after the fact:
 *
 *   "We have successfully processed your payment of INR 1499.00 towards
 *    Amazon, with Standing Instruction Y00000, on 19/10/2026, through your
 *    ICICI Bank Credit Card 1111."
 *
 * The *upcoming* standing-instruction notice is not a transaction and is left
 * alone — see `NOT_YET_A_TRANSACTION`.
 */
const iciciCard: AlertProfile = {
  bank: "icici",
  senders: [/^(credit_)?cards@icici(\.bank\.in|bank\.com)$/i],
  query: ["cards@icici.bank.in", "credit_cards@icici.bank.in", "credit_cards@icicibank.com"],
  parse(_subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const spend =
      /Credit Card\s+[xX*]*(\d{4})\s+has been used for a transaction of\s+(INR\s*[\d,]+(?:\.\d{1,2})?)\s+on\s+([A-Za-z]{3,9})\s+(\d{1,2}),\s*(\d{4})(?:\s+at\s+([\d:]+))?\.?\s*(?:Info:\s*(.+?)\.(?:\s|$))?/i
        .exec(flat);
    if (spend) {
      const amount = parseAlertAmount(spend[2]!);
      const month = monthFromName(spend[3]!.slice(0, 3));
      const date = month === null ? null : calendarDate(Number(spend[5]), month, Number(spend[4]));
      if (amount === null || !date) return null;
      const when = `${spend[3]} ${spend[4]}, ${spend[5]}${spend[6] ? ` ${spend[6]}` : ""}`;
      return {
        amount: (-amount) as Paise,
        date, when, rawAmount: spend[2]!,
        accountLast4: null,
        cardLast4: spend[1]!,
        narration: (spend[7] ?? "ICICI Bank Credit Card").trim(),
        reference: null,
        cardholderName: greetedName(body),
        balance: null,
      };
    }

    // IMPORT-SND-16 · A payment towards the card: "We have received payment
    // of INR 99370.05 on your ICICI Bank Credit Card account 4315 XXXX XXXX
    // 0000 on 13-Nov-2026."
    const paid =
      /received payment of\s+(INR\s*[\d,]+(?:\.\d{1,2})?)\s+on your ICICI Bank Credit Card(?: account)?\s+[\dxX*\s]*?(\d{4})\s+on\s+(\d{1,2}-[A-Za-z]{3}-\d{2,4}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/i
        .exec(flat);
    if (paid) {
      const amount = parseAlertAmount(paid[1]!);
      const date = parseAlertDate(paid[3]!);
      if (amount === null || !date) return null;
      return {
        amount: amount as Paise,
        date, when: paid[3]!, rawAmount: paid[1]!,
        accountLast4: null, cardLast4: paid[2]!,
        narration: "Payment received",
        reference: null, cardholderName: null, balance: null,
      };
    }

    const standing =
      /successfully processed your payment of\s+(INR\s*[\d,]+(?:\.\d{1,2})?)\s+towards\s+(.+?),\s*with Standing Instruction\s+(\S+?),\s*on\s+(\d{1,2}\/\d{1,2}\/\d{2,4}),\s*through your ICICI Bank Credit Card\s+[xX*]*(\d{4})/i
        .exec(flat);
    if (!standing) return null;
    const amount = parseAlertAmount(standing[1]!);
    const date = parseAlertDate(standing[4]!.replace(/\//g, "-"));
    if (amount === null || !date) return null;
    return {
      amount: (-amount) as Paise,
      date, when: standing[4]!, rawAmount: standing[1]!,
      accountLast4: null,
      cardLast4: standing[5]!,
      narration: standing[2]!.trim(),
      reference: standing[3]!,
      cardholderName: null,
      balance: null,
    };
  },
};

/**
 * IMPORT-SND-6 · Axis credit card before the label/value layout (to 2025):
 *
 *   "Thank you for using your credit card no. XX1111 for INR 649 at FZ Gifts
 *    Pv on 31-12-2024 15:21:26 IST."
 */
const axisCardSentence: AlertProfile = {
  bank: "axis",
  senders: AXIS_ALERTS,
  query: AXIS_QUERY,
  parse(_subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const m =
      /using your credit card no\.?\s*[xX*]*(\d{4})\s+for\s+(INR\s*[\d,]+(?:\.\d{1,2})?)\s+at\s+(.+?)\s+on\s+(\d{1,2}-\d{1,2}-\d{2,4}(?:\s+[\d:]+)?(?:\s*IST)?)/i
        .exec(flat);
    if (!m) return null;
    const amount = parseAlertAmount(m[2]!);
    const date = parseAlertDate(m[4]!);
    if (amount === null || !date) return null;
    const limit = /available limit is now\s*(INR\s*[\d,]+(?:\.\d{1,2})?)/i.exec(flat);
    return {
      amount: (-amount) as Paise,
      date, when: m[4]!, rawAmount: m[2]!,
      accountLast4: null,
      cardLast4: m[1]!,
      narration: m[3]!.trim(),
      reference: null,
      cardholderName: greetedName(body),
      balance: limit ? (parseAlertAmount(limit[1]!) as Paise) : null,
    };
  },
};

/**
 * IMPORT-SND-7 · IndusInd credit card, from transactionalert@indusind.com —
 * the account profile above reads only the account sentence:
 *
 *   "The transaction on your IndusInd Bank Credit Card ending 1111 for
 *    INR 226.80 on 12-04-2025 09:49:46 pm at Zomato Ltd is Approved."
 */
const indusindCard: AlertProfile = {
  bank: "indusind",
  senders: [/@indusind\.com$/i],
  query: ["@indusind.com"],
  parse(_subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const m =
      /transaction on your IndusInd Bank Credit Card ending\s+(\d{4})\s+for\s+(INR\s*[\d,]+(?:\.\d{1,2})?)\s+on\s+(\d{1,2}-\d{1,2}-\d{2,4}(?:\s+[\d:]+(?:\s*[ap]m)?)?)\s+at\s+(.+?)\s+is\s+(Approved|Declined)/i
        .exec(flat);
    if (!m) {
      // IMPORT-SND-16 · "Thank you for your Payment of INR 1.00 towards your
      // IndusInd Bank Credit Card. Your payment is credited to your Credit
      // Card account on 30/01/2026." No card digits: read without a card and
      // left for Review to place, as RBL's payment is.
      const paid =
        /Payment of\s+(INR\s*[\d,]+(?:\.\d{1,2})?)\s+towards your IndusInd Bank Credit Card[^.]*\.\s*Your payment is credited to your Credit Card account on\s+(\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/i
          .exec(flat);
      if (!paid) return null;
      const amount = parseAlertAmount(paid[1]!);
      const date = parseAlertDate(paid[2]!.replace(/\//g, "-"));
      if (amount === null || !date) return null;
      return {
        amount: amount as Paise,
        date, when: paid[2]!, rawAmount: paid[1]!,
        accountLast4: null, cardLast4: null,
        narration: "Payment received",
        reference: null, cardholderName: null, balance: null,
      };
    }
    if (/declined/i.test(m[5]!)) return null; // a declined card moved no money
    const amount = parseAlertAmount(m[2]!);
    const date = parseAlertDate(m[3]!);
    if (amount === null || !date) return null;
    return {
      amount: (-amount) as Paise,
      date, when: m[3]!, rawAmount: m[2]!,
      accountLast4: null,
      cardLast4: m[1]!,
      narration: m[4]!.trim(),
      reference: null,
      cardholderName: null,
      balance: null,
    };
  },
};

/**
 * IMPORT-SND-8 · Standard Chartered card, from alerts.in@sc.com. The one
 * transaction shape seen is a payment received, dated in the alert's header:
 *
 *   "Email Alerts August 06 2025, 05:08 PM … We have received your payment of
 *    INR 270.00 towards your credit card number ending 1111."
 */
const scCard: AlertProfile = {
  bank: "sc",
  senders: [/^alerts\.in@sc\.com$/i],
  query: ["alerts.in@sc.com"],
  parse(_subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const m =
      /received your payment of\s+(INR\s*[\d,]+(?:\.\d{1,2})?)\s+towards your credit card number ending\s+(\d{4})/i
        .exec(flat);
    if (!m) return null;
    const amount = parseAlertAmount(m[1]!);
    const head = /Email Alerts\s+([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})(?:,\s*([\d:]+\s*[AP]M))?/i.exec(flat);
    const month = head ? monthFromName(head[1]!.slice(0, 3)) : null;
    const date = head && month !== null ? calendarDate(Number(head[3]), month, Number(head[2])) : null;
    if (amount === null) return null;
    return {
      amount: amount as Paise, // a payment towards the card is a credit to it
      date: date ?? ("" as IsoDate),
      when: head ? head[0].replace(/^Email Alerts\s+/i, "") : "",
      rawAmount: m[1]!,
      accountLast4: null,
      cardLast4: m[2]!,
      narration: "Payment received",
      reference: null,
      cardholderName: null,
      balance: null,
    };
  },
};

/**
 * IMPORT-SND-9 · RBL credit card, from RBLAlerts@rbl.bank.in. Its statements
 * were fetched from that domain already, but its alerts had no profile:
 *
 *   "INR338.00 spent at PYU*SWIGGY FOOD on RBL Bank credit card (1111) on
 *    21-04-2026.AVL limit- INR67,662.00."
 *
 * A payment names only the card's last two digits, too few to place it on an
 * account, so it is read without a card and left for Review to place.
 */
const rblCard: AlertProfile = {
  bank: "rbl",
  senders: [/^rblalerts@rbl\.bank\.in$/i],
  query: ["rblalerts@rbl.bank.in"],
  parse(_subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const spend =
      /(INR\s*[\d,]+(?:\.\d{1,2})?)\s+spent at\s+(.+?)\s+on RBL Bank credit card\s*\((\d{4})\)\s+on\s+(\d{1,2}-\d{1,2}-\d{4})/i
        .exec(flat);
    const paid = spend ? null :
      /payment of\s+(Rs\.?\s*[\d,]+(?:\.\d{1,2})?)\s+has been received towards your RBL Bank Credit Card[^.]*?\s+on\s+(\d{1,2}-\d{1,2}-\d{4})/i
        .exec(flat);
    if (!spend && !paid) return null;

    const rawAmount = spend ? spend[1]! : paid![1]!;
    const when = spend ? spend[4]! : paid![2]!;
    const amount = parseAlertAmount(rawAmount);
    const date = parseAlertDate(when);
    if (amount === null || !date) return null;
    return {
      amount: (spend ? -amount : amount) as Paise,
      date, when, rawAmount,
      accountLast4: null,
      cardLast4: spend ? spend[3]! : null,
      narration: spend ? spend[2]!.trim() : "Payment received",
      reference: null,
      cardholderName: spend ? null : greetedName(body),
      balance: null,
    };
  },
};

/**
 * IMPORT-SND-10 · HSBC credit card, from hsbc@mail.hsbc.co.in, unchanged
 * 2024-26:
 *
 *   "your Credit card no ending with 1111,has been used for INR 3992.00 for
 *    payment to Yatra Online Private Limi on 22 Jul 2024 at 14:01."
 */
const hsbcCard: AlertProfile = {
  bank: "hsbc",
  senders: [/^hsbc@mail\.hsbc\.co\.in$/i],
  query: ["hsbc@mail.hsbc.co.in"],
  parse(_subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const m =
      /Credit card no ending with\s+(\d{4})\s*,\s*has been used for\s+(INR\s*[\d,]+(?:\.\d{1,2})?)\s+for payment to\s+(.+?)\s+on\s+(\d{1,2} [A-Za-z]{3,9} \d{4})(?:\s+at\s+([\d:]+))?/i
        .exec(flat);
    if (!m) return null;
    const amount = parseAlertAmount(m[2]!);
    const date = parseAlertDate(m[4]!);
    if (amount === null || !date) return null;
    return {
      amount: (-amount) as Paise,
      date, when: m[5] ? `${m[4]} ${m[5]}` : m[4]!, rawAmount: m[2]!,
      accountLast4: null,
      cardLast4: m[1]!,
      narration: m[3]!.trim(),
      reference: null,
      cardholderName: null,
      balance: null,
    };
  },
};

/**
 * IMPORT-SND-11 · Canara credit card, from noreply@canarabank.com:
 *
 *   "INR 2,074.60 spent on CanaraBank CreditCard XX1111: KATTAZHIKOM FUELS on
 *    31-AUG-26 17:51:42.Ref.001989 ."                              (2026)
 *   "Rs 1,988.08 spent on your Canara card ************1111 at AMAZON PAY
 *    INDIA PRIVA on 08-NOV-25 at 14:52:27."                        (2025)
 */
const canaraCard: AlertProfile = {
  bank: "canara",
  senders: [/^noreply@canarabank\.com$/i],
  query: ["noreply@canarabank.com"],
  parse(_subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const m =
      /((?:INR|Rs\.?)\s*[\d,]+(?:\.\d{1,2})?)\s+spent on (?:CanaraBank CreditCard|your Canara card)\s+[xX*]*(\d{4})\s*(?::|\s+at)\s*(.+?)\s+on\s+(\d{1,2}-[A-Za-z]{3}-\d{2,4})(?:\s+(?:at\s+)?([\d:]+))?(?:\.?\s*Ref\.?\s*(\w+))?/i
        .exec(flat);
    if (!m) return null;
    const amount = parseAlertAmount(m[1]!);
    const date = parseAlertDate(m[4]!);
    if (amount === null || !date) return null;
    return {
      amount: (-amount) as Paise,
      date, when: m[5] ? `${m[4]} ${m[5]}` : m[4]!, rawAmount: m[1]!,
      accountLast4: null,
      cardLast4: m[2]!,
      narration: m[3]!.trim(),
      reference: m[6] ?? null,
      cardholderName: null,
      balance: null,
    };
  },
};

/**
 * IMPORT-SND-18 · Payments towards a loan, which the lender reports as a
 * credit to the loan account (a Tracking account in Pathayam, matched by its
 * last four like any other):
 *
 *   "Payment of INR 7036 has been credited to your Loan account no. XX0000 on
 *    05-12-2026."                                    (Axis, alerts@axis.bank.in)
 *   "Your Loan account no. XXX000 has been credited with amount Rs. INR
 *    26117.00."                       (Canara, canarabank@canarabank.com; no date)
 *
 * The savings account's own debit alert records the other leg, and the
 * import pairs the two as a transfer as it does for statement lines.
 */
function parseLoanCredit(_subject: string, body: string): AlertRecord | null {
    const flat = body.replace(/\s+/g, " ");
    const axis =
      /Payment of\s+(INR\s*[\d,]+(?:\.\d{1,2})?)\s+has been credited to your Loan account no\.?\s*[xX*]*\d*?(\d{3,4})\s+on\s+(\d{1,2}-\d{1,2}-\d{2,4})/i
        .exec(flat);
    const canara = axis ? null :
      /Your Loan account no\.?\s*[xX*]*(\d{3,4})\s+has been credited with amount\s+((?:Rs\.?\s*)?(?:INR)?\s*[\d,]+(?:\.\d{1,2})?)/i
        .exec(flat);
    if (!axis && !canara) return null;
    const rawAmount = axis ? axis[1]! : canara![2]!;
    const amount = parseAlertAmount(rawAmount);
    if (amount === null) return null;
    const when = axis ? axis[3]! : "";
    const date = when ? parseAlertDate(when) : null;
    return {
      amount: amount as Paise,
      date: date ?? ("" as IsoDate), when: date ? when : "", rawAmount,
      accountLast4: axis ? axis[2]! : canara![1]!, cardLast4: null,
      narration: "Loan repayment received",
      reference: null,
      cardholderName: greetedName(body),
      balance: null,
    };
}

const axisLoanCredit: AlertProfile = {
  bank: "axis", senders: AXIS_ALERTS, query: AXIS_QUERY, parse: parseLoanCredit,
};
const canaraLoanCredit: AlertProfile = {
  bank: "canara",
  senders: [/^canarabank@canarabank\.(com|bank\.in)$/i],
  query: ["canarabank@canarabank.com", "canarabank@canarabank.bank.in"],
  parse: parseLoanCredit,
};

/**
 * IMPORT-SND-18 · Axis's NEFT/RTGS confirmation, from AxisBank.Alerts@axis.bank.in
 * (earlier axisbankalerts@axisbank.com):
 *
 *   "Your NEFT transaction with reference no. AXOMB00000000000 for INR
 *    30000.00 has been successfully credited to the beneficiary : ZZ NAME,
 *    A/c no. XX0000 on November 25, 2026 at 07:35:33 IST."
 *
 * The paying Axis account's own debit alert already records the money going
 * out. This is read as the money *arriving* in the beneficiary account: when
 * that is one of the household's (a transfer to self), it is placed there and
 * the receiving bank's own credit alert meets it as a duplicate; when it is
 * someone else's, no account matches and it is left alone with a note.
 */
const axisNeftConfirmation: AlertProfile = {
  bank: "axis",
  senders: [/^(axisbank\.alerts|axisbankalerts)@axis(\.bank\.in|bank\.com)$/i],
  query: ["axisbank.alerts@axis.bank.in", "axisbankalerts@axis.bank.in", "axisbankalerts@axisbank.com"],
  parse(_subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const m =
      /Your (NEFT|RTGS) transaction with reference no\.?\s*(\w+)\s+for\s+(INR\s*[\d,]+(?:\.\d{1,2})?)\s+has been successfully credited to the beneficiary\s*:\s*(.+?),\s*A\/c no\.?\s*[xX*]*\d*?(\d{4})\s+on\s+([A-Za-z]{3,9}\s+\d{1,2},\s*\d{4})(?:\s+at\s+([\d:]+))?/i
        .exec(flat);
    if (!m) return null;
    const amount = parseAlertAmount(m[3]!);
    const date = readGenericDate(m[6]!);
    if (amount === null || !date) return null;
    return {
      amount: amount as Paise,
      date, when: m[7] ? `${m[6]} ${m[7]}` : m[6]!, rawAmount: m[3]!,
      accountLast4: m[5]!, cardLast4: null,
      narration: `${m[1]!.toUpperCase()} ${m[2]} from Axis Bank`,
      reference: m[2]!,
      cardholderName: null, balance: null,
    };
  },
};

/**
 * IMPORT-SND-18 · Amazon Pay balance, from no-reply@amazonpay.in. Only what
 * moves the *balance* is read, placed on the account whose name or
 * institution says "Amazon Pay":
 *
 *   subject "Rs 199.00 was paid on Amazon.in", body "Thanks for using Amazon
 *   Pay Balance."                                         (spent from it)
 *   "Refund for your Amazon.in Order has been applied to your Amazon Pay
 *   balance. … ₹967.04"                                    (refund into it)
 *   subject "Your cashback of ₹100.00 is here!"           (cashback into it)
 *
 * A payment that names no funding ("Your payment to ZZ SHOP is Approved") is
 * left alone: it may have been made by UPI or card, whose bank alert already
 * records it, and reading it here would count it twice.
 *
 * IMPORT-62 · The amount comes from the sentence that speaks of the balance,
 * never simply the first in the body. A payment split between the balance
 * and a card or UPI takes off the wallet only the balance's part ("Amazon Pay
 * Balance ₹50.00, HDFC Credit Card ₹149.00" is ₹50.00); a split that does not
 * say how much came from the balance is not read, rather than guessed. A
 * refund reads the refunded amount, not an order or item total beside it.
 */
const amazonPay: AlertProfile = {
  bank: "amazonpay",
  senders: [/^no-reply@amazonpay\.in$/i],
  query: ["no-reply@amazonpay.in"],
  parse(subject, body) {
    const flat = body.replace(/\s+/g, " ");
    const spent = new RegExp(String.raw`^\s*` + AMAZON_MONEY + String.raw`\s+was paid on\s+(.+?)\s*$`, "i").exec(subject);
    if (spent) {
      const total = parseAlertAmount(spent[1]!);
      if (total === null) return null;
      const part = amazonBalancePart(flat);
      if (part === null) return null;
      if (part === "whole") return wallet(-total, spent[1]!, spent[2]!.trim(), flat);
      const amount = parseAlertAmount(part);
      // The balance's part cannot be more than was paid.
      if (amount === null || amount === 0 || amount > total) return null;
      return wallet(-amount, part, spent[2]!.trim(), flat);
    }
    if (isAmazonTopUp(subject) || amazonTopUpSentence(amazonSentences(flat)) >= 0) {
      const raw = amazonRefundAmount(subject, flat);
      const amount = raw ? parseAlertAmount(raw) : null;
      if (amount === null || amount === 0) return null;
      return wallet(amount, raw!, "Refund to Amazon Pay balance", flat);
    }
    const cashback = new RegExp(String.raw`Your cashback of\s+` + AMAZON_MONEY + String.raw`\s+is here`, "i").exec(subject);
    if (cashback) {
      const amount = parseAlertAmount(cashback[1]!);
      if (amount === null) return null;
      return wallet(amount, cashback[1]!, "Cashback to Amazon Pay balance", flat);
    }
    return null;
  },
};

const AMAZON_MONEY = String.raw`((?:Rs\.?|INR|₹)\s*[\d,]+(?:\.\d{1,2})?)`;

/** Words before an amount that make it an order or item figure, not money that moved. */
const ORDER_FIGURE = /(?:\btotal|\bMRP|\bprice|\border(?:\s+(?:value|amount))?|\bitems?(?:\s+(?:value|amount))?)\W*(?:of|is|:)?\s*$/i;

/** A way to pay other than the balance: its part is in the bank's own alert. */
const OTHER_FUNDING = /\b(?:credit card|debit card|card ending|UPI|net ?banking|bank account|EMI)\b/i;

/** The sentence says money was paid from the balance ("Thanks for using Amazon Pay Balance"). */
const BALANCE_FUNDING = /\b(?:paid|using|used|via|through|debited|deducted)\b[^.]*?Amazon Pay Balance|Amazon Pay Balance\s*(?::|-)?\s*(?:Rs\.?|INR|₹)|(?:from|by) (?:your )?Amazon Pay Balance/i;

/** The amounts of `sentence` that are not order figures, with where each stands. */
function amountsIn(sentence: string): { raw: string; at: number; end: number }[] {
  const out: { raw: string; at: number; end: number }[] = [];
  const money = new RegExp(AMAZON_MONEY, "ig");
  for (let m = money.exec(sentence); m; m = money.exec(sentence)) {
    if (ORDER_FIGURE.test(sentence.slice(Math.max(0, m.index - 30), m.index))) continue;
    out.push({ raw: m[1]!, at: m.index, end: m.index + m[0].length });
  }
  return out;
}

/**
 * The amount nearest the span [from, to) of `sentence`, or null. With
 * `notAcross`, one with words matching it between them does not count.
 */
function nearestAmount(sentence: string, from: number, to: number, notAcross?: RegExp): string | null {
  let best: { raw: string; at: number; end: number } | null = null;
  let gap = Infinity;
  for (const a of amountsIn(sentence)) {
    const d = a.end <= from ? from - a.end : a.at >= to ? a.at - to : 0;
    if (d < gap) { gap = d; best = a; }
  }
  if (best && notAcross) {
    const between = best.end <= from ? sentence.slice(best.end, from) : sentence.slice(to, best.at);
    if (notAcross.test(between)) return null;
  }
  return best ? best.raw : null;
}

/**
 * Amazon Pay's sentences: as `sentenceAt` splits them, and a stop before an amount ends
 * one too ("… Amazon Pay Balance. ₹149.00 was paid using …").
 */
function amazonSentences(flat: string): string[] {
  return flat.split(/(?<!\b(?:no|No|NO|Rs|Ref|ref))\.(?=\s+[A-Z(₹\d]|\s*$)/);
}

/**
 * How much of an Amazon.in payment came from the balance: the amount beside
 * "Amazon Pay Balance" in the sentence that says it paid; "whole" when that
 * sentence names no amount and no other way to pay was used; null when the
 * balance did not pay, or paid an untold part.
 */
function amazonBalancePart(flat: string): string | "whole" | null {
  const sentences = amazonSentences(flat);
  const i = sentences.findIndex((x) => BALANCE_FUNDING.test(x));
  if (i < 0) return null;
  const sentence = sentences[i]!;
  const mention = /Amazon Pay Balance/i.exec(sentence)!;
  const part = nearestAmount(sentence, mention.index, mention.index + mention[0].length, OTHER_FUNDING);
  if (part) return part;
  // No amount beside the balance: whole, unless another way to pay is named
  // with it, or with an amount elsewhere.
  if (amountsIn(sentence).length > 0 || OTHER_FUNDING.test(sentence)) return null;
  if (sentences.some((x) => OTHER_FUNDING.test(x) && amountsIn(x).length > 0)) return null;
  return "whole";
}

function isAmazonTopUp(text: string): boolean {
  return /\b(?:applied|added)\b/i.test(text) && /to your Amazon Pay balance/i.test(text);
}

/** Index of the body's sentence that says money went into the balance, or -1. */
function amazonTopUpSentence(sentences: string[]): number {
  return sentences.findIndex(isAmazonTopUp);
}

/**
 * The refunded amount: one labelled as the refund; else the one nearest
 * "to your Amazon Pay balance" in that sentence; else the first in the
 * sentence after it ("… applied to your Amazon Pay balance. Received Amount
 * … ₹967.04"); else, the sentence naming the refund, then the subject's.
 */
function amazonRefundAmount(subject: string, flat: string): string | null {
  const sentences = amazonSentences(flat);
  let i = amazonTopUpSentence(sentences);
  if (i < 0) i = sentences.findIndex((x) => /\brefund/i.test(x));
  if (i < 0) return amountsIn(subject)[0]?.raw ?? null;
  const here = sentences[i]!;
  const next = sentences[i + 1] ?? "";
  const LABELLED = new RegExp(String.raw`\brefund(?:ed)?(?:\s+amount)?\s*(?:of|:)?\s*` + AMAZON_MONEY + "|" + AMAZON_MONEY + String.raw`\s+(?:has been |was |is )?refunded`, "i");
  for (const x of [here, next]) {
    const m = LABELLED.exec(x);
    if (m) return m[1] ?? m[2]!;
  }
  const anchor = /to your Amazon Pay balance|\brefund/i.exec(here);
  const near = anchor ? nearestAmount(here, anchor.index, anchor.index + anchor[0].length) : null;
  return near ?? amountsIn(next)[0]?.raw ?? amountsIn(subject)[0]?.raw ?? null;
}

function wallet(amount: number, rawAmount: string, narration: string, flat: string): AlertRecord {
  const ref = /(?:Order ID|Reference ID)\s*:?\s*([\w-]{6,})/i.exec(flat);
  return {
    amount: amount as Paise,
    date: "" as IsoDate, when: "", rawAmount,
    accountLast4: null, cardLast4: null,
    narration,
    reference: ref ? ref[1]! : null,
    cardholderName: null, balance: null,
    walletHint: "amazon pay",
  };
}

export const ALERT_PROFILES: AlertProfile[] = [
  axisCard, axisAccount, axisSentence, axisCardSentence, yesCard, sbiCard, indusind, indusindCard,
  hdfcCard, hdfcAccount, hdfcAccountMore, iciciCard, iciciAccount, scCard, rblCard, hsbcCard, canaraCard,
  axisLoanCredit, canaraLoanCredit, axisNeftConfirmation, amazonPay,
];

/**
 * IMPORT-SND-17 · Banks and card issuers with no profile of their own. Their
 * alerts are read by `genericAlert` below, the one reader that is not written
 * against a known wording, so these senders are searched only together with
 * a transaction word (`buildQuery`), which keeps their offers out of the
 * fetch's cap.
 *
 * Domains rather than exact addresses: each bank sends alerts from more than
 * one address and most are moving to `.bank.in`, so both domains are named.
 */
export interface GenericSender { bank: string; domains: string[] }

export const GENERIC_SENDERS: GenericSender[] = [
  { bank: "sbi", domains: ["sbi.co.in", "sbi.bank.in"] },
  { bank: "kotak", domains: ["kotak.com", "kotak.bank.in", "kotak811.bank.in"] },
  { bank: "idfcfirst", domains: ["idfcfirstbank.com", "idfcfirst.bank.in"] },
  { bank: "bob", domains: ["bankofbaroda.com", "bankofbaroda.co.in", "bankofbaroda.bank.in", "bobcard.in"] },
  { bank: "pnb", domains: ["pnb.co.in", "pnb.bank.in"] },
  { bank: "union", domains: ["unionbankofindia.com", "unionbankofindia.co.in", "unionbankofindia.bank.in"] },
  { bank: "canara", domains: ["canarabank.bank.in"] },
  { bank: "boi", domains: ["bankofindia.co.in", "bankofindia.bank.in"] },
  { bank: "indianbank", domains: ["indianbank.co.in", "indianbank.bank.in"] },
  { bank: "iob", domains: ["iob.in", "iob.bank.in"] },
  { bank: "central", domains: ["centralbank.co.in", "centralbank.bank.in"] },
  { bank: "idbi", domains: ["idbibank.co.in", "idbi.bank.in"] },
  { bank: "federal", domains: ["federalbank.co.in", "federal.bank.in"] },
  { bank: "sib", domains: ["sib.co.in", "sib.bank.in"] },
  { bank: "kvb", domains: ["kvb.co.in", "kvb.bank.in"] },
  { bank: "csb", domains: ["csb.co.in", "csb.bank.in"] },
  { bank: "au", domains: ["aubank.in", "au.bank.in"] },
  { bank: "bandhan", domains: ["bandhanbank.com", "bandhan.bank.in"] },
  { bank: "equitas", domains: ["equitasbank.com", "equitas.bank.in"] },
  { bank: "ujjivan", domains: ["ujjivansfb.in", "ujjivan.bank.in"] },
  { bank: "dbs", domains: ["dbs.com"] },
  { bank: "amex", domains: ["aexp.com", "americanexpress.co.in"] },
  { bank: "onecard", domains: ["getonecard.app"] },
];

/** The bank a generic sender's domain belongs to, or null. A subdomain counts. */
export function genericBankFor(sender: string): string | null {
  const domain = sender.trim().toLowerCase().split("@")[1] ?? "";
  for (const g of GENERIC_SENDERS) {
    if (g.domains.some((d) => domain === d || domain.endsWith(`.${d}`))) return g.bank;
  }
  return null;
}

/**
 * IMPORT-SND-17 · Read an alert no profile could, by what every Indian bank
 * alert states: an amount, a past-tense verb, the account or card's masked
 * digits, and usually a date.
 *
 * Deliberately narrow. It reads nothing without all three of an amount, a
 * verb that says the money *has* moved, and masked digits to place it; a
 * notice of something still to come, a decline or an OTP is left alone. What
 * it reads goes to Review like every alert, and its narration keeps the
 * bank's own words.
 */
export function genericAlert(subject: string, body: string): AlertRecord | null {
  body = capped(body);
  const flat = body.replace(/\s+/g, " ");
  if (/\b(declined|failed|unsuccessful|one[- ]time password|OTP)\b/i.test(flat)) return null;

  const MONEY = String.raw`(?:INR|Rs\.?|₹)\s*[\d,]+(?:\.\d{1,2})?`;
  const VERB = String.raw`(?:has been|have been|is|was|were)\s+(?:successfully\s+)?(debited|credited|spent|withdrawn|deducted|refunded|reversed|charged)|\b(spent|withdrawn)\b|has been used for`;
  const verb = new RegExp(VERB, "i").exec(flat);
  if (!verb) return null;

  const { start, sentence } = sentenceAt(flat, verb.index);
  // IMPORT-61 · A notice of money still to come is no transaction, but only
  // when the verb's own sentence says so: "Your EMI of Rs 9,999 is due on
  // 10-12-2026" in a footer does not undo the debit before it.
  if (NOT_YET_A_TRANSACTION.test(sentence)) return null;
  if (!new RegExp(MONEY, "i").test(sentence)) return null;

  const money = new RegExp(MONEY, "ig");
  // The amount the verb speaks of: the nearest one, before or after it.
  const verbAt = verb.index - start;
  let rawAmount: string | null = null;
  let after = "";
  let best = Infinity;
  for (let m = money.exec(sentence); m; m = money.exec(sentence)) {
    // An available balance or limit is not the transaction's amount.
    const before = sentence.slice(Math.max(0, m.index - 30), m.index);
    if (/(bal(ance)?|limit|avl)\W*(is|:)?\s*$/i.test(before)) continue;
    const d = Math.abs(m.index - verbAt);
    if (d < best) { best = d; rawAmount = m[0]; after = sentence.slice(m.index + m[0].length, m.index + m[0].length + 12); }
  }
  if (!rawAmount) return null;
  // td 31-12 · "Rs. 1.5 lakh has been debited" is not ₹1.50 (see `runsOn`).
  if (runsOn(after)) return null;
  const amount = parseAlertAmount(rawAmount);
  if (amount === null || amount === 0) return null;

  const word = (verb[1] ?? verb[2] ?? "used").toLowerCase();
  const credit = /credited|refunded|reversed/.test(word);

  // The masked digits: "A/c XX1234", "account ending 1234", "Card no. XXXX1234",
  // "card ending with 1234", "**1234". At least three digits. The mask run is
  // one class, not a repeated group: "(?:[x*]+\s*)*" backtracks exponentially
  // on a long run of stars that ends in no digits (CodeQL, PR #68).
  const MASK = /\b(a\/c|acct|account|card)\b(?:\s+(?:no\.?|number|ending(?:\s+(?:with|in))?))*\s*[:.\-]?\s*(?:[xX*•][xX*•\s]*)?[xX*•\d]*?(\d{3,4})\b/ig;
  let accountLast4: string | null = null;
  let cardLast4: string | null = null;
  for (let m = MASK.exec(sentence); m; m = MASK.exec(sentence)) {
    // "Card" for a debit card still names the account's money; only a credit
    // card is placed on the card.
    const isCard = /card/i.test(m[1]!) && /credit\s+card/i.test(sentence.slice(Math.max(0, m.index - 30), m.index + m[0].length));
    if (isCard) { cardLast4 ??= m[2]!; } else { accountLast4 ??= m[2]!; }
    if (accountLast4 || cardLast4) break;
  }
  if (!accountLast4 && !cardLast4) return null;

  const dateText = GENERIC_DATE.exec(sentence)?.[0] ?? GENERIC_DATE.exec(flat)?.[0] ?? null;
  const date = dateText ? readGenericDate(dateText) : null;

  // Narration: the words after "towards", "at", "to", "by", "from" or "Info:"
  // up to " on <date>" or the sentence's end.
  const tail = /\b(?:towards|at|to|by|from|Info:)\s+(?!your\b|A\/c\b|account\b)(.+?)(?=\s+on\s+\d|\s+on\s+[A-Z][a-z]{2}\b|\s*\(|$)/i
    .exec(sentence.slice(verbAt));
  const narration = (tail?.[1] ?? sentence).replace(/^VPA\s+/i, "").trim().slice(0, 120) || subject;
  const ref = /\b(?:ref(?:erence)?(?:\s+no\.?|\s+number)?|UTR|RRN)\s*(?:is|:|-)?\s*([A-Z0-9]{6,22})\b/i.exec(flat);
  const bal = /(?:avl\.?|available)\s+(?:bal(?:ance)?|limit)\s*(?:is|:)?\s*((?:INR|Rs\.?|₹)\s*[\d,]+(?:\.\d{1,2})?)/i.exec(flat);

  return {
    amount: ((credit ? 1 : -1) * amount) as Paise,
    date: date ?? ("" as IsoDate),
    when: date ? dateText! : "",
    rawAmount,
    accountLast4: cardLast4 ? null : accountLast4,
    cardLast4,
    narration,
    reference: ref ? ref[1]! : extractReference(narration),
    cardholderName: greetedName(body),
    balance: bal ? (parseAlertAmount(bal[1]!) as Paise | null) : null,
  };
}

const SENTENCE_STOP = /(?<!\b(?:no|No|NO|Rs|Ref|ref|Avl|Bal|Trxn|Txn|Mr|Ms|Dr|A\/c))\.(?=\s+[A-Z(]|\s*$)/;

/**
 * The sentence of `flat` (whitespace already folded) around `index`, from the
 * last full stop that ends a sentence before it to the next one after it.
 * "Rs.591.00" has stops that end nothing. Nor does the stop of an
 * abbreviation: "A/c no. XX0000", "Ref. 4726".
 */
function sentenceAt(flat: string, index: number): { start: number; end: number; sentence: string } {
  const STOP = new RegExp(SENTENCE_STOP, "g");
  let start = 0;
  for (let m = STOP.exec(flat); m && m.index < index; m = STOP.exec(flat)) start = m.index + 1;
  STOP.lastIndex = index;
  const endMatch = STOP.exec(flat);
  const end = endMatch ? endMatch.index : flat.length;
  return { start, end, sentence: flat.slice(start, end) };
}

/** "16-09-2026", "05/09/26", "27-Aug-26", "27 Aug 2026", "08 Dec, 2026", "Apr 10, 2026". */
const GENERIC_DATE =
  /\b(\d{1,2}[-/]\d{1,2}[-/](?:\d{4}|\d{2})|\d{1,2}[-\s][A-Za-z]{3,9},?[-\s]\d{2,4}|[A-Za-z]{3,9}\s+\d{1,2},\s*\d{4})\b/;

function readGenericDate(text: string): IsoDate | null {
  const monthFirst = /^([A-Za-z]{3,9})\s+(\d{1,2}),\s*(\d{4})$/.exec(text);
  if (monthFirst) {
    const month = monthFromName(monthFirst[1]!.slice(0, 3));
    return month === null ? null : calendarDate(Number(monthFirst[3]), month, Number(monthFirst[2]));
  }
  return parseAlertDate(text.replace(",", "").replace(/\//g, "-"));
}

/**
 * A notice that names an amount and "debited" but has not happened yet —
 * ICICI's "will be debited from your … Credit Card" before a standing
 * instruction runs. It is not a transaction, and it is not an alert that could
 * not be read either.
 */
const NOT_YET_A_TRANSACTION = /\bwill be (?:debited|charged|deducted)\b|\bis due on\b/i;

/**
 * Some alerts reach us with the space between "INR" and the amount as a
 * non-breaking space in a charset the message did not declare, which decodes
 * to U+FFFD: Axis's card alert reads "INR�385". Both are a space here.
 */
function normaliseSpaces(text: string): string {
  return text.replace(/[ �]/g, " ");
}

/**
 * IMPORT-60 · How much of an alert's text is read: the first 16 KB. A real
 * alert is under 5 KB. Some of the patterns above (the generic reader's mask
 * run, Amazon Pay's "added … to your Amazon Pay balance") take time that grows
 * with the square of the text on a hostile message, such as a long run of
 * stars with no digit after it; capped here, no email can hold the fetch.
 */
export const ALERT_TEXT_MAX = 16 * 1024;

function capped(text: string): string {
  return text.length > ALERT_TEXT_MAX ? text.slice(0, ALERT_TEXT_MAX) : text;
}

/**
 * Parse an alert, trying each profile whose sender matches.
 *
 * `receivedDate` is the message's own date, used when the body carries a time
 * but no date (some IndusInd alerts).
 */
export function parseAlert(
  sender: string, subject: string, body: string, receivedDate?: IsoDate,
): { record: AlertRecord; bank: string } | null {
  const text = normaliseSpaces(capped(body));
  subject = capped(subject);
  let known: string | null = null;
  for (const profile of ALERT_PROFILES) {
    if (!profile.senders.some((s) => s.test(sender.trim()))) continue;
    known ??= profile.bank;
    const record = profile.parse(subject, text);
    if (record) {
      if (!record.date && receivedDate) record.date = receivedDate;
      if (record.date) return { record, bank: profile.bank };
    }
  }
  // IMPORT-SND-17 · No profile read it: a bank with none of its own, or a
  // new wording from one that has. The generic reader tries once.
  const bank = known ?? genericBankFor(sender);
  if (!bank || bank === "amazonpay") return null;
  const record = genericAlert(subject, text);
  if (!record) return null;
  if (!record.date && receivedDate) record.date = receivedDate;
  return record.date ? { record, bank } : null;
}

/**
 * IMPORTS-SCHEDULES-34 · A message from an alert sender that reads like a
 * transaction — an amount and "spent", "debited", "credited" — but that no
 * profile could read. Such a message was dropped without a word; the fetch
 * now says one was left unread. Promotions and OTPs from the same senders
 * name no such verb beside an amount, and stay quiet.
 */
export function looksLikeUnreadAlert(sender: string, body: string): boolean {
  if (!ALERT_PROFILES.some((p) => p.senders.some((s) => s.test(sender.trim())))
    && genericBankFor(sender) === null) return false;
  const flat = normaliseSpaces(capped(body)).replace(/\s+/g, " ");
  // Amazon Pay's receipts for UPI or card payments are left alone on purpose
  // (see `amazonPay`), so they are not "unread". One that says the balance
  // paid, and was still not read (a split that does not say the balance's
  // part), is.
  if (/@amazonpay\.in$/i.test(sender.trim())) {
    return amazonSentences(flat).some((x) => BALANCE_FUNDING.test(x))
      && /\b(?:paid|successful)\b/i.test(flat) && /(?:INR|Rs\.?|₹)\s*[\d,]+/i.test(flat);
  }
  if (!/(?:INR|Rs\.?|₹)\s*[\d,]+/i.test(flat)) return false;
  // IMPORT-61 · A verb whose own sentence is no notice of money still to come
  // ("will be debited", "is due on"); such a notice elsewhere in the body, an
  // EMI reminder in a footer, does not make the alert quiet.
  const VERB = /\b(?:spent|debited|credited|refunded|withdrawn)\b/gi;
  for (let m = VERB.exec(flat); m; m = VERB.exec(flat)) {
    if (!NOT_YET_A_TRANSACTION.test(sentenceAt(flat, m.index).sentence)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** The name in "Dear <name>," — the cardholder, which may be an add-on holder. */
function greetedName(body: string): string | null {
  // A word of the name may be a bare initial — "Kavya R Pillai".
  const m = /Dear\s+([A-Z][A-Za-z]*\.?(?:\s+[A-Z][A-Za-z]*\.?){0,3})\s*,/.exec(body);
  const name = m?.[1]?.trim();
  return name && !/^(customer|card ?holder|card member|sir|madam|user)$/i.test(name) ? name : null;
}

function extractReference(narration: string): string | null {
  const m = /\b(\d{9,20})\b/.exec(narration);
  return m ? m[1]! : null;
}

/** A date written anywhere in an alert's subject or body, as text. */
const ALERT_DATE_TEXT = /\b(\d{1,2}[-/][A-Za-z0-9]{2,9}[-/]\d{2,4})\b/;

function dateFromReceived(body: string): IsoDate | null {
  const m = ALERT_DATE_TEXT.exec(body);
  return m ? parseAlertDate(m[1]!) : null;
}
