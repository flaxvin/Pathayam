/**
 * RATES-1 · The government's published small-savings and EPF rates, by date.
 *
 * This file is data, and the only place the rates live. A PPF or EPF whose
 * terms say "follow the government rate" (deposit_terms.rate_source =
 * 'government') earns, each month, the rate this table gives for that month;
 * see `deposits/accrual.ts`. The other schemes are here for reference: a
 * post-office time deposit, RD, NSC, KVP, SCSS or MIS keeps the rate it was
 * opened at for its whole life, and the form shows this quarter's figures so
 * that rate is easy to type in.
 *
 * ## Adding a quarter (docs/operations.md, "Small-savings rates")
 *
 * The Ministry of Finance announces the next quarter's rates on or just
 * before the last working day of the quarter, and the Department of Posts
 * circulates them as an SB Order. Add one line to SMALL_SAVINGS_QUARTERS,
 * with the order you read in `source`. An unchanged quarter is exactly:
 *
 *   quarter("2026-27 Q4", SINCE_Q4_2023_24, unchanged("DoP SB Order NN/2026 (DD-12-2026), <where read>", "<DD-MM-YYYY read>")),
 *
 * and a quarter that changes a rate names a new rates object above the list,
 * as SINCE_Q4_2023_24 does. Never add a quarter before its order is out. EPFO's rate for a financial year is
 * recommended by its Central Board of Trustees around February and ratified
 * by the government a few months later: add one entry to EPF_YEARS then.
 * Nothing else changes; `government-rates.test.ts` checks the table is
 * continuous and in order.
 *
 * Rates are in basis points: 7.1% is 710.
 */

import type { IsoDate } from "../core/dates.ts";

export const SCHEMES = [
  "ppf", "ssy", "scss", "nsc", "kvp", "mis", "td1", "td2", "td3", "td5", "rd", "savings",
] as const;
export type Scheme = (typeof SCHEMES)[number];

export const SCHEME_LABELS: Record<Scheme, string> = {
  ppf: "PPF",
  ssy: "Sukanya Samriddhi",
  scss: "Senior Citizens' Savings",
  nsc: "NSC",
  kvp: "Kisan Vikas Patra",
  mis: "Monthly Income Scheme",
  td1: "Post office TD, 1 year",
  td2: "Post office TD, 2 years",
  td3: "Post office TD, 3 years",
  td5: "Post office TD, 5 years",
  rd: "Post office RD, 5 years",
  savings: "Post office savings",
};

export interface SmallSavingsQuarter {
  /** "2026-27 Q3": the financial year and its quarter. */
  quarter: string;
  /** First and last day the rates apply, inclusive. */
  from: IsoDate;
  to: IsoDate;
  rates: Record<Scheme, number>;
  /** The order the figures were read from, and when. */
  source: string;
}

export interface EpfYear {
  /** "2025-26". Runs 1 April to 31 March. */
  fy: string;
  from: IsoDate;
  to: IsoDate;
  rateBp: number;
  source: string;
}

/*
 * Q3 and Q4 of 2023-24 are read from the full table in Department of Posts
 * SB Order No. 23/2023 of 29-12-2023 (utilities.cept.gov.in/dop/pdfbind.ashx?id=9312),
 * retrieved 02-12-2026. Q4 raised the 3-year TD from 7.0 to 7.1 and Sukanya
 * Samriddhi from 8.0 to 8.2; nothing has changed since.
 */
const Q3_2023_24: Record<Scheme, number> = {
  ppf: 710, ssy: 800, scss: 820, nsc: 770, kvp: 750, mis: 740,
  td1: 690, td2: 700, td3: 700, td5: 750, rd: 670, savings: 400,
};
const SINCE_Q4_2023_24: Record<Scheme, number> = { ...Q3_2023_24, td3: 710, ssy: 820 };

/**
 * One quarter of the table, from its name: "2026-27 Q4" is 01-01-2027 to
 * 31-03-2027. Q1 of a financial year starts on 1 April.
 */
