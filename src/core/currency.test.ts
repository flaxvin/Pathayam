/**
 * FX · Minor units, the one half-even conversion, and the round trip.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  convertMinor, divideHalfEven, exponentOf, formatForeign, impliedRate, parseMajor, parseRate,
  rateFraction,
} from "./currency.ts";

test("each currency has its own minor unit", () => {
  assert.equal(exponentOf("INR"), 2);
  assert.equal(exponentOf("USD"), 2);
  assert.equal(exponentOf("JPY"), 0);
  assert.equal(exponentOf("KWD"), 3);
});

test("a rate is read from its decimal form, not the binary double", () => {
  assert.deepEqual(rateFraction(84.12), { num: 8412n, scale: 2 });
  assert.deepEqual(rateFraction(0.0119), { num: 119n, scale: 4 });
  assert.deepEqual(rateFraction(1e-7), { num: 1n, scale: 7 });
  assert.deepEqual(rateFraction(1e21), { num: 1000000000000000000000n, scale: 0 });
});

test("half to even, at exactly half, and either sign", () => {
  assert.equal(divideHalfEven(5n, 10n), 0n);
  assert.equal(divideHalfEven(15n, 10n), 2n);
  assert.equal(divideHalfEven(25n, 10n), 2n);
  assert.equal(divideHalfEven(26n, 10n), 3n);
  assert.equal(divideHalfEven(-25n, 10n), -2n);
  assert.equal(divideHalfEven(-35n, 10n), -4n);
});

test("USD to INR at a two-decimal rate is exact", () => {
  // $12.34 at 84.12 = ₹1,038.0408 → 103804 paise.
  assert.equal(convertMinor(1234, "USD", "INR", 84.12), 103804);
  // $0.50 at 84.11 = ₹42.055 → half, rounds to even 4206? 42.055 → 4205.5 paise → 4206 (5 is odd).
  assert.equal(convertMinor(50, "USD", "INR", 84.11), 4206);
  // 4204.5 → 4204 (even).
  assert.equal(convertMinor(50, "USD", "INR", 84.09), 4204);
  assert.equal(convertMinor(-1234, "USD", "INR", 84.12), -103804);
});

test("currencies with different minor units convert at the right scale", () => {
  // ¥1,500 at 0.5612 INR per yen = ₹841.80.
  assert.equal(convertMinor(1500, "JPY", "INR", 0.5612), 84180);
  // ₹841.80 at 1.782 yen per rupee = ¥1500.0876 → ¥1,500.
  assert.equal(convertMinor(84180, "INR", "JPY", 1.782), 1500);
  // KWD 1.250 (1250 fils) at 272.5 = ₹340.625 → 34062.5 paise → 34062.
  assert.equal(convertMinor(1250, "KWD", "INR", 272.5), 34062);
});

test("the round trip: entered once, stored, and back within one unit", () => {
  // Deterministic pseudo-random amounts and rates.
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  for (let i = 0; i < 2000; i++) {
    const native = Math.round((next() - 0.5) * 20_000_000);
    if (native === 0) continue;
    const rate = Number((50 + next() * 50).toFixed(4));
    const ledger = convertMinor(native, "USD", "INR", rate);
    // Stored figures never change on a second read: the conversion is pure.
    assert.equal(convertMinor(native, "USD", "INR", rate), ledger);
    // Converting back at the inverse rate lands on the native figure to the cent.
    const back = convertMinor(ledger, "INR", "USD", 1 / rate);
    assert.ok(Math.abs(back - native) <= 1, `${native} → ${ledger} → ${back} at ${rate}`);
  }
  // Same currency at 1 is the identity, to the paisa.
  for (const amount of [1, -1, 12345, 9_007_199_254_740]) {
    assert.equal(convertMinor(amount, "INR", "INR", 1), amount);
  }
});

test("typed amounts: no more decimals than the currency has", () => {
  assert.equal(parseMajor("1,234.5", "USD"), 123450);
  assert.equal(parseMajor("$12", "USD"), 1200);
  assert.equal(parseMajor("1500", "JPY"), 1500);
  assert.equal(parseMajor("12.5", "JPY"), null);
  assert.equal(parseMajor("1.250", "KWD"), 1250);
  assert.equal(parseMajor("-3.10", "EUR"), -310);
  assert.equal(parseMajor("abc", "USD"), null);
  assert.equal(parseRate("84.12"), 84.12);
  assert.equal(parseRate("0"), null);
  assert.equal(parseRate("-2"), null);
});

test("an implied rate is the two amounts' ratio", () => {
  assert.equal(impliedRate(-10000, "USD", 841200, "INR"), 84.12);
  assert.equal(impliedRate(1500, "JPY", 84180, "INR"), 0.5612);
});

test("foreign amounts format in their own unit", () => {
  assert.equal(formatForeign(123450, "USD"), "$1,234.50");
  assert.equal(formatForeign(120000, "USD"), "$1,200");
  assert.equal(formatForeign(-1500, "JPY"), "-¥1,500");
  assert.equal(formatForeign(4112000, "SGD"), "SGD 41,120");
  assert.equal(formatForeign(1250, "KWD"), "KWD 1.250");
});
