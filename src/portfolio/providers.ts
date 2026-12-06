/**
 * `07` §6 · Price and FX providers.
 *
 * P1 · Each sits behind one interface: given an identifier, return a price
 * with its currency, date and source, **or a typed failure**. Never a throw
 * that a caller might swallow, and never a zero standing in for "unknown".
 *
 * P7 · Every call is server-side. The PWA never talks to a provider — that
 * would leak a key into the client and multiply calls by the number of devices.
 *
 * P8 · Only a symbol goes out. No provider receives holdings, quantities or
 * anything identifying the household.
 *
 * P9 · The app works with every provider disabled. Manual price entry is a
 * first-class path (R26.6), not a degraded one.
 *
 * ## What is verified and what is not
 *
 * `07` §6 is explicit about this, and it is repeated here because the code has
 * to act on it:
 *
 * - **MFAPI** — response shape verified live on 26-08-2026. NAV is a *string*
 *   and dates are DD-MM-YYYY.
 * - **Frankfurter** — verified live. v2 is pinned, v1 is the fallback.
 * - **NSE and BSE bhavcopy** — URLs, headers and columns verified live on
 *   13-11-2026; see bhavcopy.ts (PRICES-1).
 * - **Alpha Vantage** — the endpoint, the `.BSE` suffix and the quota are
 *   verified, but **the `GLOBAL_QUOTE` field names are not**. The adapter
 *   therefore reads defensively and reports a typed failure rather than
 *   guessing, and says so in the failure message.
 *
 * `10` §3.3 adds that MFAPI is a third-party wrapper over AMFI and can vanish
 * without recourse; the mitigation is that R24.6 stores the ISIN, so a second
 * adapter reading AMFI's own file can be slotted in behind this interface.
 */

import type { IsoDate } from "../core/dates.ts";
import { todayIST, isIsoDate } from "../core/dates.ts";
import { price as toMicroRupees, type MicroRupees } from "./holdings.ts";
import { bhavcopy } from "./bhavcopy.ts";
import { EUR_PEGS, USD_PEGS, currencyInfo, isCurrency } from "../core/currency.ts";

export type ProviderName = "mfapi" | "amfi" | "frankfurter" | "alphavantage" | "bhavcopy" | "manual" | "peg" | "currency-api";

export interface PriceResult {
  ok: true;
  price: MicroRupees;
  currency: string;
  /** R26.2 · The date the price was published, never the date it was fetched. */
  asOf: IsoDate;
  source: ProviderName;
  name?: string;
  isin?: string | null;
  /** The clock, injected in tests; providers that walk back over days need it. */
  now?: Date;
}

export interface PriceFailure {
  ok: false;
  /** Typed, so a caller can tell "throttled" from "no such symbol". */
  reason: "not-found" | "throttled" | "unavailable" | "unparseable" | "not-configured" | "isin-changed";
  message: string;
  source: ProviderName;
  /** PRICES-3 · With "isin-changed": the ISIN the exchange now lists the symbol under. */
  newIsin?: string;
}

export type PriceOutcome = PriceResult | PriceFailure;

export interface Provider {
  name: ProviderName;
  /** P5 · The app enforces its own ceiling rather than discovering one. */
  dailyCallCeiling: number | null;
  fetchPrice(symbol: string, opts?: FetchOptions): Promise<PriceOutcome>;
}

export interface FetchOptions {
  fetchImpl?: typeof fetch;
  apiKey?: string | null;
  timeoutMs?: number;
  /**
   * PRICES-1 · The instrument's ISIN, for a provider that can look one up
   * beside the symbol (the bhavcopy matches on it first). Never sent anywhere.
   */
  isin?: string | null;
}

function fail(source: ProviderName, reason: PriceFailure["reason"], message: string): PriceFailure {
  return { ok: false, reason, message, source };
}

