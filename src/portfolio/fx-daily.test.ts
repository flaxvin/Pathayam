/**
 * FX-daily · Rates at 04:00 IST for every currency in use; nothing when
 * nothing is foreign; one run at a time; retries with backoff; one request on
 * the demo; a catch-up at start when four o'clock was missed. No network:
 * every fetch is a stub.
 */

import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { DB } from "../db/db.ts";
import { execute, queryAll } from "../db/db.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import { createAssetAccount } from "../domain/assets.ts";
import { nextIstAt, lastIstAt, everyIstAt } from "./nightly.ts";
import { dailyFxRefresh, fxRunMissed, fxRunInFlight, FX_JOB } from "./fx-daily.ts";
import { recordJobRun } from "../ops/backup.ts";
import { PLAN_PRESETS } from "../features.ts";

const actor = { memberId: "m-ravi", source: "ui" as const };
const off = { features: { ...PLAN_PRESETS.selfhost.features }, demoMode: false };
const on = { features: { ...PLAN_PRESETS.selfhost.features, multiCurrency: true }, demoMode: false };

function stub(answer: (url: string, n: number) => { ok: boolean; body?: unknown }) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const a = answer(url, calls.length);
    return {
      ok: a.ok, status: a.ok ? 200 : 503,
      json: async () => a.body,
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const rateBody = (rate: number) => ({ date: "2026-12-01", base: "X", quote: "INR", rate });
const noSleep = async () => {};

let db: DB;
beforeEach(() => {
  db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
});

function rates(db: DB) {
  return queryAll<{ base: string; quote: string; rate: number }>(
    db, `SELECT base, quote, rate FROM fx_rates ORDER BY base`,
  ).map((r) => ({ ...r }));
}

describe("FX-daily · when it runs", () => {
  test("04:00 IST is 22:30 UTC the evening before", () => {
    assert.equal(nextIstAt(new Date("2026-12-01T12:00:00Z"), 4).toISOString(), "2026-12-01T22:30:00.000Z");
    assert.equal(nextIstAt(new Date("2026-12-01T22:30:00Z"), 4).toISOString(), "2026-12-02T22:30:00.000Z");
    assert.equal(lastIstAt(new Date("2026-12-01T23:00:00Z"), 4).toISOString(), "2026-12-01T22:30:00.000Z");
  });

  test("the timer fires at four, not at midnight", () => {
    let now = new Date("2026-12-01T12:00:00Z");
    const timers: { fn: () => void; ms: number }[] = [];
    let runs = 0;
    const t = everyIstAt(4, () => { runs++; }, {
      now: () => now, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
      clearTimer: () => {},
    });
    assert.equal(timers[0]!.ms, 10.5 * 60 * 60 * 1000);
    now = new Date("2026-12-01T22:30:00Z");
    timers[0]!.fn();
    assert.equal(runs, 1);
    t.stop();
  });

  test("a missed four o'clock is caught up at start, a kept one is not", () => {
    const now = new Date("2026-12-02T03:00:00Z"); // 08:30 IST
    assert.equal(fxRunMissed(db, now), true, "never run");
    execute(db, `INSERT INTO job_runs (job, started_at, finished_at, status, detail) VALUES (?,?,?,?,?)`,
      FX_JOB, "2026-12-01T04:05:00.000+05:30", "2026-12-01T04:05:00.000+05:30", "ok", "");
    assert.equal(fxRunMissed(db, now), true, "yesterday's run, today's missed");
    execute(db, `INSERT INTO job_runs (job, started_at, finished_at, status, detail) VALUES (?,?,?,?,?)`,
      FX_JOB, "2026-12-02T04:01:00.000+05:30", "2026-12-02T04:01:00.000+05:30", "ok", "");
    assert.equal(fxRunMissed(db, now), false);
    void recordJobRun;
  });

  test("TD3 · a four o'clock run that failed is retried at start; only a successful one counts", () => {
    execute(db, `DELETE FROM job_runs WHERE job = ?`, FX_JOB);
    const now = new Date("2026-12-03T03:00:00Z"); // 08:30 IST
    execute(db, `INSERT INTO job_runs (job, started_at, finished_at, status, detail) VALUES (?,?,?,?,?)`,
      FX_JOB, "2026-12-02T04:01:00.000+05:30", "2026-12-02T04:01:00.000+05:30", "ok", "");
    execute(db, `INSERT INTO job_runs (job, started_at, finished_at, status, detail) VALUES (?,?,?,?,?)`,
      FX_JOB, "2026-12-03T04:01:00.000+05:30", "2026-12-03T04:01:00.000+05:30", "failed", "USD");
    assert.equal(fxRunMissed(db, now), true, "today's run failed, so it is caught up");
    execute(db, `INSERT INTO job_runs (job, started_at, finished_at, status, detail) VALUES (?,?,?,?,?)`,
      FX_JOB, "2026-12-03T05:00:00.000+05:30", "2026-12-03T05:00:00.000+05:30", "ok", "");
    assert.equal(fxRunMissed(db, now), false);
  });
});

describe("FX-daily · what it fetches", () => {
  test("nothing foreign: no request at all", async () => {
    const { impl, calls } = stub(() => ({ ok: true, body: rateBody(84) }));
    assert.equal(await dailyFxRefresh(db, on, { fetchImpl: impl }), null);
    assert.equal(calls.length, 0);
  });

  test("multi-currency off: still rates a foreign holding, and only that", async () => {
    createAssetAccount(db, actor, {
      name: "Fictional Singapore savings", subtype: "retirement", currency: "SGD",
      openingValue: 100_00, asOf: "2026-12-01",
    });
    execute(db, `UPDATE budgets SET currency = 'USD'`); // ignored with the module off
    const { impl, calls } = stub(() => ({ ok: true, body: rateBody(64.5) }));
    const out = await dailyFxRefresh(db, off, { fetchImpl: impl, sleep: noSleep });
    assert.deepEqual(out?.currencies, ["SGD"]);
    assert.equal(calls.length, 1);
    assert.match(calls[0]!, /SGD\/INR/);
    assert.deepEqual(rates(db), [{ base: "SGD", quote: "INR", rate: 64.5 }]);
  });

  test("multi-currency on: budgets and their accounts count too", async () => {
    execute(db, `INSERT INTO budgets (id, kind, member_id, name, created_at, currency)
                 VALUES ('b-ravi', 'personal', 'm-ravi', 'Ravi', '2026-12-01', 'USD')`);
    const { impl, calls } = stub(() => ({ ok: true, body: rateBody(84.12) }));
    const out = await dailyFxRefresh(db, on, { fetchImpl: impl, sleep: noSleep });
    assert.deepEqual(out?.currencies, ["USD"]);
    assert.equal(calls.length, 1);
  });

  test("a failure is retried with backoff, then given up and recorded", async () => {
    execute(db, `UPDATE budgets SET currency = 'EUR'`);
    const waits: number[] = [];
    const { impl, calls } = stub((_, n) => (n < 3 ? { ok: false } : { ok: true, body: rateBody(90) }));
    const out = await dailyFxRefresh(db, on, {
      fetchImpl: impl, attempts: 3, sleep: async (ms) => { waits.push(ms); },
    });
    assert.equal(calls.length, 3);
    assert.deepEqual(waits, [2_000, 4_000], "exponential backoff between tries");
    assert.deepEqual(out?.updated, ["EUR"]);

    const { impl: down } = stub(() => ({ ok: false }));
    const failed = await dailyFxRefresh(db, on, { fetchImpl: down, attempts: 2, sleep: noSleep });
    assert.equal(failed?.failed.length, 1);
    assert.equal(rates(db)[0]!.rate, 90, "the last good rate stays");
    const run = queryAll<{ status: string }>(db, `SELECT status FROM job_runs WHERE job = ? ORDER BY rowid DESC`, FX_JOB);
    assert.equal(run[0]!.status, "failed");
  });

  test("one run at a time: a second call joins the first", async () => {
    execute(db, `UPDATE budgets SET currency = 'GBP'`);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const calls: string[] = [];
    const impl = (async (input: string | URL | Request) => {
      calls.push(String(input));
      await gate;
      return { ok: true, status: 200, json: async () => rateBody(105) } as unknown as Response;
    }) as unknown as typeof fetch;
    const first = dailyFxRefresh(db, on, { fetchImpl: impl, sleep: noSleep });
    assert.equal(fxRunInFlight(), true);
    const second = dailyFxRefresh(db, on, { fetchImpl: impl, sleep: noSleep });
    assert.equal(first, second);
    release();
    await first;
    assert.equal(calls.length, 1);
    assert.equal(fxRunInFlight(), false);
  });

  test("a request that hangs is abandoned at the timeout", async () => {
    execute(db, `UPDATE budgets SET currency = 'CHF'`);
    const impl = ((_: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    })) as unknown as typeof fetch;
    const out = await dailyFxRefresh(db, on, { fetchImpl: impl, timeoutMs: 20, attempts: 1 });
    assert.equal(out?.failed.length, 1);
  });

  test("the demo makes one small request for every currency", async () => {
    execute(db, `UPDATE budgets SET currency = 'USD'`);
    createAssetAccount(db, actor, {
      name: "Fictional Singapore savings", subtype: "retirement", currency: "SGD",
      openingValue: 100_00, asOf: "2026-12-01",
    });
    const { impl, calls } = stub(() => ({
      ok: true, body: { date: "2026-12-01", base: "INR", rates: { SGD: 0.0155, USD: 0.0119 } },
    }));
    const out = await dailyFxRefresh(db, { ...on, demoMode: true }, { fetchImpl: impl });
    assert.equal(calls.length, 1);
    assert.match(calls[0]!, /base=INR&symbols=SGD,USD/);
    assert.deepEqual(out?.updated.sort(), ["SGD", "USD"]);
    const usd = rates(db).find((r) => r.base === "USD")!;
    assert.ok(Math.abs(usd.rate - 84.03361345) < 1e-6);
  });
});

