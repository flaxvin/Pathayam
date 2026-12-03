/**
 * IMPORT-3 · Review shows imported rows 200 at a time.
 *
 * Every staged row was rendered on one page: 98,120 rows made a 257 MB page,
 * for every member. The queue is now paged, the counts still say how many
 * are waiting in all, and approving or dismissing a row brings the reader
 * back to the page they were on. Plain links and forms, so no script needed.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import type { DB } from "../db/db.ts";
import { createAccount } from "../domain/accounts.ts";
import { ingest, listStaged, countStaged, REVIEW_PAGE_SIZE } from "../import/pipeline.ts";
import { reviewCount } from "./viewmodel.ts";
import { startTestApp, seedMember, freshDb, type TestApp } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };
const ROWS = 450;

let db: DB;
let app: TestApp;

before(async () => {
  db = freshDb();
  seedMember(db);
  const bank = createAccount(db, actor, {
    name: "HDFC", kind: "budget", subtype: "savings", openingDate: "2026-01-01",
  }).id;
  ingest(db, actor, {
    accountId: bank, source: "csv", adapter: "csv", fileName: "many.csv",
    // Money in, so approving needs no envelope.
    records: Array.from({ length: ROWS }, (_, i) => ({
      rowNumber: i + 2, date: "2026-09-08", amount: 100 + i,
      narration: `CREDIT ${i}`, reference: null,
      raw: { date: "08/09/2026", amount: String(1 + i), narration: `CREDIT ${i}` },
    })),
  });
  app = await startTestApp(db);
});
after(async () => {
  await app.close();
});

const forms = (page: string) => page.match(/name="staged_id"/g)?.length ?? 0;

test("a page is 200 rows", () => {
  assert.equal(REVIEW_PAGE_SIZE, 200);
});

test("the store reads one page at a time and counts all of them", () => {
  assert.equal(countStaged(db, { viewerMemberId: "m" }).total, ROWS);
  const first = listStaged(db, { viewerMemberId: "m", limit: 200, offset: 0 });
  const third = listStaged(db, { viewerMemberId: "m", limit: 200, offset: 400 });
  assert.equal(first.length, 200);
  assert.equal(third.length, 50);
  const ids = new Set([...first, ...listStaged(db, { viewerMemberId: "m", limit: 200, offset: 200 }), ...third]
    .map((r) => r.id));
  assert.equal(ids.size, ROWS, "pages do not overlap or skip rows");
  assert.equal(reviewCount(db, "m"), ROWS);
});

test("the first page shows 200 rows, the total, and a link to the next page", async () => {
  const res = await app.get("/review");
  assert.equal(res.status, 200);
  const page = await res.text();
  assert.equal(forms(page), 200);
  assert.match(page, /<span class="chip">450<\/span>/);
  assert.match(page, /Showing 1–200 of 450/);
  assert.match(page, /href="\/review\?page=2"/);
  assert.doesNotMatch(page, /href="\/review\?page=0"/);
  // Each button acts on its own row, and the page says so.
  assert.match(page, /acts on that row only/);
});

test("the last page shows the rest and a link back", async () => {
  const page = await (await app.get("/review?page=3")).text();
  assert.equal(forms(page), 50);
  assert.match(page, /Showing 401–450 of 450/);
  assert.match(page, /href="\/review\?page=2"/);
  assert.doesNotMatch(page, /href="\/review\?page=4"/);
});

test("a page past the end shows the last page, and nonsense shows the first", async () => {
  assert.equal(forms(await (await app.get("/review?page=99")).text()), 50);
  assert.equal(forms(await (await app.get("/review?page=abc")).text()), 200);
});

test("approving a row on page 2 comes back to page 2", async () => {
  const page = await (await app.get("/review?page=2")).text();
  assert.match(page, /<input type="hidden" name="page" value="2">/);
  const id = /name="staged_id" value="([^"]+)"/.exec(page)![1]!;
  const res = await app.post("/review/approve", { staged_id: id, category_id: "", page: "2" });
  assert.equal(res.status, 303);
  assert.match(res.headers.get("location") ?? "", /^\/review\?page=2&notice=/);
  assert.equal(countStaged(db, { viewerMemberId: "m" }).total, ROWS - 1);

  const dismissed = /name="staged_id" value="([^"]+)"/.exec(page.slice(page.indexOf(id) + id.length))![1]!;
  const rejected = await app.post("/review/reject", { staged_id: dismissed, page: "2" });
  assert.match(rejected.headers.get("location") ?? "", /^\/review\?page=2&notice=/);
});

test("a page value that is not a page number is not echoed into the redirect", async () => {
  const id = listStaged(db, { viewerMemberId: "m", limit: 1 })[0]!.id;
  const res = await app.post("/review/reject", { staged_id: id, page: "//evil.example" });
  assert.match(res.headers.get("location") ?? "", /^\/review\?notice=/);
});
