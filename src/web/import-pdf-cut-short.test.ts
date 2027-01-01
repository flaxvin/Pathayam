/**
 * 01-01-2027 · A statement PDF that stops early is imported with a warning,
 * on "Check before importing" and again once imported.
 *
 * Synthetic statement (src/import/statement-cut-short.test-data.ts).
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { createAccount } from "../domain/accounts.ts";
import { twoPageStatement } from "../import/statement-cut-short.test-data.ts";
import { freshDb, seedMember, startTestApp, type TestApp } from "./harness.test-data.ts";

const RAVI = "m-ravi";
const ravi: Actor = { memberId: RAVI, source: "ui" };

async function upload(app: TestApp, accountId: string, pdf: Uint8Array, preview: boolean): Promise<Response> {
  const form = new FormData();
  form.set("account_id", accountId);
  form.set("statement", new Blob([pdf], { type: "application/pdf" }), "statement.pdf");
  if (preview) form.set("preview", "1");
  return app.get("/import/pdf", { method: "POST", body: form, headers: { Origin: app.baseUrl } });
}

async function household() {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  const account = createAccount(db, ravi, { name: "Fictional Savings", kind: "budget", subtype: "savings", openingDate: "2026-08-01" }).id;
  return { app: await startTestApp(db, { memberId: RAVI }), account };
}

describe("01-01-2027 · a statement PDF cut short is imported with a warning", () => {
  const file = twoPageStatement();
  const cut = file.bytes.subarray(0, file.pageTwoContentAt);

  const location = (res: Response) => decodeURIComponent(res.headers.get("location") ?? "");

  test("Check before importing says so, and so does the notice once imported", async () => {
    const { app, account } = await household();
    try {
      const preview = location(await upload(app, account, cut, true));
      assert.match(preview, /^\/import\/preview\//);
      const page = await (await app.get(preview)).text();
      assert.match(page, /Check before importing/);
      assert.match(page, /data-cut-short-note>This file looks cut short, so rows may be missing/);
      assert.match(page, /2\s+rows read/);

      const done = location(await app.post(`${preview}/confirm`, {}));
      assert.match(done, /Imported 2 rows/);
      assert.match(done, /This file looks cut short, so rows may be missing/);
    } finally { await app.close(); }
  });

  test("an upload that imports at once says so in its notice", async () => {
    const { app, account } = await household();
    try {
      const done = location(await upload(app, account, cut, false));
      assert.match(done, /Read the statement/);
      assert.match(done, /This file looks cut short, so rows may be missing/);
    } finally { await app.close(); }
  });

  test("the whole file says nothing of the kind", async () => {
    const { app, account } = await household();
    try {
      const preview = location(await upload(app, account, file.bytes, true));
      const page = await (await app.get(preview)).text();
      assert.match(page, /4\s+rows read/);
      assert.doesNotMatch(page, /cut short/);
      assert.doesNotMatch(location(await app.post(`${preview}/confirm`, {})), /cut short/);
    } finally { await app.close(); }
  });
});
