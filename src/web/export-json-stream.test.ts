/**
 * td-12-01 P-D · /export.json is written a row at a time, and is the same
 * document it was: indented JSON, every row, readable by JSON.parse.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction } from "../domain/transactions.ts";
import { exportForMember } from "../ops/member-export.ts";

test("a large export streams whole, byte-compatible with the one-string export", async () => {
  const db = freshDb();
  const member = seedMember(db, "m-ravi", "Ravi");
  const actor = { memberId: member, source: "ui" as const };
  const account = createAccount(db, actor, {
    name: "Joint", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: 10_000_000,
  });
  // Several megabytes, well past a socket's buffer, so the writes have to wait for it.
  for (let i = 0; i < 3000; i++) {
    createTransaction(db, actor, {
      accountId: account.id, amount: -(100 + i), date: `2026-0${1 + (i % 9)}-1${i % 10}`,
      memo: `row ${i} "quoted" ₹ മ\\ ${"x".repeat(200)}`,
    });
  }
  const app = await startTestApp(db, { memberId: member });
  try {
    const res = await app.get("/export.json");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^application\/json; charset=utf-8$/);
    assert.match(res.headers.get("content-disposition") ?? "", /^attachment; filename="pathayam-\d{4}-\d{2}-\d{2}\.json"$/);
    // Streamed: no length known up front, sent in chunks.
    assert.equal(res.headers.get("content-length"), null);
    const body = await res.text();
    assert.ok(body.length > 1_000_000, `${body.length} characters`);

    const parsed = JSON.parse(body) as { exportedAt: string; data: { transactions: unknown[] } };
    // The same indentation and order JSON.stringify(…, null, 2) gives.
    assert.equal(body, JSON.stringify(parsed, null, 2));
    // And the same content, but for the moment it was taken.
    const direct = exportForMember(db, member) as { exportedAt: string };
    assert.deepEqual({ ...parsed, exportedAt: "" }, JSON.parse(JSON.stringify({ ...direct, exportedAt: "" })));
    assert.ok(parsed.data.transactions.length >= 3000);
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
    db.close();
  }
});