async function getJson(
  url: string, opts: FetchOptions,
): Promise<{ ok: true; body: unknown } | { ok: false; status: number }> {
  const doFetch = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 10_000);
  try {
    const response = await doFetch(url, { signal: controller.signal });
    if (!response.ok) return { ok: false, status: response.status };
    return { ok: true, body: await response.json() };
  } catch {
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

/** MFAPI dates are DD-MM-YYYY; everything internal is YYYY-MM-DD. */
export function parseMfapiDate(value: string): IsoDate | null {
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(value.trim());
  return match ? `${match[3]}-${match[2]}-${match[1]}` : null;
}

/**
 * `07` §6.2 · Indian mutual fund NAV, from MFAPI.
 *
 * No key, no quota — which is why `09` §6.3 makes it the primary and
 * near-sufficient provider for this household's portfolio.
 */
export const mfapi: Provider = {
  name: "mfapi",
  dailyCallCeiling: null,

  async fetchPrice(schemeCode, opts = {}) {
    const result = await getJson(`https://api.mfapi.in/mf/${encodeURIComponent(schemeCode)}/latest`, opts);
    if (!result.ok) {
      return result.status === 404
        ? fail("mfapi", "not-found", `No scheme with code ${schemeCode}.`)
        : fail("mfapi", "unavailable", `MFAPI did not answer (HTTP ${result.status}).`);
    }

    const body = result.body as {
      status?: string;
      meta?: { scheme_name?: string; isin_growth?: string | null };
      data?: { date?: string; nav?: string }[];
    };

    if (body.status && body.status !== "SUCCESS") {
      return fail("mfapi", "not-found", `MFAPI reported "${body.status}" for ${schemeCode}.`);
    }

    const latest = body.data?.[0];
    if (!latest?.nav || !latest.date) {
      return fail("mfapi", "unparseable", "MFAPI returned no NAV for that scheme.");
    }

    const asOf = parseMfapiDate(latest.date);
    // NAV is a string and must be parsed as a decimal, never assumed a float
    // literal — §6.2 is explicit about this.
    const nav = Number(latest.nav);
    if (!asOf || !Number.isFinite(nav) || nav <= 0) {
      return fail("mfapi", "unparseable", `Could not read "${latest.nav}" as a NAV.`);
    }
    // WEALTH-4 (06-12-2026) · The NAV's date is checked as a rate's is: a real
    // day, not after today. A row dated ahead would be stored and then win as
    // the latest price over every true NAV until its date came round.
    if (!isPublishedDate(asOf)) {
      return fail("mfapi", "unparseable", `MFAPI dated that NAV ${latest.date}, which is not a day it could have been published.`);
    }

    return {
      ok: true,
      price: toMicroRupees(nav),
      currency: "INR",
      asOf,
      source: "mfapi",
      name: body.meta?.scheme_name,
      // R24.6 / `10` §3.3: the ISIN is what makes a provider swap survivable.
      isin: body.meta?.isin_growth ?? null,
    };
  },
};

/**
 * UI-7 · The class AMFI's scheme category settles for tax, when it settles it.
 *
 * MFAPI's scheme meta carries AMFI's category ("Equity Scheme - Flexi Cap
 * Fund", "Debt Scheme - Liquid Fund"). SEBI's categorisation puts at least 65%
 * in equity for every "Equity Scheme" category, so one is an equity fund;
 * a "Debt Scheme" is a debt fund. A hybrid's tax treatment turns on its actual
 * equity share, and "Other Scheme" covers index funds and FoFs of any kind, so
 * those are left for the household to classify.
 */
export function assetClassFromSchemeCategory(category: string | null | undefined): "equity" | "debt" | null {
  const group = schemeCategoryGroup(category);
  return group === "equity" || group === "debt" ? group : null;
}

export type SchemeGroup = "equity" | "debt" | "hybrid" | "life-cycle" | "solution-oriented" | "other";

/**
 * CASJAN-6 · The SEBI group a scheme's AMFI category falls in.
 *
 * SEBI's circular HO/24/13/15(2)2026-IMD-RAC4/I/5764/2026 of 26-02-2026
 * (sebi.gov.in, read 03-12-2026) groups schemes as Equity, Debt, Hybrid, Life
 * Cycle Funds and Other, and discontinues Solution Oriented schemes, which
 * are to be merged into similar ones. A Life Cycle Fund is "an open ended
 * fund with attributes of predetermined maturity and glide path", with the
 * maturity in its name ("Life Cycle Fund 2045"): its equity share falls as
 * that year nears, so like a hybrid it settles no tax class by its category,
 * and the household says. How AMFI words the new group in its category
 * string is not yet seen, so a category or a name that says "life cycle" is
 * enough.
 */
export function schemeCategoryGroup(category: string | null | undefined, name?: string | null): SchemeGroup | null {
  const text = (category ?? "").toLowerCase();
  const head = text.split("-")[0]!.trim();
  if (/life\s*-?\s*cycle/.test(text) || /\blife\s*-?\s*cycle\s+fund\b/i.test(name ?? "")) return "life-cycle";
  if (head === "equity scheme") return "equity";
  if (head === "debt scheme") return "debt";
  if (head === "hybrid scheme") return "hybrid";
  if (head === "solution oriented scheme") return "solution-oriented";
  if (head === "other scheme") return "other";
  return null;
}

/** CASJAN-6 · The maturity year a Life Cycle Fund carries in its name, by SEBI's rule. */
export function lifeCycleMaturityYear(name: string): number | null {
  const m = /\blife\s*-?\s*cycle\s+fund\s*[-–]?\s*(20\d{2})\b/i.exec(name);
  return m ? Number(m[1]) : null;
}

/**
 * UI-7 · A scheme's AMFI category, from MFAPI, or null when it cannot be had.
 * Asked once, when a fund is chosen from the search; a failure only means the
 * fund starts unclassified, as every fund did before.
 */
export async function fetchSchemeCategory(
  schemeCode: string, opts: FetchOptions = {},
): Promise<string | null> {
  if (!/^\d{1,10}$/.test(schemeCode.trim())) return null;
  const result = await getJson(
    `https://api.mfapi.in/mf/${encodeURIComponent(schemeCode.trim())}/latest`,
    { timeoutMs: 3_000, ...opts },
  );
  if (!result.ok) return null;
  const category = (result.body as { meta?: { scheme_category?: unknown } } | null)?.meta?.scheme_category;
  return typeof category === "string" ? category : null;
}

export interface SchemeSearchResult {
  schemeCode: string;
  schemeName: string;
}

/**
 * `07` §6.2 · The onboarding path.
 *
 * S13b shows the **full** scheme name, because Direct and Regular plans are
 * different scheme codes with different NAVs and are otherwise indistinguishable.
 */
export async function searchSchemes(
  query: string, opts: FetchOptions = {},
): Promise<SchemeSearchResult[]> {
  const result = await getJson(
    `https://api.mfapi.in/mf/search?q=${encodeURIComponent(query)}`, opts,
  );
  if (!result.ok) return [];
  const rows = result.body as { schemeCode?: number; schemeName?: string }[];
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r.schemeCode && r.schemeName)
    .map((r) => ({ schemeCode: String(r.schemeCode), schemeName: r.schemeName! }));
}

