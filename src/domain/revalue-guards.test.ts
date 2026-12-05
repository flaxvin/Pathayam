/**
 * td 03-12 · Engine nits on Revalue.
 *
 * - A Revalue row (no bank amount, and on some a rate of 0) edited with a bank
 *   amount was converted at a rate of 0: a server error. It is refused with a
 *   sentence, and a row with a rate is not silently re-priced into a spend.
 * - A typed revalue rate far past any real one made the balance too large to
 *   hold: a server error. It is refused, and parseRate caps typed rates.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { createAccount } from "./accounts.ts";
import { updateTransaction, getTransaction } from "./transactions.ts";
import { recordFxRate } from "./assets.ts";
import { revalueAccount } from "./revalue.ts";
import { execute } from "../db/db.ts";
import { Refusal } from "../core/refusal.ts";
import { parseRate, MAX_TYPED_RATE } from "../core/currency.ts";

const actor = { memberId: RAVI, source: "ui" as const };

function household() {
  const db = freshHousehold();
  recordFxRate(db, { base: "USD", quote: "INR", rate: 84.12, asOf: "2026-11-01", source: "t" });
  recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2026-12-01", source: "t" });
  const usd = createAccount(db, actor, {
    name: "Fictional US checking", kind: "budget", subtype: "savings", currency: "USD",
    openingBalance: 1_000_00, openingDate: "2026-11-01",
  });
  return { db, usd };
}

describe("td 03-12 · Revalue rows and rates", () => {
  test("a Revalue row given a bank amount is refused with a sentence, rate or none", () => {
    const { db, usd } = household();
    const t = revalueAccount(db, actor, usd.id, { date: "2026-12-02" });
    assert.throws(() => updateTransaction(db, actor, t.id, { amount: 5_00 }), (e: unknown) =>
      e instanceof Refusal && /exchange-rate gain or loss from Revalue/.test(e.message));
    execute(db, `UPDATE transactions SET fx_rate = 0 WHERE id = ?`, t.id);
    assert.throws(() => updateTransaction(db, actor, t.id, { amount: 5_00 }), (e: unknown) =>
      e instanceof Refusal && /delete it and revalue/.test(e.message));
    assert.equal(getTransaction(db, t.id)!.amount, 880_00, "unchanged");
    // Its memo can still be edited.
    updateTransaction(db, actor, t.id, { memo: "December" });
    assert.equal(getTransaction(db, t.id)!.memo, "December");
  });

  test("a revalue rate that makes the balance too large is refused, not a server error", () => {
    const { db, usd } = household();
    assert.throws(() => revalueAccount(db, actor, usd.id, { date: "2026-12-02", rate: 1e20 }), (e: unknown) =>
      e instanceof Refusal && /too large to hold/.test(e.message));
  });

  test("a typed rate above the cap is not a rate", () => {
    assert.equal(parseRate("100000000000000000000"), null);
    assert.equal(parseRate(String(MAX_TYPED_RATE + 1)), null);
    assert.equal(parseRate("52,000.5"), 52000.5);
  });
});
