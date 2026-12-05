/**
 * TAXYEAR-1 · What the Income-tax Act, 2025 renamed, as data keyed by year.
 *
 * The 2025 Act replaced the 1961 Act from 1 April 2026. For the money in this
 * app it changed three kinds of label and nothing else:
 *
 *  - The year. "Previous year" and "assessment year" became one "tax year",
 *    the twelve months of the financial year beginning 1 April (s3). So the
 *    year that began on 1 April 2026 is "Tax year 2026-27", where the year
 *    before it is still "FY 2025-26 (AY 2026-27)", and its return is still
 *    filed under the 1961 Act.
 *  - Section numbers. 80C is section 123, 87A is section 156, and so on. A
 *    household that has said "80C" for twenty years will look for it, so the
 *    old number stays and the new one sits beside it: "80C (s123)".
 *  - Form numbers, under the Income-tax Rules, 2026. Form 16 is Form 130 and
 *    26AS is Form 168.
 *
 * Why a table and not strings in the templates: the mapping is the Act's, not
 * ours, and an amendment can move a number. Keyed by tax year like the slabs
 * (`RULES` in tax.ts), so a later year that changes nothing uses the newest
 * entry at or before it, and an earlier year has none at all.
 *
 * ## Only what was read
 *
 * Secondary sources disagree on several of these numbers (one maps 24(b) to
 * s22, another 16 to s22; one gives 139 as s210, another s263; one guessed
 * 111A as s197, which is in fact 112's). Every entry below was checked against
 * the section's own page on incometaxindia.gov.in, retrieved 02-12-2026; the
 * page is named beside it. A section whose new number was not read there is
 * left out, and its label shows the old number alone rather than a guess.
 */

/** The first tax year under the Income-tax Act, 2025: the year from 1 April 2026. */
export const FIRST_TAX_YEAR = 2026;

/** Whether the year starting in `fy` is a "tax year" under the 2025 Act. */
export function isTaxYear(fy: number): boolean {
  return fy >= FIRST_TAX_YEAR;
}