/**
 * `07` §6.3 · FX reference rates, from Frankfurter.
 *
 * R32.2 · These are **daily reference rates published on working days**, not
 * live ticks. Nothing here may imply tradeable pricing.
 */
export async function fetchFxRate(
  base: string, quote: string, opts: FetchOptions & { on?: IsoDate } = {},
): Promise<PriceOutcome> {
  if (base === quote) {
    return { ok: true, price: toMicroRupees(1), currency: quote, asOf: opts.on ?? todayIST(), source: "frankfurter" };
  }

  // FX-PEG · A currency the ECB does not publish: through the dollar where it
  // has a fixed peg, otherwise from the community daily rates.
  if (isCurrency(base) && !currencyInfo(base).published) {
    // TD3-DOCS-1 · The lev is fixed to the euro, the Gulf currencies to the dollar.
    const anchor = EUR_PEGS[base] !== undefined ? "EUR" : "USD";
    const peg = anchor === "EUR" ? EUR_PEGS[base] : USD_PEGS[base];
    if (peg !== undefined) {
      const usd = quote === anchor
        ? { ok: true as const, price: toMicroRupees(1), asOf: opts.on ?? todayIST() }
        : await fetchFxRate(anchor, quote, opts);
      if (!usd.ok) {
        const name = anchor === "EUR" ? "euro" : "US dollar";
        return { ...usd, message: `${base} is priced through its ${name} peg. ${usd.message}` };
      }
      return {
        ok: true, price: toMicroRupees(Number(((usd.price / 1_000_000) * peg).toPrecision(10))),
        currency: quote, asOf: usd.asOf, source: "peg",
      };
    }
    return fetchCommunityFxRate(base, quote, opts);
  }

  // v2 is pinned; v1 is the documented fallback (§6.3).
  const url = opts.on
    ? `https://api.frankfurter.dev/v1/${opts.on}?base=${base}&symbols=${quote}`
    : `https://api.frankfurter.dev/v2/rate/${base}/${quote}`;

  const result = await getJson(url, opts);
  if (!result.ok) {
    return fail("frankfurter", "unavailable", `Frankfurter did not answer (HTTP ${result.status}).`);
  }

  const body = result.body as {
    date?: string; rate?: number; rates?: Record<string, number>;
  };
  const rate = body.rate ?? body.rates?.[quote];
  const asOf = body.date;

  // SEC (td 03-12) · A feed's answer is checked as the community feed's is: a
  // rate above zero, on a real date. A zero stored for USD→INR valued every
  // dollar at nothing, and the next Revalue booked the balance as a loss.
  if (!Number.isFinite(rate) || !(rate! > 0) || !isPublishedDate(asOf)) {
    return fail("frankfurter", "unparseable", `No ${base}/${quote} rate in the response.`);
  }

  return {
    ok: true,
    price: toMicroRupees(rate!),
    currency: quote,
    // R32.3: the date the rate was actually published, so a weekend lookup is
    // labelled Friday rather than silently forward-filled.
    asOf,
    source: "frankfurter",
  };
}

