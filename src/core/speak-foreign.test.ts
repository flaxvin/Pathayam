/** UI-14 · Amounts in other currencies, as a screen reader says them. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { speakForeign } from "./currency.ts";

test("grouped, plural, and the figure as written", () => {
  assert.equal(speakForeign(2000_00, "USD"), "2,000 US dollars");
  assert.equal(speakForeign(1_00, "USD"), "1 US dollar");
  assert.equal(speakForeign(12_50, "USD"), "12.50 US dollars");
  assert.equal(speakForeign(500_250, "KWD"), "500.250 Kuwaiti dinars");
  assert.equal(speakForeign(-1200, "JPY"), "minus 1,200 Japanese yen");
  assert.equal(speakForeign(3_00, "GBP"), "3 pounds sterling");
});
