/**
 * ISS-05 · The Activity line for a CAS import gave the whole statement's
 * invested total, even when only some of its schemes were ticked. It now
 * gives what was invested in the schemes actually applied.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryOne } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { createAssetAccount } from "../domain/assets.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { parseCasText } from "./cas.ts";
import { planCasImport, applyCasPlan } from "./cas-plan.ts";

const RAVI = "m-ravi";
const actor: Actor = { memberId: RAVI, source: "ui" };

test("ISS-05 · a partial CAS import logs only the ticked schemes' investment", () => {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    RAVI, "ravi@example.com", "Ravi", nowIST());
  const account = createAssetAccount(db, actor, {
    name: "Mutual funds", subtype: "investment", openingDate: "2026-01-01",
  });

  const plan = planCasImport(db, parseCasText([
    "Fictional AMC Limited",
    "Folio No: 4242",
    "Fictional Flexi Cap Fund - Direct - Growth",
    "ISIN: INF000Z01AB1    Registrar : CAMS",
    "07-Apr-2026  SIP Purchase Instalment 3  1,000.00  10.000  100.0000  10.000",
    "Folio No: 4343",
    "Fictional Liquid Fund - Direct - Growth",
    "ISIN: INF000Z01CD2    Registrar : CAMS",
    "08-Apr-2026  Purchase  5,000.00  50.000  100.0000  50.000",
  ].join("\n")), account.id);

  assert.equal(plan.schemes.length, 2);
  const first = plan.schemes[0]!.invested;
  assert.ok(first > 0 && first < plan.totals.invested, "the statement holds more than the first scheme");

  applyCasPlan(db, actor, plan, [0]);
  const event = queryOne<{ summary: string }>(
    db, `SELECT summary FROM events WHERE entity = 'cas-import' ORDER BY rowid DESC LIMIT 1`,
  )!;
  assert.match(event.summary, new RegExp(`${formatPaise(first as Paise).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} invested`));
  assert.doesNotMatch(event.summary, new RegExp(formatPaise(plan.totals.invested).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});