/**
 * SEC (td 03-12) · A rate's publication date, as a feed gives it: a real
 * calendar date, and not after today. Anything else ("latest", "2026-13-45",
 * a year ahead) is a broken or hostile answer, never a row's as_of.
 */
export function isPublishedDate(value: unknown): value is IsoDate {
  return isIsoDate(value) && value <= todayIST();
}

/**
 * FX-PEG · A daily rate for a currency the ECB does not publish (the Kuwaiti
 * dinar, which is pegged to a basket), from the community exchange-api
 * (github.com/fawazahmed0/exchange-api): keyless, CC0, updated daily, and
 * served from jsDelivr with Cloudflare Pages as its documented fallback.
 */
export async function fetchCommunityFxRate(
  base: string, quote: string, opts: FetchOptions & { on?: IsoDate } = {},
): Promise<PriceOutcome> {
  const b = base.toLowerCase();
  const q = quote.toLowerCase();
  const version = opts.on ?? "latest";
  const urls = [
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${version}/v1/currencies/${b}.json`,
    `https://${version}.currency-api.pages.dev/v1/currencies/${b}.json`,
  ];
  let status = 0;
  for (const url of urls) {
    const result = await getJson(url, opts);
    if (!result.ok) {
      status = result.status;
      continue;
    }
    const body = result.body as { date?: string } & Record<string, unknown>;
    const table = body[b] as Record<string, number> | undefined;
    const rate = table?.[q];
    if (!isPublishedDate(body.date) || !Number.isFinite(rate) || !(rate! > 0)) {
      return fail("currency-api", "unparseable", `No ${base}/${quote} rate in the response.`);
    }
    return { ok: true, price: toMicroRupees(rate!), currency: quote, asOf: body.date, source: "currency-api" };
  }
  return fail("currency-api", "unavailable", `The community exchange rates did not answer (HTTP ${status}).`);
}

/**
 * `07` §6.4 · Equities and ETFs, from Alpha Vantage.
 *
 * `09` §6.3 makes this **optional**: the household holds mutual funds, so the
 * app must work with no key configured at all.
 *
 * The `GLOBAL_QUOTE` field names are **[unverified]** — §6.4 says so and warns
 * against assuming them from memory. So the parser tries the documented shape,
 * falls back to scanning for a plausible price field, and returns a typed
 * failure naming the problem rather than inventing a number.
 */
