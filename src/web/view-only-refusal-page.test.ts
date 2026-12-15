/**
 * UI-52 · A viewer sent to a page she cannot open is told it is view only.
 *
 * Signed in as a view-only member, /accounts (an old link, a bookmark) answered
 * a page headed "Something went wrong" whose only button was "Back to the
 * budget", a page a viewer cannot see either.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { setMemberRole } from "../auth/sessions.ts";

test("a viewer's refusal page says view only and leads back to net worth", async () => {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  seedMember(db, "m-vani", "Vani");
  setMemberRole(db, { memberId: "m-ravi", source: "ui" }, "m-vani", "viewer");
  const app = await startTestApp(db, { memberId: "m-vani" });
  try {
    const res = await app.get("/accounts");
    assert.equal(res.status, 403);
    const body = await res.text();
    assert.match(body, /<h1>View only<\/h1>/);
    assert.doesNotMatch(body, /Something went wrong/);
    assert.match(body, /href="\/net-worth"/);
    assert.doesNotMatch(body, /Back to the budget/);
  } finally { await app.close(); }
});