function span(fy: number): string {
  return `${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;
}

/**
 * The year as the law of that year names it. "Tax year 2026-27" from the
 * 2025 Act's first year (s3(1), incometaxindia.gov.in/w/section-3-1, read
 * 02-12-2026); "FY 2025-26 (AY 2026-27)" before it, since that year's return
 * is filed for an assessment year under the 1961 Act.
 */
export function formatTaxYear(fy: number): string {
  return isTaxYear(fy) ? `Tax year ${span(fy)}` : `FY ${span(fy)} (AY ${span(fy + 1)})`;
}

/** The 1961 Act sections this app names on screen. */
export type OldSection =
  | "80C" | "80D" | "80CCD(1B)" | "80CCD(2)" | "80TTA" | "80TTB" | "80E" | "80G"
  | "24(b)" | "16(ia)" | "87A" | "115BAC" | "111A" | "112" | "112A" | "234C" | "139" | "10(13A)"
  | "234A" | "234B" | "211" | "70" | "74" | "197A";

/**
 * Old section → the 2025 Act's, by the tax year it took effect. Each entry was
 * read on the department's page for the new section, 02-12-2026:
 *
 *   80C        s123  /w/section-123-96  "Deduction for life insurance premia, …
 *                    contributions to provident fund", ₹1,50,000 under Schedule XV
 *   80D        s126  /w/section-126-96  "Deduction in respect of health insurance premia"
 *   80CCD(2)   s124(1) /w/section-124-98  employer's contribution, 14% / 10% of salary
 *   80CCD(1B)  s124(3) same page        own contribution, up to ₹50,000
 *   80TTA      s153  /w/section-153-90  ₹10,000, savings interest, not a senior (153(2)(a))
 *   80TTB      s153  same page          ₹50,000, deposit interest, a senior (153(2)(b))
 *   24(b)      s22   /w/section-22-218  interest on borrowed capital, 22(1)(b); ₹2,00,000 cap 22(2)(a)
 *   16(ia)     s19   /w/section-19-199  standard deduction, ₹75,000 under s202(1), ₹50,000 otherwise
 *   87A        s156  /w/section-156-88  rebate; ₹60,000 to ₹12,00,000 under s202(1)
 *   115BAC     s202  /w/section-202-78  "New tax regime for individuals, HUF and others"
 *   111A       s196  /w/section-196-78  STCG on STT-paid equity, 20%
 *   112        s197  /w/section-197-78  "Tax on long-term capital gains", 12.5%
 *   112A       s198  /w/section-198-78  LTCG on STT-paid equity, 12.5% above ₹1,25,000
 *   234C       s425  /w/section-425-5   "Interest for deferment of advance tax"
 *   139        s263  /w/section-263-72  "Return of income" (not s210)
 *
 * Read 03-12-2026 (TAX-5, LOSSES-1, FORM121-1):
 *
 *   234A       s423  /documents/d/guest/faqs-on-interest-under-section-423-424-425-426 ("234A … 423")
 *   234B       s424  /w/section-424-6  "Interest for defaults in payment of advance tax"
 *   211        s408  /w/section-408-6  "Instalments of advance tax and due dates"
 *   70         s108  /w/section-108-103 "Set off of losses under same head of income"
 *   74         s111  /w/section-111-102 "Carry forward and set off of loss from Capital gains"
 *   197A       s393(6) /documents/d/guest/form-121-faqs (Form 121, replacing 15G/15H)
 *
 * Not verified, so not mapped: 80E, 80G, and HRA's 10(13A) (moved into a
 * schedule of exempt income; the schedule's number was not read).
 */
export const SECTION_MAP: Record<number, Partial<Record<OldSection, string>>> = {
  2026: {
    "80C": "123",
    "80D": "126",
    "80CCD(2)": "124(1)",
    "80CCD(1B)": "124(3)",
    "80TTA": "153",
    "80TTB": "153",
    "24(b)": "22",
    "16(ia)": "19",
    "87A": "156",
    "115BAC": "202",
    "111A": "196",
    "112": "197",
    "112A": "198",
    "234C": "425",
    "139": "263",
    "234A": "423",
    "234B": "424",
    "211": "408",
    "70": "108",
    "74": "111",
    "197A": "393(6)",
  },
};

/** The new section for `old` in tax year `fy`, or null before the 2025 Act or where none was verified. */
export function newSection(fy: number, old: OldSection): string | null {
  const years = Object.keys(SECTION_MAP).map(Number).filter((y) => y <= fy).sort((a, b) => b - a);
  for (const y of years) {
    const found = SECTION_MAP[y]![old];
    if (found) return found;
  }
  return null;
}

/**
 * The old section with the new one beside it from TY 2026-27: "80C (s123)".
 * Before then, or for a section whose new number was not verified, the old
 * number alone.
 */
export function sectionLabel(fy: number, old: OldSection): string {
  const now = newSection(fy, old);
  return now ? `${old} (s${now})` : old;
}

/** The forms this app's copy names. */
export type TaxForm = "16" | "26AS";

/**
 * Income-tax Rules, 2026 renumbered them. Read 02-12-2026 on the department's
 * FAQs: "Form No. 130 replaces Form 16 issued under the Income-tax Rules, 1962"
 * (incometaxindia.gov.in/documents/d/guest/form-130-faqs); "Form No. 168
 * (Earlier Form No. 26 AS)" (…/form-168-faqs).
 */
const FORMS_FROM_2026: Record<TaxForm, string> = { "16": "130", "26AS": "168" };

/**
 * The form as the year's Rules name it. "Form 130 (was Form 16)" and "Form 168
 * (was 26AS)" from TY 2026-27; "Form 16" and "26AS" before, since FY 2025-26's
 * certificates were issued under the 1962 Rules.
 */
export function formLabel(fy: number, form: TaxForm): string {
  const old = form === "16" ? "Form 16" : "26AS";
  return isTaxYear(fy) ? `Form ${FORMS_FROM_2026[form]} (was ${old})` : old;
}

/**
 * TAXYEAR-2 · One cautious line on which return form may fit, or null.
 *
 * For AY 2026-27 (FY 2025-26) the Income-tax (Second Amendment) Rules, 2026,
 * notified 30-03-2026, let ITR-1 (Sahaj) carry long-term gains under s112A up
 * to ₹1,25,000, for a resident individual with total income up to ₹50 lakh,
 * salary, up to two houses and other sources; not for a company director or
 * someone holding unlisted equity shares. Source: SCC Online blog,
 * "Income Tax (Amendment) Rules 2026: changes in ITR forms AY 2026-27",
 * 02-04-2026, read 02-12-2026.
 *
 * Shown only for that year, and only where the gains are that one kind: some
 * s112A gain within the exemption and nothing else — no short-term or other
 * long-term gain, nothing slab-rated, unplaced, exempt or from a buyback. The
 * income test is taken on the larger of the two regimes' total income, so a
 * figure near the line is not called eligible on the kinder reading. No
 * source was found for the forms of tax year 2026-27, so none is offered.
 */
export const ITR1_LTCG_LIMIT = 1_25_000 * 100;
export const ITR1_INCOME_LIMIT = 50_00_000 * 100;

export function itrFormHint(
  fy: number,
  estimate: { old: { totalIncome: number }; new: { totalIncome: number } } | null,
  gains: {
    buckets: {
      equityLong: number; equityShort: number; otherLong: number; slabRated: number; unclassified: number;
      exempt?: number; buybackDividend?: number; buybacks?: readonly unknown[];
    };
  } | null,
): string | null {
  if (fy !== 2025 || !estimate || !gains) return null;
  const b = gains.buckets;
  if (b.equityLong <= 0 || b.equityLong > ITR1_LTCG_LIMIT) return null;
  if (b.equityShort || b.otherLong || b.slabRated || b.unclassified || b.exempt || b.buybackDividend) return null;
  if ((b.buybacks?.length ?? 0) > 0) return null;
  if (Math.max(estimate.old.totalIncome, estimate.new.totalIncome) > ITR1_INCOME_LIMIT) return null;
  return "On these figures ITR-1 (Sahaj) may be the form for AY 2026-27: it now takes long-term gains on listed " +
    "shares and equity funds up to ₹1,25,000 (s112A) where total income is up to ₹50 lakh. It is for a resident " +
    "with at most two houses, and not for a company director or someone holding unlisted shares. An estimate, " +
    "so check the form's own conditions before you file.";
}
