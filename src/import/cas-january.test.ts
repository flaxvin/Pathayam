/**
 * CASJAN · What the January statement needs, built before it arrives: folios
 * with nothing left folded away, deposits linked rather than duplicated, NPS
 * schemes under PFRDA's new names, and solution-oriented schemes merged
 * without a sale. Every name and figure here is invented.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { createAssetAccount } from "../domain/assets.ts";
import { parseCasText } from "./cas.ts";
import { planCasImport } from "./cas-plan.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };

function household() {
  const db = freshHousehold();
  const funds = createAssetAccount(db, ravi, { name: "Mutual funds", subtype: "investment", openingDate: "2026-01-01" }).id;
  return { db, funds };
}

describe("CASJAN-4 · folios with no units left", () => {
  const FOLIOS = `
Folio No: 1111
Sold Out Fund - Direct Plan - Growth
ISIN: INF000A01ZZ9
Closing Unit Balance: 0.000
Folio No: 2222
Still Held Fund - Direct Plan - Growth
ISIN: INF000A01YY8
05/12/2026  Purchase  5,000.00  100.000  50.0000  100.000
Closing Unit Balance: 100.000
Folio No: 3333
Emptied This Month Fund - Direct Plan - Growth
ISIN: INF000A01XX7
05/12/2026  Purchase  5,000.00  100.000  50.0000  100.000
20/12/2026  Redemption  5,100.00  100.000  51.0000  0.000
Closing Unit Balance: 0.000
`;

  test("a folio at nil with nothing new is marked; one emptied by this statement is not", () => {
    const { db, funds } = household();
    const plan = planCasImport(db, parseCasText(FOLIOS), funds, RAVI);
    assert.deepEqual(plan.schemes.map((s) => [s.scheme.folio, s.zeroBalance]), [
      ["1111", true], ["2222", false], ["3333", false],
    ]);
  });
});
