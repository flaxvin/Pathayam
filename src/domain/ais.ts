/**
 * TAX-AIS · A member's Annual Information Statement, as figures, and what the
 * tax page does with them.
 *
 * Reading the PDF is `src/import/ais.ts`; this is the checking, the storage
 * and the arithmetic. Three rules shape it:
 *
 *   · **Only the member's own.** Everything is keyed by the member, the same
 *     as `tax_declarations`. There is no way to ask for another member's AIS,
 *     and an AIS whose PAN is not the member's saved PAN is refused.
 *   · **Figures, not the file.** What is kept per line is a category, the
 *     information description, the reporting bank or employer, the amount and
 *     the TDS. The PAN is read to check ownership and then dropped.
 *   · **It suggests; the form decides.** Nothing here writes the declaration.
 *     The page offers the AIS's TDS and income the way it offers policy
 *     premiums (INSURANCE-1): it raises a figure, never lowers one, and nothing
 *     is saved until the form is.
 */

import type { DB } from "../db/db.ts";
import { execute, queryAll, queryOne, newId } from "../db/db.ts";
import { nowIST, fiscalYearRange, formatFiscalYear } from "../core/dates.ts";
import type { Paise } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { assertKnownYear, type AgeBand } from "./tax.ts";
import { getIdentity } from "../import/identity.ts";
import type { AisCategory, AisLine, AisStatement } from "../import/ais.ts";
import { isClearlyTds } from "../import/ais.ts";
import { fullMemberCount } from "./member-scope.ts";

/** A PAN shown masked, the way the identity screen shows it. */
function maskPan(pan: string): string {
  return `${pan.slice(0, 4).toUpperCase()}••••${pan.slice(-2).toUpperCase()}`;
}

export interface AisCheck {
  /** Whether the file's PAN was compared with a saved one. */
  panChecked: boolean;
  /** Said on the page after the import; none of them stop it. */
  warnings: string[];
}

/**
 * Whether `statement` may be imported for `memberId` into `fy`.
 *
 * Refused: a year other than the one on screen (the member chose a year and
 * the file is another), a year the app has no slabs for (the same refusal the
 * page gives for that year, TAX-FY25-1), and a PAN that is not the member's
 * saved one. With no saved PAN, it is imported with a warning, since the app
 * has nothing to check it against.
 */
export function checkAis(db: DB, memberId: string, fy: number, statement: AisStatement): AisCheck {
  // The file's year first: sending somebody to a year with no slabs would
  // only end in this refusal there.
  assertKnownYear(statement.fy);
  if (statement.fy !== fy) {
    throw new Refusal(
      `That AIS is for ${formatFiscalYear(statement.fy)}, and this page is ${formatFiscalYear(fy)}. ` +
      `Switch to ${formatFiscalYear(statement.fy)} above and upload it there. Nothing was imported.`,
    );
  }

  const saved = getIdentity(db, memberId)?.pan ?? null;
  if (saved) {
    if (saved.trim().toUpperCase() !== statement.pan.toUpperCase()) {
      throw new Refusal(
        `That AIS is for PAN ${maskPan(statement.pan)}, not the PAN saved for you (${maskPan(saved)}). ` +
        "Each member imports their own AIS, signed in as themselves. Nothing was imported.",
      );
    }
    return { panChecked: true, warnings: [] };
  }
  return {
    panChecked: false,
    warnings: [
      `No PAN is saved for you, so this could not be checked as yours (it is for ${maskPan(statement.pan)}). ` +
      "Save your PAN in Settings, under opening statements without typing a password, and the next import will check it.",
    ],
  };
}

/**
 * Replace the member's AIS for the year with this one. Idempotent: the same
 * file twice leaves the same lines, never twice as many.
 */