export const alphaVantage: Provider = {
  name: "alphavantage",
  // §6.4 verified: 25 requests per day on the free tier. Enforced app-side.
  dailyCallCeiling: 25,

  async fetchPrice(symbol, opts = {}) {
    if (!opts.apiKey) {
      return fail(
        "alphavantage", "not-configured",
        "No Alpha Vantage key is configured. Equity prices can be entered manually.",
      );
    }

    const result = await getJson(
      `https://www.alphavantage.co/query?function=GLOBAL_QUOTE` +
        `&symbol=${encodeURIComponent(symbol)}&apikey=${encodeURIComponent(opts.apiKey)}`,
      opts,
    );
    if (!result.ok) {
      return fail("alphavantage", "unavailable", `Alpha Vantage did not answer (HTTP ${result.status}).`);
    }

    const body = result.body as Record<string, unknown>;

    // Exceeding the quota returns a message rather than data (§6.4).
    if (typeof body.Note === "string" || typeof body.Information === "string") {
      return fail(
        "alphavantage", "throttled",
        "Alpha Vantage is rate-limiting: 25 calls a day on the free tier.",
      );
    }
    if (typeof body["Error Message"] === "string") {
      return fail("alphavantage", "not-found", `Alpha Vantage does not know "${symbol}".`);
    }

    const quote = body["Global Quote"] as Record<string, string> | undefined;
    if (!quote) {
      return fail(
        "alphavantage", "unparseable",
        "Alpha Vantage returned no quote block. The response shape was never " +
          "verified against a real key — check it before relying on this provider.",
      );
    }

    const priceField = Object.entries(quote).find(([k]) => /price/i.test(k))?.[1];
    const dateField = Object.entries(quote).find(([k]) => /trading day|latest/i.test(k))?.[1];
    const value = Number(priceField);

    if (!Number.isFinite(value) || value <= 0) {
      return fail(
        "alphavantage", "unparseable",
        `Could not find a price in the quote for "${symbol}".`,
      );
    }

    // OPS-9 (td 06-12d) · The trading day is checked as a NAV's is (WEALTH-4):
    // a real day, not after today. "2026-02-30" and a day ahead were stored.
    const asOf = dateField && /^\d{4}-\d{2}-\d{2}$/.test(dateField) ? dateField : todayIST();
    if (!isPublishedDate(asOf)) {
      return fail(
        "alphavantage", "unparseable",
        `Alpha Vantage dated that price ${dateField}, which is not a day it could have been published.`,
      );
    }

    return {
      ok: true,
      price: toMicroRupees(value),
      // .BSE means rupees; anything else is assumed the listing currency.
      currency: symbol.endsWith(".BSE") ? "INR" : "USD",
      asOf,
      source: "alphavantage",
    };
  },
};

/**
 * `10` §3.3 · AMFI, the fallback behind MFAPI.
 *
 * MFAPI is a third-party JSON wrapper over AMFI's published NAVs, not AMFI
 * itself, and can disappear without notice or recourse. This reads the source
 * directly. R24.6's stored ISIN is what makes the swap possible: MFAPI is
 * keyed by scheme code, AMFI by ISIN, and a holding carrying both is a holding
 * that survives losing either.
 *
 * Format verified 27-08-2026 against the live file — the errata asked for
 * exactly that before coding:
 *
 *   Scheme Code;ISIN Div Payout/ISIN Growth;ISIN Div Reinvestment;Scheme Name;
 *   Plan;Option;Net Asset Value;Date
 *   135762;INF846K01WO1;-;Axis Children's Fund;Direct Plan;Growth Option;30.4829;27-Aug-2026
 *
 * Two things the format demands. A scheme carries **two** ISINs — growth or
 * payout in column 2, reinvestment in column 3 — and a holding may be
 * identified by either. And the file is one 1.5MB document covering every
 * scheme in India, so fetching it per instrument would be absurd: it is
 * fetched once and served from memory for the rest of the refresh run.
 */
const AMFI_NAV_URL = "https://www.amfiindia.com/spages/NAVAll.txt";

/** How long a fetched file stays usable. One refresh run, not one day. */
const AMFI_CACHE_MS = 10 * 60 * 1000;

interface AmfiEntry {
  nav: MicroRupees;
  asOf: IsoDate;
  name: string;
}

let amfiCache: { at: number; byIsin: Map<string, AmfiEntry> } | null = null;

/** Exposed for tests, and for a health page that wants a cold read. */
export function clearAmfiCache(): void {
  amfiCache = null;
}

const AMFI_MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

/** AMFI dates are DD-Mmm-YYYY. */
export function parseAmfiDate(value: string): IsoDate | null {
  const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(value.trim());
  if (!match) return null;
  const month = AMFI_MONTHS[match[2]!.toLowerCase()];
  return month ? `${match[3]}-${month}-${match[1]!.padStart(2, "0")}` as IsoDate : null;
}

