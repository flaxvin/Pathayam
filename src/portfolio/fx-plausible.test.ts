/**
 * SEC (td 03-12) · A fetched rate more than a fifth away from the last one
 * stored for its pair is not stored. A feed answering a positive but wrong
 * rate (100x, a pair swapped round) re-valued every dollar on Net worth, and
 * the next Revalue booked the difference. The old rate is kept and the job
 * says why. The first rate for a pair is always taken, and once the last one
 * is stale a genuine move is taken as the new start. No network.
 */

import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { DB } from "../db/db.ts";
import { execute, queryAll } from "../db/db.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import { recordFxRate, implausibleFxRate } from "../domain/assets.ts";
import { lastJobRun } from "../ops/backup.ts";
import { dailyFxRefresh, FX_JOB } from "./fx-daily.ts";
import { PLAN_PRESETS } from "../features.ts";

const on = { features: { ...PLAN_PRESETS.selfhost.features, multiCurrency: true }, demoMode: false };
const demo = { ...on, demoMode: true };
const noSleep = async () => {};

function answering(body: unknown): typeof fetch {
  return (async () => ({ ok: true, status: 200, json: async () => body })) as unknown as typeof fetch;
}

let db: DB;
beforeEach(() => {
  db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  execute(db, `UPDATE budgets SET currency = 'USD'`);
});

const stored = () => queryAll<{ rate: number; as_of: string }>(
  db, `SELECT rate, as_of FROM fx_rates WHERE base = 'USD' ORDER BY as_of`,
).map((r) => [r.as_of, r.rate]);

describe("SEC · a fetched rate far from the last is refused", () => {
  test("100x the last rate is not stored; the old one is kept and the job says why", async () => {
    recordFxRate(db, { base: "USD", quote: "INR", rate: 84.12, asOf: "2026-11-30", source: "frankfurter" });
    const run = await dailyFxRefresh(db, on, {
      fetchImpl: answering({ date: "2026-12-01", rate: 8412 }), attempts: 3, sleep: noSleep,
    });
    assert.deepEqual(run?.updated, []);
    assert.equal(run?.requests, 1, "a refused rate is not asked for again");
    assert.match(run!.failed[0]!.message, /not stored and 84\.12 is kept/);
    assert.deepEqual(stored(), [["2026-11-30", 84.12]]);
    const job = lastJobRun(db, FX_JOB);
    assert.equal(job.status, "failed");
    assert.match(job.detail ?? "", /USD→INR 8412/);
  });

  test("the demo's one request is checked too", async () => {
    recordFxRate(db, { base: "USD", quote: "INR", rate: 84.12, asOf: "2026-11-30", source: "frankfurter" });
    const run = await dailyFxRefresh(db, demo, {
      fetchImpl: answering({ date: "2026-12-01", rates: { USD: 1 / 0.8412 } }), sleep: noSleep,
    });
    assert.deepEqual(run?.updated, []);
    assert.deepEqual(stored(), [["2026-11-30", 84.12]]);
  });

  test("a move inside the band is taken", async () => {
    recordFxRate(db, { base: "USD", quote: "INR", rate: 84.12, asOf: "2026-11-30", source: "frankfurter" });
    const run = await dailyFxRefresh(db, on, {
      fetchImpl: answering({ date: "2026-12-01", rate: 90.5 }), attempts: 1, sleep: noSleep,
    });
    assert.deepEqual(run?.updated, ["USD"]);
    assert.deepEqual(stored(), [["2026-11-30", 84.12], ["2026-12-01", 90.5]]);
  });

  test("the first rate for a pair is taken, whatever it is", async () => {
    const run = await dailyFxRefresh(db, on, {
      fetchImpl: answering({ date: "2026-12-01", rate: 8412 }), attempts: 1, sleep: noSleep,
    });
    assert.deepEqual(run?.updated, ["USD"]);
  });

  test("against a stale rate a large move is the new start", () => {
    recordFxRate(db, { base: "USD", quote: "INR", rate: 84.12, asOf: "2026-11-01", source: "frankfurter" });
    assert.equal(implausibleFxRate(db, { base: "USD", quote: "INR", rate: 120, asOf: "2026-11-03" }) !== null, true);
    assert.equal(implausibleFxRate(db, { base: "USD", quote: "INR", rate: 120, asOf: "2026-11-20" }), null);
  });
});
