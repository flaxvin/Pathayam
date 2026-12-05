/**
 * FX-daily · Exchange rates, fetched once a day at 04:00 IST.
 *
 * Frankfurter publishes the ECB's reference rates once each working day, in
 * the European afternoon, so by 04:00 IST the previous day's rate is out and
 * nothing later that morning will change it. One run a day is therefore all a
 * rate is worth, and it is pinned to the clock the way the midnight price
 * refresh is (portfolio/nightly.ts), not left to wherever the six-hourly
 * housekeeping tick happens to land.
 *
 * What it fetches is every currency the household uses against the base
 * currency (household.base_currency): budgets and their accounts when
 * FEATURE_MULTI_CURRENCY is on, and foreign holdings and hand-valued accounts
 * whenever the assets module is on, because those are valued in the base
 * currency whether or not budgets are. If nothing is foreign it does nothing
 * at all, and makes no request.
 *
 * - **One at a time.** A run that starts while another is in flight joins it
 *   rather than fetching again.
 * - **Timeout, retries, backoff.** Each request is abandoned after
 *   `timeoutMs`; a failed one is retried up to `attempts` times with P5's
 *   exponential backoff. A rate that still fails keeps the last one stored,
 *   with its date shown and marked stale past R32.4's window.
 * - **The demo** makes one small request for every currency at once (base and
 *   symbols in a single URL) with no retries, so a public instance never
 *   multiplies traffic to a free service.
 * - **Catching up.** At start the app runs it straight away if the last
 *   successful run is older than the most recent 04:00 IST, so a box that was
 *   off at four does not wait a day.
 */

import type { DB } from "../db/db.ts";
import { queryOne } from "../db/db.ts";
import type { Config } from "../config.ts";
import { recordFetchedFxRate } from "../domain/assets.ts";
import { baseCurrency, currenciesInUse } from "../domain/fx.ts";
import { currencyInfo, isCurrency } from "../core/currency.ts";
import { backoffMs, fetchFxRate, isPublishedDate } from "./providers.ts";
import { lastIstAt } from "./nightly.ts";
import { recordJobRun } from "../ops/backup.ts";

export const FX_JOB = "fx-rates";
export const FX_HOUR_IST = 4;

export interface FxRunOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Tries per currency, the first included. */
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface FxRunOutcome {
  /** Currencies asked about. Empty means nothing was foreign: no request made. */
  currencies: string[];
  updated: string[];
  failed: { currency: string; message: string }[];
  requests: number;
}

let inFlight: Promise<FxRunOutcome | null> | null = null;

/** Whether a run is in flight now; tests use it to check the single-flight rule. */
export function fxRunInFlight(): boolean {
  return inFlight !== null;
}

/**
 * The daily run. Null when there is nothing foreign to rate. Concurrent calls
 * share one run.
 */
export function dailyFxRefresh(
  db: DB, config: Pick<Config, "features" | "demoMode">, opts: FxRunOptions = {},
): Promise<FxRunOutcome | null> {
  if (inFlight) return inFlight;
  inFlight = run(db, config, opts).finally(() => { inFlight = null; });
  return inFlight;
}