export function parseAmfiFile(text: string): Map<string, AmfiEntry> {
  const byIsin = new Map<string, AmfiEntry>();

  for (const line of text.split(/\r?\n/)) {
    // Scheme lines have eight fields; AMC headings and blank separators do not.
    const parts = line.split(";");
    if (parts.length < 8) continue;

    const nav = Number(parts[6]!.trim());
    const asOf = parseAmfiDate(parts[7] ?? "");
    if (!Number.isFinite(nav) || nav <= 0 || !asOf) continue;

    const entry: AmfiEntry = {
      nav: Math.round(nav * 1_000_000) as MicroRupees,
      asOf,
      name: (parts[3] ?? "").trim(),
    };

    // Both ISIN columns map to the same scheme; "-" means the plan has no
    // ISIN of that kind.
    for (const isin of [parts[1], parts[2]]) {
      const key = (isin ?? "").trim().toUpperCase();
      if (key && key !== "-") byIsin.set(key, entry);
    }
  }

  return byIsin;
}

export const amfi: Provider = {
  name: "amfi",
  // AMFI publishes a static file. There is no key and no documented limit —
  // but it is 1.5MB, so the cache above is the real ceiling.
  dailyCallCeiling: null,

  async fetchPrice(isin: string, opts: FetchOptions = {}): Promise<PriceOutcome> {
    const key = isin.trim().toUpperCase();
    if (!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(key)) {
      return fail(
        "amfi", "unparseable",
        "AMFI is keyed by ISIN, and that does not look like one.",
      );
    }

    if (!amfiCache || Date.now() - amfiCache.at > AMFI_CACHE_MS) {
      const doFetch = opts.fetchImpl ?? fetch;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 30_000);
      try {
        const response = await doFetch(AMFI_NAV_URL, { signal: controller.signal });
        if (!response.ok) {
          return fail("amfi", "unavailable", `AMFI returned ${response.status}.`);
        }
        amfiCache = { at: Date.now(), byIsin: parseAmfiFile(await response.text()) };
      } catch {
        return fail("amfi", "unavailable", "AMFI could not be reached.");
      } finally {
        clearTimeout(timer);
      }
    }

    const entry = amfiCache.byIsin.get(key);
    if (!entry) {
      return fail("amfi", "not-found", "No scheme in AMFI's file carries that ISIN.");
    }
    // WEALTH-4 (06-12-2026) · Checked here and not while parsing, because the
    // file is cached and "not after today" is asked on the day of the lookup.
    if (!isPublishedDate(entry.asOf)) {
      return fail("amfi", "unparseable", "AMFI's file dates that scheme's NAV on a day it could not have been published.");
    }

    return {
      ok: true,
      price: entry.nav,
      currency: "INR",
      // R26.2: the date AMFI published it, never the date we fetched it. Some
      // rows in that file are years old, and pretending otherwise would be the
      // exact failure FW9 exists to prevent.
      asOf: entry.asOf,
      source: "amfi",
      name: entry.name,
      isin: key,
    };
  },
};

export const PROVIDERS: Record<string, Provider> = {
  mfapi,
  amfi,
  alphavantage: alphaVantage,
  bhavcopy,
};

// ---------------------------------------------------------------------------
// P5 · The app's own daily ceiling
// ---------------------------------------------------------------------------

/**
 * P5 · "a hard daily call ceiling per provider that the app enforces itself
 * rather than discovering by being throttled."
 *
 * P6 · The remaining quota is shown wherever a manual refresh is offered, and
 * F27.1 puts it on the health page.
 */
export interface QuotaState {
  provider: ProviderName;
  used: number;
  ceiling: number | null;
  remaining: number | null;
  exhausted: boolean;
}

export function quotaFor(provider: Provider, usedToday: number): QuotaState {
  const ceiling = provider.dailyCallCeiling;
  return {
    provider: provider.name,
    used: usedToday,
    ceiling,
    remaining: ceiling === null ? null : Math.max(0, ceiling - usedToday),
    exhausted: ceiling !== null && usedToday >= ceiling,
  };
}

/**
 * P5 · Jitter, so a fleet of refreshes does not arrive as a burst. Small and
 * deterministic in tests via the injected random.
 */
export function jitterMs(random: () => number = Math.random, maxMs = 30_000): number {
  return Math.floor(random() * maxMs);
}

/** P5 · Exponential backoff on failure, capped so it cannot stall a day. */
export function backoffMs(attempt: number): number {
  return Math.min(2 ** attempt * 1_000, 15 * 60_000);
}
