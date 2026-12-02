/**
 * SEC-1 · On the demo every visitor is signed in as the same member, so the
 * member's "devices" are other people's browsers. Settings listed each one by
 * its user agent and offered to sign it out.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp, testConfig } from "./harness.test-data.ts";
import { createSession } from "../auth/sessions.ts";
import { queryOne } from "../db/db.ts";

test("a demo visitor sees only their own device and cannot sign others out", async () => {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  const other = createSession(db, "m-ravi", { userAgent: "Other visitor's browser 1.0", ipHint: null, days: 1 });
  const app = await startTestApp(db, { memberId: "m-ravi", config: testConfig({ demoMode: true }) });
  try {
    const html = await (await app.get("/settings")).text();
    assert.ok(!html.includes("Other visitor's browser"), "another visitor's browser is listed");
    assert.ok(!html.includes(other.session.id), "another visitor's session can be signed out");
    const res = await app.post("/sessions/revoke", { session_id: other.session.id });
    assert.equal(res.status, 403);
    const row = queryOne<{ revoked_at: string | null }>(db, `SELECT revoked_at FROM sessions WHERE id = ?`, other.session.id);
    assert.equal(row?.revoked_at, null);
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
  }
});

test("off the demo, a member still sees and can sign out their other devices", async () => {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  const other = createSession(db, "m-ravi", { userAgent: "My phone 1.0", ipHint: null, days: 1 });
  const app = await startTestApp(db, { memberId: "m-ravi" });
  try {
    assert.ok((await (await app.get("/settings")).text()).includes("My phone 1.0"));
    const res = await app.post("/sessions/revoke", { session_id: other.session.id });
    assert.equal(res.status, 303);
  } finally {
    await app.close();
  }
});
