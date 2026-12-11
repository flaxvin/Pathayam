/**
 * DEMO-40 · The demo's database has a ceiling, and reaching it is "the demo is
 * full", not a server error.
 *
 * Every demo visitor is signed in and an ordinary form stores what it is given
 * (a 3 MB memo went in whole). With the cap, the write that would cross it is
 * refused with a 503 and the reason in words, and nothing of it is kept. Off
 * the demo there is no cap at all.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp, testConfig } from "./harness.test-data.ts";
import type { Actor } from "../core/events.ts";
import { rupees } from "../core/money.ts";
import { createAccount, getAccount } from "../domain/accounts.ts";
import { queryValue } from "../db/db.ts";
import { applyDemoStorageCap, DEMO_FULL_MESSAGE } from "../ops/demo-storage.ts";
import { loadConfig, InvalidConfiguration } from "../config.ts";

const RAVI = "m-ravi";
const ravi: Actor = { memberId: RAVI, source: "ui" };
const HUGE = "x".repeat(3_000_000);

function nearlyFullDemo() {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  const account = createAccount(db, ravi, {
    name: "Joint savings", kind: "budget", subtype: "savings", openingBalance: rupees(1_000),
  });
  // A ceiling one megabyte above what the database holds now.
  const used = (queryValue<number>(db, "PRAGMA page_count") ?? 0) * (queryValue<number>(db, "PRAGMA page_size") ?? 4096);
  applyDemoStorageCap(db, Math.ceil(used / (1024 * 1024)) + 1);
  return { db, account };
}

describe("the demo's storage cap", () => {
  test("a write past the cap is refused as 'the demo is full', and nothing of it is kept", async () => {
    const { db, account } = nearlyFullDemo();
    const app = await startTestApp(db, { memberId: RAVI, config: testConfig({ demoMode: true }) });
    try {
      const page = await app.post(`/accounts/${account.id}/edit`, { name: HUGE });
      assert.equal(page.status, 503);
      assert.match(await page.text(), /The demo is full for now; it resets soon/);

      const json = await app.post(`/accounts/${account.id}/edit`, { name: HUGE }, { headers: { accept: "application/json" } });
      assert.equal(json.status, 503);
      assert.deepEqual(await json.json(), { error: DEMO_FULL_MESSAGE });

      assert.equal(getAccount(db, account.id)!.name, "Joint savings");
      assert.deepEqual(app.failures, [], "a full demo is not a server fault");

      // A small change still fits.
      const small = await app.post(`/accounts/${account.id}/edit`, { name: "Joint" });
      assert.ok(small.status < 400, `small edit answered ${small.status}`);
      assert.equal(getAccount(db, account.id)!.name, "Joint");
    } finally {
      await app.close();
    }
  });

  test("DEMO_DB_MAX_MB: 200 by default on the demo, configurable, and never set off it", () => {
    const base = { NODE_ENV: "test", DATA_DIR: "/tmp/pathayam-demo-cap" };
    assert.equal(loadConfig({ ...base, DEMO_MODE: "1" }).demoDbMaxMb, 200);
    assert.equal(loadConfig({ ...base, DEMO_MODE: "1", DEMO_DB_MAX_MB: "50" }).demoDbMaxMb, 50);
    assert.equal(loadConfig({ ...base, DEMO_MODE: "1", DEMO_DB_MAX_MB: "0" }).demoDbMaxMb, null);
    assert.equal(loadConfig({ ...base }).demoDbMaxMb, null);
    assert.equal(loadConfig({ ...base, DEMO_DB_MAX_MB: "50" }).demoDbMaxMb, null);
    assert.throws(() => loadConfig({ ...base, DEMO_MODE: "1", DEMO_DB_MAX_MB: "lots" }), InvalidConfiguration);
  });

  test("applyDemoStorageCap sets the page ceiling from megabytes", () => {
    const db = freshDb();
    const size = queryValue<number>(db, "PRAGMA page_size")!;
    const pages = applyDemoStorageCap(db, 200);
    assert.equal(pages, Math.floor((200 * 1024 * 1024) / size));
    assert.equal(queryValue<number>(db, "PRAGMA max_page_count"), pages);
  });
});
