/**
 * UI-2 (td 03-12) · Portfolio's "Other assets" named a deposit by its stored
 * slug: "HDFC FD fixed-deposit", "PPF asset", on the live demo.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "../domain/accounts.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { startTestApp } from "./harness.test-data.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };

test("UI-2 · other assets on Portfolio carry a label a person reads, not the stored subtype", async () => {
  const db = freshHousehold();
  createAccount(db, ravi, {
    name: "Fictional Bank FD", kind: "tracking", subtype: "fixed-deposit",
    openingDate: "2025-01-01", openingBalance: rupees(1_00_000),
  });
  createAccount(db, ravi, {
    name: "Fictional PPF", kind: "tracking", subtype: "asset",
    openingDate: "2025-01-01", openingBalance: rupees(50_000),
  });
  const app = await startTestApp(db, { memberId: RAVI });
  try {
    const page = await (await app.get("/portfolio")).text();
    assert.match(page, /Fictional Bank FD/);
    assert.match(page, /class="chip">Fixed deposit</);
    assert.match(page, /class="chip">Other asset</);
    assert.doesNotMatch(page, /class="chip">(fixed-deposit|asset)</);
  } finally {
    await app.close();
  }
});
