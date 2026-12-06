/**
 * td 06-12d (UI-1) · Adding back a removed member as "View only".
 *
 * The invite form asks "What they may do". For somebody new the answer was
 * kept; for somebody removed earlier and added back it was ignored, so a
 * former full member chosen as "View only" came back able to change
 * everything — budgets, transactions, members — and the notice did not say so.
 * The role asked for now applies on the way back in; a request that names no
 * role (an older form, a script) keeps the one they had.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { queryOne } from "../db/db.ts";

const roleOf = (db: ReturnType<typeof freshDb>, email: string) =>
  queryOne<{ role: string; removed_at: string | null }>(
    db, `SELECT role, removed_at FROM members WHERE email = ?`, email,
  )!;

describe("UI-1 · a removed member added back keeps the role the form asked for", () => {
  test("a former full member added back as view only is view only", async () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    const app = await startTestApp(db, { memberId: "m-ravi" });
    try {
      assert.equal((await app.post("/members/invite", { email: "asha@example.com", role: "member" })).status, 303);
      const id = queryOne<{ id: string }>(db, `SELECT id FROM members WHERE email = 'asha@example.com'`)!.id;
      assert.equal((await app.post(`/members/${id}/remove`, {})).status, 303);
      const back = await app.post("/members/invite", { email: "asha@example.com", role: "viewer" });
      assert.equal(back.status, 303);
      assert.deepEqual({ ...roleOf(db, "asha@example.com") }, { role: "viewer", removed_at: null });
      assert.match(decodeURIComponent(back.headers.get("location") ?? ""), /view only/);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("added back as a full member, a former viewer is a full member; with no role named, they keep theirs", async () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    const app = await startTestApp(db, { memberId: "m-ravi" });
    try {
      for (const email of ["vinu@example.com", "noor@example.com"]) {
        await app.post("/members/invite", { email, role: "viewer" });
        const id = queryOne<{ id: string }>(db, `SELECT id FROM members WHERE email = ?`, email)!.id;
        await app.post(`/members/${id}/remove`, {});
      }
      await app.post("/members/invite", { email: "vinu@example.com", role: "member" });
      assert.equal(roleOf(db, "vinu@example.com").role, "member");
      await app.post("/members/invite", { email: "noor@example.com" });
      assert.equal(roleOf(db, "noor@example.com").role, "viewer", "a script naming no role does not widen access");
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });
});