async function run(
  db: DB, config: Pick<Config, "features" | "demoMode">, opts: FxRunOptions,
): Promise<FxRunOutcome | null> {
  const base = baseCurrency(db);
  const currencies = currenciesInUse(db, {
    multiCurrency: config.features.multiCurrency, assets: config.features.assets,
  }).filter((c) => isCurrency(c));
  if (currencies.length === 0 || !isCurrency(base) || !currencyInfo(base).published) return null;

  const outcome: FxRunOutcome = { currencies, updated: [], failed: [], requests: 0 };
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref()));

  if (config.demoMode) {
    // One request for all of them: rates quoted per one unit of the base, then
    // turned round to be stored the way every other rate is (foreign → base).
    const published = currencies.filter((c) => currencyInfo(c).published);
    const rates = published.length > 0
      ? (outcome.requests++, await fetchAllFromBase(base, published, opts.fetchImpl, timeoutMs))
      : null;
    for (const currency of published) {
      const perBase = rates?.rates[currency];
      if (rates && perBase && Number.isFinite(perBase) && perBase > 0) {
        const refused = recordFetchedFxRate(db, {
          base: currency, quote: base, rate: Number((1 / perBase).toPrecision(10)),
          asOf: rates.date, source: "frankfurter",
        });
        if (refused) outcome.failed.push({ currency, message: refused });
        else outcome.updated.push(currency);
      } else {
        outcome.failed.push({ currency, message: "Not in the demo's one daily request." });
      }
    }
    // FX-PEG · What the ECB does not publish is fetched on its own, once.
    for (const currency of currencies.filter((c) => !currencyInfo(c).published)) {
      outcome.requests++;
      const rate = await fetchFxRate(currency, base, { fetchImpl: opts.fetchImpl, timeoutMs });
      if (rate.ok) {
        const refused = recordFetchedFxRate(db, {
          base: currency, quote: base, rate: rate.price / 1_000_000, asOf: rate.asOf, source: rate.source,
        });
        if (refused) outcome.failed.push({ currency, message: refused });
        else outcome.updated.push(currency);
      } else {
        outcome.failed.push({ currency, message: rate.message });
      }
    }
  } else {
    const attempts = Math.max(1, opts.attempts ?? 3);
    for (const currency of currencies) {
      let last = "";
      let done = false;
      for (let attempt = 0; attempt < attempts && !done; attempt++) {
        if (attempt > 0) await sleep(backoffMs(attempt));
        outcome.requests++;
        const rate = await fetchFxRate(currency, base, { fetchImpl: opts.fetchImpl, timeoutMs });
        if (rate.ok) {
          // SEC (td 03-12) · A rate a fifth away from the last is not retried:
          // the feed answered, and asking again gets the same answer.
          const refused = recordFetchedFxRate(db, {
            base: currency, quote: base, rate: rate.price / 1_000_000,
            asOf: rate.asOf, source: rate.source,
          });
          if (refused) last = refused;
          else outcome.updated.push(currency);
          done = refused === null;
          if (refused) break;
        } else {
          last = rate.message;
        }
      }
      if (!done) outcome.failed.push({ currency, message: last });
    }
  }

  recordJobRun(
    db, FX_JOB, outcome.failed.length > 0 ? "failed" : "ok",
    `${outcome.updated.length} updated (${outcome.updated.join(", ") || "none"}), ` +
      `${outcome.failed.length} failed${outcome.failed.length ? ` (${outcome.failed.map((f) => f.currency).join(", ")})` : ""}` +
      // SEC (td 03-12) · A refused rate says why, on Health.
      outcome.failed.filter((f) => / is kept\.$/.test(f.message)).map((f) => ` ${f.message}`).join(""),
  );
  return outcome;
}

async function fetchAllFromBase(
  base: string, symbols: string[], fetchImpl: typeof fetch | undefined, timeoutMs: number,
): Promise<{ date: string; rates: Record<string, number> } | null> {
  const doFetch = fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `https://api.frankfurter.dev/v1/latest?base=${base}&symbols=${symbols.join(",")}`;
    const response = await doFetch(url, { signal: controller.signal });
    if (!response.ok) return null;
    const body = await response.json() as { date?: string; rates?: Record<string, number> };
    return isPublishedDate(body.date) && body.rates ? { date: body.date, rates: body.rates } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether the run at the most recent 04:00 IST was missed: no successful run
 * since then. Read at start, so a box that was off at four catches up.
 */
export function fxRunMissed(db: DB, now: Date = new Date()): boolean {
  // TD3 nit · The last *successful* run, as the comment above says. Reading
  // the last run whatever its status meant a four o'clock run that failed
  // (the provider down) was not retried when the box next started.
  const last = queryOne<{ started_at: string }>(
    db,
    `SELECT started_at FROM job_runs WHERE job = ? AND status = 'ok' ORDER BY started_at DESC LIMIT 1`,
    FX_JOB,
  );
  if (!last) return true;
  const due = lastIstAt(now, FX_HOUR_IST);
  // job_runs stores IST timestamps with an offset, which Date parses exactly.
  const ran = new Date(last.started_at);
  return Number.isNaN(ran.getTime()) || ran.getTime() < due.getTime();
}
