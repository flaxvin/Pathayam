/**
 * CAS-NPS · NPS in the FIRE projection, under PFRDA's exit rules of December
 * 2025 (src/domain/nps.ts): Tier II is available now, only Tier I's lump-sum
 * share counts at sixty, and the share that buys a pension is not a corpus.
 * Every figure is invented.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { createAssetAccount } from "./assets.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { createTransaction } from "./transactions.ts";
import { fireProjection } from "./fire.ts";
import { npsExitSplit, setNpsAccount, recordNpsSnapshot, type NpsSchemeBalance } from "./nps.ts";
import { renderFire } from "../web/pages/fire.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };
const ASOF = "2026-11-30";

describe("CAS-NPS · the exit split", () => {
  test("non-government: 80% lump sum, 20% annuity, above ₹12 lakh", () => {
    assert.deepEqual(
      [npsExitSplit(rupees(50_00_000)).lumpSum, npsExitSplit(rupees(50_00_000)).annuity],
      [rupees(40_00_000), rupees(10_00_000)],
    );
  });

  test("government: still 60/40", () => {
    const g = npsExitSplit(rupees(50_00_000), "government");
    assert.deepEqual([g.lumpSum, g.annuity], [rupees(30_00_000), rupees(20_00_000)]);
  });

  test("up to ₹8 lakh, all of it, in either sector", () => {
    for (const sector of ["non-government", "government"] as const) {
      assert.equal(npsExitSplit(rupees(8_00_000), sector).annuity, 0);
    }
    assert.ok(npsExitSplit(rupees(8_00_001), "non-government").annuity > 0);
  });

  test("₹8 to ₹12 lakh: the larger of ₹6 lakh and the ordinary share", () => {
    assert.equal(npsExitSplit(rupees(10_00_000), "non-government").lumpSum, rupees(8_00_000));
    assert.equal(npsExitSplit(rupees(9_00_000), "government").lumpSum, rupees(6_00_000));
    assert.equal(npsExitSplit(rupees(12_00_000), "government").lumpSum, rupees(7_20_000));
  });
});

const scheme = (tier: "I" | "II", value: number): NpsSchemeBalance => ({
  tier, scheme: `ALPHA PENSION FUND SCHEME E - TIER ${tier}`, pfm: null, schemeClass: "E",
  units: 10_000 * 10_000, nav: 0, value: rupees(value) as Paise,
});

describe("CAS-NPS · FIRE no longer counts NPS whole", () => {
  test("an NPS from a CAS: Tier II now, Tier I's 80% at sixty, 20% not counted", () => {
    const db = freshHousehold();
    const id = createAssetAccount(db, ravi, { name: "NPS", subtype: "retirement" }).id;
    setNpsAccount(db, ravi, id, { pranLast4: "7766" });
    recordNpsSnapshot(db, ravi, id, "2026-10-31", [scheme("I", 20_00_000), scheme("II", 1_00_000)]);

    const p = fireProjection(db, { asOf: ASOF });
    const of = (lines: { accountId: string; value: number }[]) =>
      lines.filter((l) => l.accountId === id).reduce((t, l) => t + l.value, 0);
    assert.equal(of(p.drawableLines), rupees(1_00_000));
    assert.equal(of(p.lockedLines), rupees(16_00_000));
    assert.equal(of(p.excludedLines), rupees(4_00_000));
    assert.equal(p.nps[0]!.sectorAssumed, false);

    setNpsAccount(db, ravi, id, { sector: "government" });
    const g = fireProjection(db, { asOf: ASOF });
    assert.equal(of(g.lockedLines), rupees(12_00_000));
  });

  test("an NPS typed in by hand, known only by its name, gets the same rule", () => {
    const db = freshHousehold();
    const id = createAssetAccount(db, ravi, {
      name: "National Pension System", subtype: "retirement", openingValue: rupees(30_00_000), asOf: "2026-10-01",
    }).id;
    const epf = createAssetAccount(db, ravi, {
      name: "EPF", subtype: "retirement", openingValue: rupees(10_00_000), asOf: "2026-10-01",
    }).id;
    const p = fireProjection(db, { asOf: ASOF });
    assert.equal(p.lockedLines.find((l) => l.accountId === id)?.value, rupees(24_00_000));
    assert.equal(p.lockedLines.find((l) => l.accountId === epf)?.value, rupees(10_00_000), "EPF is untouched");
    assert.equal(p.lockedUntilRetirement, rupees(34_00_000));
    assert.equal(p.nps[0]!.sectorAssumed, true);
  });

  test("the page says what was done, and why", () => {
    const db = freshHousehold();
    // A year of spending, so the page shows its figures at all.
    const bank = createAccount(db, ravi, {
      name: "Bank", kind: "budget", subtype: "savings", openingDate: "2025-09-01", openingBalance: rupees(5_00_000),
    }).id;
    const food = createCategory(db, ravi, { groupId: createGroup(db, ravi, "Living").id, name: "Food" }).id;
    createTransaction(db, ravi, { accountId: bank, amount: -rupees(30_000), date: "2026-06-05", categoryId: food });
    createAssetAccount(db, ravi, {
      name: "My NPS", subtype: "retirement", openingValue: rupees(30_00_000), asOf: "2026-10-01",
    });
    const out = String(renderFire({ projection: fireProjection(db, { asOf: ASOF }) }));
    assert.match(out, /it becomes a pension, not money you can draw on/);
    assert.match(out, /assumes a non-government NPS/);
    assert.match(out, /counted the whole NPS/);
  });
});

describe("ENGINE-P2 · the exit rule meets the balance at sixty, not today's", () => {
  test("₹5 lakh today at 35: past ₹12 lakh by sixty, so 80% counts, not all of it", () => {
    const db = freshHousehold();
    const id = createAssetAccount(db, ravi, {
      name: "NPS Tier I", subtype: "retirement", openingValue: rupees(5_00_000), asOf: "2026-10-01",
    }).id;
    // 5% real for 25 years: about ₹16.9 lakh, past the ₹12 lakh line.
    const p = fireProjection(db, { asOf: ASOF, assumptions: { currentAge: 35, unlockAge: 60, realReturnBp: 500 } });
    const n = p.nps[0]!;
    assert.equal(n.projectedYears, 25);
    assert.ok(n.projectedTierI! > rupees(12_00_000));
    assert.equal(p.lockedLines.find((l) => l.accountId === id)?.value, rupees(4_00_000));
    assert.equal(p.excludedLines.find((l) => l.accountId === id)?.value, rupees(1_00_000));
    // The label said Tier I twice.
    assert.equal(p.lockedLines.find((l) => l.accountId === id)?.label, "NPS · Tier I lump sum");
  });

  test("with no age, today's Tier I is what the rule sees, and the page says so", () => {
    const db = freshHousehold();
    const id = createAssetAccount(db, ravi, {
      name: "NPS Tier I", subtype: "retirement", openingValue: rupees(5_00_000), asOf: "2026-10-01",
    }).id;
    const p = fireProjection(db, { asOf: ASOF });
    assert.equal(p.nps[0]!.projectedTierI, null);
    assert.equal(p.lockedLines.find((l) => l.accountId === id)?.value, rupees(5_00_000));
  });

  test("the sentence reads as sentences", () => {
    const db = freshHousehold();
    const bank = createAccount(db, ravi, {
      name: "Bank", kind: "budget", subtype: "savings", openingDate: "2025-09-01", openingBalance: rupees(5_00_000),
    }).id;
    const food = createCategory(db, ravi, { groupId: createGroup(db, ravi, "Living").id, name: "Food" }).id;
    createTransaction(db, ravi, { accountId: bank, amount: -rupees(30_000), date: "2026-06-05", categoryId: food });
    createAssetAccount(db, ravi, {
      name: "NPS Tier I", subtype: "retirement", openingValue: rupees(3_17_198), asOf: "2026-10-01",
    });
    const out = String(renderFire({
      projection: fireProjection(db, { asOf: ASOF, assumptions: { currentAge: 35 } }),
    })).replace(/\s+/g, " ");
    assert.doesNotMatch(out, /Of Tier I, ₹3,17,198, Up to/);
    assert.match(out, /Tier I is ₹3,17,198 today; grown at 5\.0% a year after inflation, it would be about ₹[\d,.]+ at 60 \(projected, in today's rupees\), about ₹[\d,.]+ in the rupees of that year at 6% inflation\. The exit rule's ₹8 lakh and ₹12 lakh are fixed sums, so they are measured against that second figure\. At that size: [A-Z]/);
    assert.match(out, /of today's Tier I is counted at 60/);
  });
});

describe("ENGINE-P1 (td 06-12) · the ₹8L/₹12L lines are nominal, so the rule sees a nominal balance", () => {
  // ₹3 lakh at 50: 5% real for ten years is about ₹4.9 lakh in today's rupees,
  // under ₹8 lakh. With 6% inflation it is about ₹8.75 lakh in the rupees of
  // that year, which is what PFRDA's fixed sums are measured against.
  const setUp = () => {
    const db = freshHousehold();
    const id = createAssetAccount(db, ravi, {
      name: "NPS", subtype: "retirement", openingValue: rupees(3_00_000), asOf: "2026-10-01",
    }).id;
    return { db, id };
  };

  test("at 6% inflation (the default) the ₹8-12 lakh rule applies, not all of it", () => {
    const { db, id } = setUp();
    const p = fireProjection(db, { asOf: ASOF, assumptions: { currentAge: 50, unlockAge: 60, realReturnBp: 500 } });
    assert.equal(p.assumptions.inflationBp, 600);
    const n = p.nps[0]!;
    assert.ok(n.projectedTierI! < rupees(8_00_000), "today's rupees, as before");
    assert.ok(n.projectedTierINominal! > rupees(8_00_000) && n.projectedTierINominal! < rupees(12_00_000));
    assert.equal(p.lockedLines.find((l) => l.accountId === id)?.value, rupees(2_40_000));
    assert.equal(p.excludedLines.find((l) => l.accountId === id)?.value, rupees(60_000));
  });

  test("at 0% inflation the rule sees today's rupees, as it used to", () => {
    const { db, id } = setUp();
    const p = fireProjection(db, {
      asOf: ASOF, assumptions: { currentAge: 50, unlockAge: 60, realReturnBp: 500, inflationBp: 0 },
    });
    assert.equal(p.lockedLines.find((l) => l.accountId === id)?.value, rupees(3_00_000));
  });

  test("the page names the inflation used and offers it as an assumption", () => {
    const db = freshHousehold();
    const bank = createAccount(db, ravi, {
      name: "Bank", kind: "budget", subtype: "savings", openingDate: "2025-09-01", openingBalance: rupees(5_00_000),
    }).id;
    const food = createCategory(db, ravi, { groupId: createGroup(db, ravi, "Living").id, name: "Food" }).id;
    createTransaction(db, ravi, { accountId: bank, amount: -rupees(30_000), date: "2026-06-05", categoryId: food });
    createAssetAccount(db, ravi, {
      name: "NPS", subtype: "retirement", openingValue: rupees(3_00_000), asOf: "2026-10-01",
    });
    const out = String(renderFire({
      projection: fireProjection(db, { asOf: ASOF, assumptions: { currentAge: 50 } }),
    })).replace(/\s+/g, " ");
    assert.match(out, /about ₹[\d,.]+ in the rupees of that year at 6% inflation/);
    assert.match(out, /name="infl"[^>]*value="6"/);
  });
});
