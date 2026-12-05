/**
 * CASJAN-6 · SEBI's scheme groups after the circular of 26-02-2026: Life
 * Cycle Funds added, Solution Oriented discontinued. Names are invented.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { assetClassFromSchemeCategory, lifeCycleMaturityYear, schemeCategoryGroup } from "./providers.ts";

describe("CASJAN-6 · scheme groups", () => {
  test("each group from AMFI's category", () => {
    assert.equal(schemeCategoryGroup("Equity Scheme - Flexi Cap Fund"), "equity");
    assert.equal(schemeCategoryGroup("Debt Scheme - Liquid Fund"), "debt");
    assert.equal(schemeCategoryGroup("Hybrid Scheme - Balanced Advantage"), "hybrid");
    assert.equal(schemeCategoryGroup("Solution Oriented Scheme - Retirement Fund"), "solution-oriented");
    assert.equal(schemeCategoryGroup("Other Scheme - Index Funds"), "other");
    assert.equal(schemeCategoryGroup("Life Cycle Fund"), "life-cycle");
    assert.equal(schemeCategoryGroup(null, "Alpha Life Cycle Fund 2045 - Direct Plan - Growth"), "life-cycle");
    assert.equal(schemeCategoryGroup(null), null);
  });

  test("a Life Cycle Fund settles no tax class: its equity share moves with the glide path", () => {
    assert.equal(assetClassFromSchemeCategory("Life Cycle Fund"), null);
    assert.equal(assetClassFromSchemeCategory("Equity Scheme - Large Cap Fund"), "equity");
  });

  test("the maturity year from the name", () => {
    assert.equal(lifeCycleMaturityYear("Alpha Life Cycle Fund 2045 - Direct Plan - Growth"), 2045);
    assert.equal(lifeCycleMaturityYear("Alpha Life Cycle Fund - 2055"), 2055);
    assert.equal(lifeCycleMaturityYear("Alpha Flexi Cap Fund"), null);
  });
});