describe("FX-PEG · currencies the ECB does not publish", () => {
  test("a pegged Gulf currency is priced through the dollar: AED at 3.6725 to the dollar", async () => {
    execute(db, `UPDATE budgets SET currency = 'AED'`);
    const { impl, calls } = stub((url) => ({ ok: true, body: url.includes("USD/INR") ? rateBody(88.14) : undefined }));
    const out = await dailyFxRefresh(db, on, { fetchImpl: impl, sleep: noSleep });
    assert.deepEqual(out?.updated, ["AED"]);
    assert.equal(calls.length, 1);
    assert.match(calls[0]!, /frankfurter\.dev\/v2\/rate\/USD\/INR/, "only the dollar is asked for");
    const [row] = queryAll<{ base: string; rate: number; source: string }>(db, `SELECT base, rate, source FROM fx_rates`);
    assert.equal(row!.base, "AED");
    assert.equal(row!.source, "peg");
    assert.equal(Number(row!.rate.toFixed(4)), Number((88.14 / 3.6725).toFixed(4)));
  });

  test("TD3-DOCS-1 · the Bulgarian lev, which the ECB stopped publishing when Bulgaria took the euro, is priced through the euro at 1.95583", async () => {
    execute(db, `UPDATE budgets SET currency = 'BGN'`);
    // Frankfurter answers 404 for BGN since 01-01-2026; only EUR/INR exists.
    const { impl, calls } = stub((url) => url.includes("EUR/INR")
      ? { ok: true, body: rateBody(100.4) }
      : { ok: false });
    const out = await dailyFxRefresh(db, on, { fetchImpl: impl, attempts: 1, sleep: noSleep });
    assert.deepEqual(out?.updated, ["BGN"]);
    assert.equal(calls.length, 1);
    assert.match(calls[0]!, /frankfurter\.dev\/v2\/rate\/EUR\/INR/, "only the euro is asked for");
    const [row] = queryAll<{ base: string; rate: number; source: string }>(db, `SELECT base, rate, source FROM fx_rates`);
    assert.equal(row!.base, "BGN");
    assert.equal(row!.source, "peg");
    assert.equal(Number(row!.rate.toFixed(4)), Number((100.4 / 1.95583).toFixed(4)));
  });

  test("the Kuwaiti dinar, pegged to a basket, comes from the community rates, with Cloudflare as the fallback", async () => {
    execute(db, `UPDATE budgets SET currency = 'KWD'`);
    const { impl, calls } = stub((url) => url.includes("jsdelivr")
      ? { ok: false }
      : { ok: true, body: { date: "2026-12-02", kwd: { inr: 298.07, usd: 3.205 } } });
    const out = await dailyFxRefresh(db, on, { fetchImpl: impl, attempts: 1, sleep: noSleep });
    assert.deepEqual(out?.updated, ["KWD"]);
    assert.match(calls[0]!, /cdn\.jsdelivr\.net\/npm\/@fawazahmed0\/currency-api@latest\/v1\/currencies\/kwd\.json/);
    assert.match(calls[1]!, /latest\.currency-api\.pages\.dev\/v1\/currencies\/kwd\.json/);
    assert.deepEqual(
      queryAll(db, `SELECT base, quote, rate, as_of, source FROM fx_rates`).map((r) => ({ ...r })),
      [{ base: "KWD", quote: "INR", rate: 298.07, as_of: "2026-12-02", source: "currency-api" }],
    );
  });
});
