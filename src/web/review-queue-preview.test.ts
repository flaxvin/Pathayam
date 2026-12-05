/**
 * REVIEW-1 / REVIEW-3 · The review queue and the import preview, through the
 * routes.
 *
 * - An upload from the import form is counted and shown, and nothing reaches
 *   Review, the ledger or the event log until "Import these rows".
 * - The queue acts on one row at a time, filters, approves a filtered set
 *   behind one confirmation, and its Undo takes back the last action, a whole
 *   batch included.
 *
 * Fictional rows throughout.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { execute, queryOne, type DB } from "../db/db.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { resolvePayee } from "../domain/transactions.ts";
import { nowIST } from "../core/dates.ts";
import { prunePreviews } from "../import/preview.ts";
import { startTestApp, seedMember, freshDb } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup(): { db: DB; bank: string; food: string; fuel: string } {
  const db = freshDb();
  seedMember(db);
  const bank = createAccount(db, actor, {
    name: "ZZ Bank", kind: "budget", subtype: "savings", openingDate: "2026-01-01",
  }).id;
  const group = createGroup(db, actor, "ZZ").id;
  const food = createCategory(db, actor, { groupId: group, name: "ZZ Food" }).id;
  const fuel = createCategory(db, actor, { groupId: group, name: "ZZ Fuel" }).id;
  return { db, bank, food, fuel };
}

const count = (db: DB, sql: string) => queryOne<{ n: number }>(db, sql)!.n;

const CSV = [
  "Date,Narration,Amount",
  "02-09-2026,ZZ CAFE ONE,-100.00",
  "03-09-2026,ZZ PETROL PUMP,-2000.00",
  "04-09-2026,ZZ SALARY,50000.00",
  "05-09-2026,ZZ CAFE TWO,-250.00",
].join("\n");

async function upload(app: Awaited<ReturnType<typeof startTestApp>>, bank: string, csv = CSV) {
  const res = await app.post("/import", { account_id: bank, csv, file_name: "zz.csv", preview: "1" });
  assert.equal(res.status, 303);
  const location = res.headers.get("location")!;
  assert.match(location, /^\/import\/preview\/[^/?]+/);
  return location.split("?")[0]!;
}

test("REVIEW-3 · an upload is counted and shown, and nothing is written until it is confirmed", async () => {
  const { db, bank } = setup();
  const app = await startTestApp(db);
  try {
    const events = count(db, `SELECT COUNT(*) AS n FROM events`);
    const where = await upload(app, bank);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM staged_transactions`), 0);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM import_batches`), 0);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM transactions`), 0);

    const page = await (await app.get(where)).text();
    assert.match(page, /Check before importing/);
    assert.match(page, /new, to review/);
    assert.match(page, /ZZ PETROL PUMP/);
    assert.match(page, /Import these rows/);
    // Looking at it wrote nothing either: the dry run is rolled back.
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM staged_transactions`), 0);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM events`), events);

    // Review says it is waiting.
    assert.match(await (await app.get("/review")).text(), /Waiting for your go-ahead/);

    const done = await app.post(`${where}/confirm`);
    assert.equal(done.status, 303);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM staged_transactions WHERE status = 'pending'`), 4);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM import_previews`), 0);
    assert.equal((await app.get(where)).status, 404, "a confirmed preview is gone");
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
  }
});

test("REVIEW-3 · an auto-approve rule's rows are counted, not filed, until confirmation", async () => {
  const { db, bank, fuel } = setup();
  resolvePayee(db, actor, "ZZ Petrol");
  execute(
    db,
    `INSERT INTO rules (id,name,stage,conditions_json,actions_json,enabled,proposed,created_at)
     VALUES ('rule-petrol','Petrol','default',?,?,1,0,?)`,
    JSON.stringify([{ field: "narration", op: "contains", value: "PETROL" }]),
    JSON.stringify([
      { type: "setPayee", payee: "ZZ Petrol" }, { type: "setCategory", categoryId: fuel },
      { type: "markAutoApprovable" },
    ]),
    nowIST(),
  );
  const app = await startTestApp(db);
  try {
    const where = await upload(app, bank);
    const page = await (await app.get(where)).text();
    assert.match(page, /filed by your rules/);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM transactions`), 0);
    await app.post(`${where}/confirm`);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM transactions WHERE category_id = '${fuel}'`), 1);
  } finally {
    await app.close();
  }
});

test("REVIEW-3 · a second upload of the same file says it adds nothing; discarding keeps nothing", async () => {
  const { db, bank } = setup();
  const app = await startTestApp(db);
  try {
    await app.post(`${await upload(app, bank)}/confirm`);
    const again = await upload(app, bank);
    const page = await (await app.get(again)).text();
    assert.match(page, /already imported/);
    assert.match(page, /adds nothing/);
    assert.equal((await app.post(`${again}/discard`)).status, 303);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM import_previews`), 0);
  } finally {
    await app.close();
  }
});

test("REVIEW-3 · a preview is its uploader's alone, and is let go after a day", async () => {
  const { db, bank } = setup();
  seedMember(db, "m2", "Priya");
  const app = await startTestApp(db);
  const other = await startTestApp(db, { memberId: "m2" });
  try {
    const where = await upload(app, bank);
    assert.equal((await other.get(where)).status, 404);
    assert.equal((await other.post(`${where}/confirm`)).status, 404);
    execute(db, `UPDATE import_previews SET created_at = ?`, nowIST(new Date(Date.now() - 25 * 3_600_000)));
    prunePreviews(db);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM import_previews`), 0);
  } finally {
    await other.close();
    await app.close();
  }
});

test("REVIEW-3 · a file over the row limit is refused before a preview is kept", async () => {
  const { db, bank } = setup();
  const app = await startTestApp(db, { config: { demoMode: true } });
  try {
    const lines = ["Date,Narration,Amount"];
    for (let i = 0; i < 2_001; i++) lines.push(`02-09-2026,SHOP ${i},-${100 + i}.00`);
    const res = await app.post("/import", { account_id: bank, csv: lines.join("\n"), preview: "1" });
    assert.equal(res.status, 422);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM import_previews`), 0);
  } finally {
    await app.close();
  }
});

async function importNow(app: Awaited<ReturnType<typeof startTestApp>>, bank: string) {
  await app.post(`${await upload(app, bank)}/confirm`);
}

const stagedId = (db: DB, like: string) =>
  queryOne<{ id: string }>(db, `SELECT id FROM staged_transactions WHERE raw_narration LIKE ?`, like)!.id;

test("REVIEW-1 · the queue page lists rows as cards and filters them", async () => {
  const { db, bank } = setup();
  const app = await startTestApp(db);
  try {
    await importNow(app, bank);
    const all = await (await app.get("/review/queue")).text();
    assert.match(all, /data-review-queue/);
    assert.equal((all.match(/data-queue-item/g) ?? []).length, 4);

    const cafes = await (await app.get("/review/queue?payee=cafe")).text();
    assert.equal((cafes.match(/data-queue-item/g) ?? []).length, 2);
    const big = await (await app.get("/review/queue?min=1000&direction=out")).text();
    assert.equal((big.match(/data-queue-item/g) ?? []).length, 1);
    assert.match(big, /ZZ PETROL PUMP/);
    const dated = await (await app.get("/review/queue?from=2026-09-04&to=2026-09-05")).text();
    assert.equal((dated.match(/data-queue-item/g) ?? []).length, 2);
    const email = await (await app.get("/review/queue?source=email")).text();
    assert.equal((email.match(/data-queue-item/g) ?? []).length, 0);
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
  }
});

test("REVIEW-1 · accept with a typed envelope, then Undo puts the row back", async () => {
  const { db, bank, food } = setup();
  const app = await startTestApp(db);
  try {
    await importNow(app, bank);
    const id = stagedId(db, "ZZ CAFE ONE");
    const res = await app.post("/review/queue/act", {
      staged_id: id, action: "accept", envelope: "zz food", next: "", f_payee: "cafe",
    });
    assert.equal(res.status, 303);
    assert.match(res.headers.get("location")!, /\/review\/queue\?payee=cafe/);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM transactions WHERE category_id = '${food}'`), 1);

    const page = await (await app.get("/review/queue")).text();
    const key = /name="key" value="([^"]+)"/.exec(page)![1]!;
    assert.match(key, /^rq:m:/);
    await app.post("/review/queue/undo", { key });
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM transactions WHERE deleted_at IS NULL`), 0);
    assert.equal(queryOne<{ status: string }>(db, `SELECT status FROM staged_transactions WHERE id = ?`, id)!.status,
      "pending");

    // An envelope that is not there is refused in words.
    const bad = await app.post("/review/queue/act", { staged_id: id, action: "accept", envelope: "Nope" });
    assert.equal(bad.status, 422);
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
  }
});

test("REVIEW-1 · dismiss, and its Undo", async () => {
  const { db, bank } = setup();
  const app = await startTestApp(db);
  try {
    await importNow(app, bank);
    const id = stagedId(db, "ZZ CAFE TWO");
    await app.post("/review/queue/act", { staged_id: id, action: "dismiss" });
    assert.equal(queryOne<{ status: string }>(db, `SELECT status FROM staged_transactions WHERE id = ?`, id)!.status,
      "rejected");
    const key = /name="key" value="([^"]+)"/.exec(await (await app.get("/review/queue")).text())![1]!;
    await app.post("/review/queue/undo", { key });
    assert.equal(queryOne<{ status: string }>(db, `SELECT status FROM staged_transactions WHERE id = ?`, id)!.status,
      "pending");
  } finally {
    await app.close();
  }
});

test("REVIEW-1 · a member cannot undo another member's queue key", async () => {
  const { db, bank } = setup();
  const app = await startTestApp(db);
  try {
    await importNow(app, bank);
    const res = await app.post("/review/queue/undo", { key: "rq:someone-else:abc" });
    assert.equal(res.status, 404);
  } finally {
    await app.close();
  }
});

test("REVIEW-1 · a filtered set is approved after one confirmation, and one Undo takes it all back", async () => {
  const { db, bank, food } = setup();
  const app = await startTestApp(db);
  try {
    await importNow(app, bank);
    const ask = await app.post("/review/bulk", { category_id: food, f_payee: "zz" });
    assert.equal(ask.status, 200);
    const page = await ask.text();
    assert.match(page, /Approve 3 rows\?/, "money out only");
    assert.match(page, /1 of money in/);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM transactions`), 0, "asking writes nothing");

    const ids = /name="ids" value="([^"]+)"/.exec(page)![1]!;
    const done = await app.post("/review/bulk", { confirm: "1", ids, category_id: food, f_payee: "zz" });
    assert.equal(done.status, 303);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM transactions WHERE category_id = '${food}'`), 3);

    const queue = await (await app.get("/review/queue")).text();
    assert.match(queue, /approved 3 rows together/);
    const key = /name="key" value="([^"]+)"/.exec(queue)![1]!;
    assert.match(key, /^rqb:m:/);
    await app.post("/review/queue/undo", { key });
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM transactions WHERE deleted_at IS NULL`), 0);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM staged_transactions WHERE status = 'pending'`), 4);
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
  }
});

test("15 · another member's private account stays out of the queue, its filters and a batch approval", async () => {
  const { db, food } = setup();
  seedMember(db, "m2", "Priya");
  const hers = createAccount(db, { memberId: "m2", source: "ui" }, {
    name: "ZZ Priya private", kind: "tracking", subtype: "recurring-deposit", openingDate: "2026-01-01",
    openingBalance: 0, holderMemberId: "m2", visibility: "private",
  }).id;
  const priya = await startTestApp(db, { memberId: "m2" });
  const ravi = await startTestApp(db);
  try {
    await priya.post(`${await upload(priya, hers)}/confirm`);
    const id = stagedId(db, "ZZ CAFE ONE");
    const queue = await (await ravi.get("/review/queue")).text();
    assert.doesNotMatch(queue, /ZZ CAFE ONE/);
    assert.doesNotMatch(queue, /ZZ Priya private/);
    assert.equal((await ravi.get(`/review/queue?account=${hers}`)).status, 200);
    assert.doesNotMatch(await (await ravi.get(`/review/queue?account=${hers}`)).text(), /ZZ CAFE/);
    assert.equal((await ravi.post("/review/queue/act", { staged_id: id, action: "dismiss" })).status, 404);
    const done = await ravi.post("/review/bulk", { confirm: "1", ids: id, category_id: food });
    assert.equal(done.status, 404);
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM staged_transactions WHERE status = 'pending'`), 4);
  } finally {
    await ravi.close();
    await priya.close();
  }
});
