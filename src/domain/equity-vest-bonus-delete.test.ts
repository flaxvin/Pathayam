/**
 * WEALTH-91 · Deleting a vest that a later bonus issue was sized from.
 *
 * A bonus adds a lot of its own and leaves the lots it was sized from as they
 * were, so deleteVest's "sold, split or merged since" check passed and the
 * bonus units stayed for shares that never vested.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { Refusal } from "../core/refusal.ts";
import { createAssetAccount, findOrCreateInstrument, recordSplit, listHoldings, holdingOf } from "./assets.ts";
import { units, price } from "../portfolio/holdings.ts";
import { createGrant, recordVest, deleteVest } from "./equity-comp.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";

const ravi: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const broker = createAssetAccount(db, ravi, { name: "US broker", subtype: "investment" }).id;
  const stock = findOrCreateInstrument(db, ravi, {
    name: "Fictional US Corp", kind: "equity", symbol: "FUSC", currency: "USD", provider: "manual",
  }).id;
  const grant = createGrant(db, ravi, {
    accountId: broker, instrumentId: stock, kind: "rsu", employer: "Fictional US Corp",
    grantDate: "2024-01-15", units: units(400), cliffMonths: 12, everyMonths: 3, totalMonths: 48,
  });
  const first = recordVest(db, ravi, { grantId: grant.id, date: "2025-01-15", units: units(100), fmv: price(200), rate: 85 });
  const second = recordVest(db, ravi, { grantId: grant.id, date: "2025-04-15", units: units(100), fmv: price(200), rate: 85 });
  const holdingId = listHoldings(db, broker)[0]!.id;
  return { db, grant, first, second, holdingId };
}

const held = (db: ReturnType<typeof setup>["db"], holdingId: string) =>
  holdingOf(db, holdingId).lots.reduce((n, l) => n + l.units, 0);

describe("WEALTH-91 · deleting a vest behind a bonus issue", () => {
  test("a vest a 1:1 bonus was sized from is not deleted, and the bonus is named", () => {
    const { db, first, holdingId } = setup();
    recordSplit(db, ravi, { holdingId, date: "2025-06-01", ratio: 2, kind: "bonus" });
    assert.equal(held(db, holdingId), units(400));
    assert.throws(
      () => deleteVest(db, ravi, first.id),
      (e: unknown) => e instanceof Refusal && /A bonus issue on 01-06-2025 was sized from the units held then/.test(e.message),
    );
    assert.equal(held(db, holdingId), units(400), "200 vested and 200 bonus units, not 300");
  });

  test("a vest after the bonus, and one with no bonus at all, are deleted as before", () => {
    const { db, grant, first, holdingId } = setup();
    deleteVest(db, ravi, first.id);
    assert.equal(held(db, holdingId), units(100));
    recordSplit(db, ravi, { holdingId, date: "2025-06-01", ratio: 2, kind: "bonus" });
    const later = recordVest(db, ravi, { grantId: grant.id, date: "2025-07-15", units: units(50), fmv: price(100), rate: 85 });
    assert.equal(held(db, holdingId), units(250));
    deleteVest(db, ravi, later.id);
    assert.equal(held(db, holdingId), units(200));
  });
});
