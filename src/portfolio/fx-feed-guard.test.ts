/**
 * SEC (td 03-12) · A rate feed is a stranger's answer, and is checked before
 * it is stored.
 *
 * The community feed's answer was already held to "a number above zero"; the
 * Frankfurter answer only to "a number", and neither answer's date to being a
 * date. A rate of 0 (or −84) stored for USD→INR valued every dollar at nothing
 * on Net worth and, on the next Revalue, booked the whole balance as an
 * exchange-rate loss; a date like "latest" or "2026-13-45" was stored as the
 * row's as_of. Each case is refused here and the last good rate is kept.
 * No network: every fetch is a stub.
 */

import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { DB } from "../db/db.ts";
import { execute, queryAll } from "../db/db.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import { dailyFxRefresh } from "./fx-daily.ts";
import { fetchFxRate, fetchCommunityFxRate } from "./providers.ts";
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

const stored = () => queryAll<{ base: string; rate: number; as_of: string }>(
  db, `SELECT base, rate, as_of FROM fx_rates`,
).map((r) => ({ ...r }));

describe("SEC · a hostile or broken rate feed is not stored", () => {
  for (const [what, body] of [
    ["a rate of zero", { date: "2026-12-01", rate: 0 }],
    ["a negative rate", { date: "2026-12-01", rate: -84.12 }],
    ["a date that is not a date", { date: "latest", rate: 84.12 }],
    ["a date that does not exist", { date: "2026-13-45", rate: 84.12 }],
  ] as const) {
    test(`Frankfurter: ${what}`, async () => {
      const outcome = await fetchFxRate("USD", "INR", { fetchImpl: answering(body) });
      assert.equal(outcome.ok, false);
      const run = await dailyFxRefresh(db, on, { fetchImpl: answering(body), attempts: 1, sleep: noSleep });
      assert.deepEqual(run?.updated, []);
      assert.deepEqual(stored(), []);
    });
  }

  test("the demo's one request: a date that is not a date", async () => {
    const run = await dailyFxRefresh(db, demo, {
      fetchImpl: answering({ date: "soon", rates: { USD: 0.0119 } }), sleep: noSleep,
    });
    assert.deepEqual(run?.updated, []);
    assert.deepEqual(stored(), []);
  });

  test("the community feed (KWD): a date that is not a date", async () => {
    const outcome = await fetchCommunityFxRate("KWD", "INR", {
      fetchImpl: answering({ date: "<b>", kwd: { inr: 275.4 } }),
    });
    assert.equal(outcome.ok, false);
  });

  test("a sound answer is still taken", async () => {
    const run = await dailyFxRefresh(db, on, {
      fetchImpl: answering({ date: "2026-12-01", rate: 84.12 }), attempts: 1, sleep: noSleep,
    });
    assert.deepEqual(run?.updated, ["USD"]);
    assert.deepEqual(stored(), [{ base: "USD", rate: 84.12, as_of: "2026-12-01" }]);
  });
});