export function replaceAis(
  db: DB, memberId: string, fy: number, statement: AisStatement, check: AisCheck,
): void {
  execute(db, `DELETE FROM ais_lines WHERE member_id = ? AND fy = ?`, memberId, fy);
  execute(
    db,
    `INSERT INTO ais_imports (member_id, fy, imported_at, pan_checked, not_read) VALUES (?,?,?,?,?)
     ON CONFLICT (member_id, fy) DO UPDATE SET
       imported_at = excluded.imported_at, pan_checked = excluded.pan_checked, not_read = excluded.not_read`,
    memberId, fy, nowIST(), check.panChecked ? 1 : 0, JSON.stringify(statement.notRead),
  );
  for (const line of statement.lines) {
    execute(
      db,
      `INSERT INTO ais_lines (id, member_id, fy, section, category, code, label, source, amount, tds)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      newId(), memberId, fy, line.section, line.category, line.code, line.label, line.source,
      line.amount, line.tds,
    );
  }
}

/** Forget the member's AIS for the year. Their own only, by construction. */
export function deleteAis(db: DB, memberId: string, fy: number): boolean {
  execute(db, `DELETE FROM ais_lines WHERE member_id = ? AND fy = ?`, memberId, fy);
  return execute(db, `DELETE FROM ais_imports WHERE member_id = ? AND fy = ?`, memberId, fy) > 0;
}

export interface AisSourceTotal { source: string; amount: Paise; tds: Paise }

export interface AisSummary {
  fy: number;
  importedAt: string;
  panChecked: boolean;
  notRead: { part: string; lines: number }[];
  /** TDS by deductor, largest first. */
  tdsBySource: AisSourceTotal[];
  tdsTotal: Paise;
  /** Income by kind, after the per-source de-duplication below. */
  salary: Paise;
  interestSavings: Paise;
  interestDeposit: Paise;
  interestOther: Paise;
  dividends: Paise;
  /** Sale value of securities and fund units, as reported. Information only. */
  securitiesSold: Paise;
  /**
   * What the app recorded as sale proceeds for this member's own holdings in
   * the year, in rupee-priced instruments — the reconciliation hint beside
   * `securitiesSold`. The app's gains engine stays the source for gains.
   */
  appSaleProceeds: Paise;
  /**
   * DEC-W30-2 · Deposit interest from payers that are not a bank, co-operative
   * bank or post office, as far as the app can tell: counted in
   * `interestOther`, not `interestDeposit`, so 80TTB is not taken on it.
   */
  companyDepositInterest: { source: string; amount: Paise; why: "marked" | "tds-only" }[];
  /** Lines of a category the estimate does not use, kept so the page can list them. */
  unread: { label: string; source: string; amount: Paise }[];
  /** Salary + interest + dividends: what the gross income is raised to, at least. */
  incomeOffer: Paise;
}

interface Row {
  section: AisLine["section"]; category: AisCategory; code: string | null;
  label: string; source: string; amount: number; tds: number;
}

/** "STATE BANK OF INDIA (MUMS12345A)" and "State Bank of India" are one source. */
function sourceKey(source: string): string {
  return source.replace(/\([^)]*\)/g, "").replace(/[^A-Za-z0-9]+/g, " ").trim().toUpperCase();
}

/** "BAJAJ FINANCE LIMITED" and "Bajaj Finance" are one company. */
function companyKey(name: string): string {
  return sourceKey(name).replace(/\b(?:THE|LIMITED|LTD|PRIVATE|PVT|COMPANY|CO|CORPORATION|CORP)\b/g, " ")
    .replace(/\s+/g, " ").trim();
}

/**
 * DEC-W30-2 · The payers of the member's own deposits marked as with a
 * company: the account's institution, or its name where none is set (as the
 * TDS projection names a payer).
 */
function companyPayerNames(db: DB, memberId: string): string[] {
  const soleMember = fullMemberCount(db) <= 1;
  return queryAll<{ institution: string | null; nickname: string | null; name: string }>(
    db,
    `SELECT a.institution, a.nickname, a.name
       FROM deposit_terms d JOIN accounts a ON a.id = d.account_id
      WHERE d.payer_type = 'company' AND d.kind IN ('fd', 'rd')
        AND (a.holder_member_id = ? OR (a.holder_member_id IS NULL AND ? = 1 AND a.visibility = 'household'))`,
    memberId, soleMember ? 1 : 0,
  ).map((r) => (r.institution ?? "").trim() || r.nickname || r.name).filter((n) => companyKey(n) !== "");
}

/**
 * The member's AIS for the year, summarised, or null when none is imported.
 *
 * Income is de-duplicated per source and category: the same interest can be
 * reported twice, once by the bank's TDS return and once in its SFT, and the
 * department's Handbook (§4.3, §4.5) keeps the higher value per reporting
 * entity and marks the lower a duplicate. This does the same — the higher of
 * the TDS-side and SFT-side amount for one source — rather than adding both.
 * Whether a printed PDF already omits the duplicate is [unverified]; taking
 * the higher of two is right either way.
 */
export function aisSummary(db: DB, memberId: string, fy: number): AisSummary | null {
  const head = queryOne<{ imported_at: string; pan_checked: number; not_read: string }>(
    db, `SELECT imported_at, pan_checked, not_read FROM ais_imports WHERE member_id = ? AND fy = ?`, memberId, fy,
  );
  if (!head) return null;
  const rows = queryAll<Row>(
    db,
    `SELECT section, category, code, label, source, amount, tds
       FROM ais_lines WHERE member_id = ? AND fy = ? ORDER BY rowid`,
    memberId, fy,
  );

  const tds = new Map<string, AisSourceTotal>();
  for (const r of rows) {
    // Rows stored before review 2 may carry TCS or an uncategorised line's
    // figure in tds; neither is offered to the TDS box.
    if (r.tds <= 0 || !isClearlyTds(r)) continue;
    const key = sourceKey(r.source);
    const t = tds.get(key) ?? { source: r.source, amount: 0 as Paise, tds: 0 as Paise };
    t.amount = (t.amount + r.amount) as Paise;
    t.tds = (t.tds + r.tds) as Paise;
    tds.set(key, t);
  }
  const tdsBySource = [...tds.values()].sort((a, b) => b.tds - a.tds);

  // Per category, per source, per section; then the higher section per source.
  const perSource = (category: AisCategory): Map<string, number> => {
    const bySource = new Map<string, Map<string, number>>();
    for (const r of rows.filter((x) => x.category === category)) {
      const key = sourceKey(r.source);
      const sections = bySource.get(key) ?? new Map<string, number>();
      sections.set(r.section, (sections.get(r.section) ?? 0) + r.amount);
      bySource.set(key, sections);
    }
    return new Map([...bySource].map(([key, sections]) => [key, Math.max(...sections.values())]));
  };
  const income = (category: AisCategory): Paise =>
    [...perSource(category).values()].reduce((t, x) => t + x, 0) as Paise;

  /*
   * DEC-W30-2 · A 194A deduction is filed under "Interest from deposit"
   * whoever deducted it, and 80TTB was then taken on all of it. It covers a
   * bank's, a co-operative bank's and a post office's deposits only (s80TTB;
   * s153 of the 2025 Act) [verified 01-01-2027], so a senior with ₹50,000 of
   * NBFC deposit interest was shown ₹52,000 under the old regime against
   * ₹62,400. The AIS does not say what kind of payer a source is. Two signs
   * are used, and both can only lose a deduction, never add one:
   *
   *  - the member marked a deposit with that payer as with a company;
   *  - the source appears only as TDS-194A lines, with no interest statement
   *    (SFT-016) behind it, and its name has no "bank" or "post" in it. Banks
   *    and post offices file that statement for interest over ₹5,000
   *    (Rule 114E(5A), Table Sl. 3(i), (ii)).
   *
   * Deposit-taking NBFCs file the statement too (Sl. 3(iii)) [verified
   * 01-01-2027, incometaxindia.gov.in/w/rule-114e], so the second sign
   * misses them: marking the deposit is what catches those.
   */
  const marked = new Set(companyPayerNames(db, memberId).map(companyKey));
  const hasStatement = new Set(rows
    .filter((r) => r.section !== "tds" && (r.category === "interest-deposit" || r.category === "interest-savings"))
    .map((r) => sourceKey(r.source)));
  // Only a line printed with the 194A code is read as "TDS and nothing else".
  const beyond194A = new Set(rows
    .filter((r) => r.category === "interest-deposit" && !/^TDS-194A\b/i.test(r.code ?? ""))
    .map((r) => sourceKey(r.source)));
  const label = new Map(rows.map((r) => [sourceKey(r.source), r.source]));
  const companyDepositInterest: AisSummary["companyDepositInterest"] = [];
  for (const [key, amount] of perSource("interest-deposit")) {
    const why = marked.has(companyKey(key)) ? "marked" as const
      : !hasStatement.has(key) && !beyond194A.has(key) && !/\b(?:BANK|POST|POSTS|POSTAL|POSTMASTER|GPO|HPO)\b/.test(key) ? "tds-only" as const
      : null;
    if (why && amount > 0) companyDepositInterest.push({ source: label.get(key) ?? key, amount: amount as Paise, why });
  }
  const notBank = companyDepositInterest.reduce((t, x) => t + x.amount, 0);

  let notRead: { part: string; lines: number }[] = [];
  try {
    const parsed = JSON.parse(head.not_read) as unknown;
    if (Array.isArray(parsed)) {
      notRead = parsed.filter((x): x is { part: string; lines: number } =>
        !!x && typeof x.part === "string" && typeof x.lines === "number");
    }
  } catch { /* an unreadable note is no note */ }

  const salary = income("salary");
  const interestSavings = income("interest-savings");
  const interestDeposit = (income("interest-deposit") - notBank) as Paise;
  const interestOther = (income("interest-other") + notBank) as Paise;
  const dividends = income("dividend");

  return {
    fy,
    importedAt: head.imported_at,
    panChecked: head.pan_checked === 1,
    notRead,
    tdsBySource,
    tdsTotal: tdsBySource.reduce((s, t) => s + t.tds, 0) as Paise,
    salary, interestSavings, interestDeposit, interestOther, dividends, companyDepositInterest,
    securitiesSold: income("securities-sale"),
    appSaleProceeds: saleProceedsFor(db, memberId, fy),
    unread: rows.filter((r) => r.category === "unread")
      .map((r) => ({ label: r.label, source: r.source, amount: r.amount as Paise })),
    incomeOffer: (salary + interestSavings + interestDeposit + interestOther + dividends) as Paise,
  };
}

/**
 * What the app recorded as proceeds from sales in this member's own holdings
 * in the year — whose sale it is follows the account's holder, as in the
 * gains engine (WEALTH-7). Rupee-priced instruments only: the AIS's sales are
 * reported by Indian depositories and registrars (Handbook §4.30). Proceeds
 * here are net of charges; the AIS figure is the sale consideration, so a
 * small difference is expected.
 */
export function saleProceedsFor(db: DB, memberId: string, fy: number): Paise {
  const { from, to } = fiscalYearRange(fy);
  const soleMember = fullMemberCount(db) <= 1;
  const row = queryOne<{ total: number | null }>(
    db,
    `SELECT SUM(e.amount) AS total
       FROM holding_events e
       JOIN holdings h ON h.id = e.holding_id
       JOIN instruments i ON i.id = h.instrument_id
       LEFT JOIN accounts a ON a.id = h.account_id
      WHERE e.kind = 'sale' AND e.date BETWEEN ? AND ? AND i.currency = 'INR'
        AND (a.holder_member_id = ? OR (a.holder_member_id IS NULL AND ?))`,
    from, to, memberId, soleMember ? 1 : 0,
  );
  return (row?.total ?? 0) as Paise;
}

/**
 * The AIS's figures offered into the form: TDS raised to the AIS's total and
 * gross income raised to the AIS's salary, interest and dividends. Never
 * lowered — somebody whose own figure is higher knows something the AIS does
 * not (income it does not report) — and never saved here.
 */
export function applyAisSuggestion(
  typed: { gross: Paise; tds: Paise }, s: AisSummary,
): { gross: Paise; tds: Paise } {
  return {
    gross: Math.max(typed.gross, s.incomeOffer) as Paise,
    tds: Math.max(typed.tds, s.tdsTotal) as Paise,
  };
}

export interface AisIncomeSplit {
  /** The part of gross treated as salary: what the standard deduction is capped at. */
  salary: Paise;
  /** The rest: the AIS's interest and dividends, as far as gross includes them. */
  other: Paise;
  /** Of `other`, savings-bank interest, and other deposit interest (80TTA/80TTB base). */
  interestSavings: Paise;
  interestDeposits: Paise;
  /** TAX-64 · Of `other`, the AIS's dividends: surcharge capped at 15%, out of the 25%/37% band test. */
  dividends: Paise;
}

/**
 * DECA-1 · How much of a gross income is salary, given the member's AIS.
 *
 * "Use these figures" raises gross to salary + interest + dividends, and the
 * estimate used to treat all of it as salary, giving the standard deduction
 * against interest. Nothing new is stored: the split is worked out from the
 * saved gross and the AIS each time.
 *
 *   · Salary is at least the AIS's salary, and is whatever of gross is left
 *     over the AIS's interest and dividends — a gross typed above the AIS's
 *     figures is income the AIS does not know of, taken to be salary as it
 *     always was.
 *   · The rest is the AIS's interest and dividends. Where gross holds only part
 *     of them, it is placed against dividends and "other" interest first, then
 *     deposits, then savings — the order that never overstates 80TTA/80TTB.
 */
export function aisIncomeSplit(gross: Paise, s: AisSummary): AisIncomeSplit {
  const g = Math.max(0, gross);
  const nonSalary = s.interestSavings + s.interestDeposit + s.interestOther + s.dividends;
  const salary = Math.min(g, Math.max(s.salary, g - nonSalary));
  let left = g - salary;
  const take = (amount: number): number => {
    const used = Math.min(left, Math.max(0, amount));
    left -= used;
    return used;
  };
  const dividends = take(s.dividends);
  take(s.interestOther);
  const interestDeposits = take(s.interestDeposit);
  const interestSavings = take(s.interestSavings);
  return {
    salary: salary as Paise,
    other: (g - salary) as Paise,
    interestSavings: interestSavings as Paise,
    interestDeposits: interestDeposits as Paise,
    dividends: dividends as Paise,
  };
}

/**
 * DECA-1 · Whether someone born on `dob` (DDMMYYYY, as Settings keeps it for
 * statement passwords) is a senior citizen in financial year `fy`: 60 or over
 * at any time during the year [verified 21-11-2026, incometax.gov.in "Senior
 * Citizens and Super Senior Citizens for AY 2026-2027"]. Null when no date of
 * birth is saved. Residence is assumed, as elsewhere in the estimate.
 *
 * ENGINE-1 · An age is attained on the day before the birthday, so somebody
 * born on 1 April is 60 on the 31 March before — the last day of the year —
 * and is a senior citizen for that year. CBDT Circular 28/2016 says exactly
 * this for 1 April birthdays [verified 01-12-2026, incometaxindia.gov.in,
 * "Circular No. 28/2016 - Clarification regarding attaining prescribed age of
 * 60 years/80 years on 31st March itself in case of senior/very senior
 * citizens whose date of birth falls on 1st April"]. This stopped at 31 March,
 * so a saver born 01-04-1967 got 80TTA (₹10,000 on savings interest only) for
 * FY 2026-27 instead of 80TTB (₹50,000 on all deposit interest).
 */
export function seniorInYear(dob: string | null | undefined, fy: number): boolean | null {
  const band = ageBandInYear(dob, fy);
  return band === null ? null : band !== "under-60";
}

/**
 * ENGINE-P2 · The old regime's age band in financial year `fy`: 80 or over at
 * any time in the year is "very-senior", 60 or over "senior" [verified
 * 02-12-2026, incometaxindia.gov.in "Tax Rates"]. Circular 28/2016 covers a
 * 1 April birthday at 80 as at 60. Null when no date of birth is saved.
 */
export function ageBandInYear(dob: string | null | undefined, fy: number): AgeBand | null {
  const digits = (dob ?? "").replace(/\D/g, "");
  if (digits.length !== 8) return null;
  const born = `${digits.slice(4, 8)}-${digits.slice(2, 4)}-${digits.slice(0, 2)}`;
  if (born <= `${fy + 1 - 80}-04-01`) return "very-senior";
  if (born <= `${fy + 1 - 60}-04-01`) return "senior";
  return "under-60";
}