export function quarter(name: string, rates: Record<Scheme, number>, source: string): SmallSavingsQuarter {
  const m = /^(\d{4})-(\d{2}) Q([1-4])$/.exec(name);
  if (!m) throw new Error(`Not a quarter: ${name}`);
  const q = Number(m[3]);
  const year = q === 4 ? Number(m[1]) + 1 : Number(m[1]);
  const first = q === 4 ? 1 : 4 + (q - 1) * 3;
  const last = first + 2;
  const pad = (n: number) => String(n).padStart(2, "0");
  // The quarters end in March, June, September and December: 31, 30, 30, 31.
  const lastDay = last === 6 || last === 9 ? 30 : 31;
  return {
    quarter: name,
    from: `${year}-${pad(first)}-01` as IsoDate,
    to: `${year}-${pad(last)}-${lastDay}` as IsoDate,
    rates,
    source,
  };
}

/** Each quarter's order says its rates "shall remain unchanged from" the quarter before. */
const unchanged = (order: string, retrieved = "02-12-2026") =>
  `${order}: unchanged from the quarter before. Retrieved ${retrieved}.`;

export const SMALL_SAVINGS_QUARTERS: readonly SmallSavingsQuarter[] = [
  quarter("2023-24 Q3", Q3_2023_24,
    "DoP SB Order 23/2023 (29-12-2023), table, earlier column. Retrieved 02-12-2026."),
  quarter("2023-24 Q4", SINCE_Q4_2023_24,
    "DoP SB Order 23/2023 (29-12-2023), table. Retrieved 02-12-2026."),
  quarter("2024-25 Q1", SINCE_Q4_2023_24,
    unchanged("DoP SB Order 01/2024 (21-03-2024), indiapost.gov.in SB_Order_2024.pdf")),
  quarter("2024-25 Q2", SINCE_Q4_2023_24,
    unchanged("DoP SB Order 04/2024 (28-06-2024), indiapost.gov.in SB_Order_2024.pdf")),
  quarter("2024-25 Q3", SINCE_Q4_2023_24,
    unchanged("DoP SB Order 08/2024 (30-09-2024), indiapost.gov.in SB_Order_2024.pdf")),
  quarter("2024-25 Q4", SINCE_Q4_2023_24,
    unchanged("DoP SB Order 10/2024, citing the MoF OM of 31-12-2024, cept.gov.in pdfbind id=11432")),
  quarter("2025-26 Q1", SINCE_Q4_2023_24,
    unchanged("DoP SB Order 04/2025 (28-03-2025), read as reproduced on staffnews.in")),
  quarter("2025-26 Q2", SINCE_Q4_2023_24,
    unchanged("DoP SB Order 09/2025 (30-06-2025), read as reproduced on staffnews.in")),
  quarter("2025-26 Q3", SINCE_Q4_2023_24,
    unchanged("DoP SB Order 14/2025 (30-09-2025), cept.gov.in pdfbind id=12265")),
  quarter("2025-26 Q4", SINCE_Q4_2023_24,
    unchanged("DoP SB Order 17/2025 and MoF OM F.No.1/4/2019-NS (31-12-2025), cept.gov.in pdfbind id=14490")),
  quarter("2026-27 Q1", SINCE_Q4_2023_24,
    unchanged("DoP SB Order 01/2026 (30-03-2026), cept.gov.in pdfbind id=14728")),
  quarter("2026-27 Q2", SINCE_Q4_2023_24,
    unchanged("DoP SB Order 07/2026 (30-06-2026), cept.gov.in pdfbind id=15124")),
  quarter("2026-27 Q3", SINCE_Q4_2023_24,
    unchanged("DoP SB Order 12/2026 (30-09-2026), read as reproduced on staffnews.in (ECE_15533.pdf)")),
];

/*
 * EPF: the rate the Central Board of Trustees recommended, as the Ministry of
 * Labour's press releases give it. Retrieved 02-12-2026. 2026-27 is not
 * declared until around February 2027.
 */
export const EPF_YEARS: readonly EpfYear[] = [
  { fy: "2023-24", from: "2023-04-01", to: "2024-03-31", rateBp: 825,
    source: "PIB, CBT 235th meeting, 10-02-2024 (labour.gov.in pib2004768.pdf)." },
  { fy: "2024-25", from: "2024-04-01", to: "2025-03-31", rateBp: 825,
    source: "PIB, CBT 237th meeting, 28-02-2025 (labour.gov.in pib2106914.pdf)." },
  { fy: "2025-26", from: "2025-04-01", to: "2026-03-31", rateBp: 825,
    source: "CBT 239th meeting, 02-03-2026 (newsonair.gov.in); ratification reported June 2026." },
];
