/**
 * FAMILY-2 · A view-only member is a data principal like any other member:
 * they can ask for their own data to be erased, and cancel that request, from
 * Your privacy. Whether the whole household is erased, asking for it or
 * cancelling it, stays with the household's full members.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryValue } from "../db/db.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { startTestApp, type TestConfigOverrides } from "./harness.test-data.ts";
import { DEFAULT_GRIEVANCE } from "../privacy/settings.ts";
import { acceptNotice } from "../privacy/consent.ts";
import { requestErasure, pendingErasures } from "../privacy/erasure.ts";
import { setMemberRole } from "../auth/sessions.ts";
import { viewOnlyMayWrite } from "../auth/view-only.ts";

const HOSTED: TestConfigOverrides = {
  plan: "household",
  hosted: { grievance: { ...DEFAULT_GRIEVANCE, email: "grievance@example.in" }, securityLogDays: 365 },
};

function household() {
  const db = freshHousehold();
  acceptNotice(db, RAVI);
  acceptNotice(db, PRIYA);
  setMemberRole(db, { memberId: RAVI, source: "ui" }, PRIYA, "viewer");
  return db;
}

const requests = (db: ReturnType<typeof freshHousehold>, scope: string) =>
  queryValue<number>(db, `SELECT COUNT(*) FROM erasure_requests WHERE scope = ? AND cancelled_at IS NULL`, scope);

describe("FAMILY-2 · a view-only member's own erasure", () => {
  test("the allow-list opens only the erasure routes, not the rest of Your privacy's forms", () => {
    assert.ok(viewOnlyMayWrite("/settings/privacy/erasure"));
    assert.ok(viewOnlyMayWrite("/settings/privacy/erasure/abc/cancel"));
    assert.ok(!viewOnlyMayWrite("/settings/privacy/erasure/abc/cancel/x"));
    assert.ok(!viewOnlyMayWrite("/settings/privacy/erasurex"));
    assert.ok(!viewOnlyMayWrite("/gmail/disconnect"));
  });

  test("they ask for it and cancel it; the household's form is not offered", async () => {
    const db = household();
    const app = await startTestApp(db, { memberId: PRIYA, config: HOSTED });
    try {
      const page = await (await app.get("/settings/privacy")).text();
      assert.match(page, /id="erase-me"/);
      assert.match(page, /name="scope" value="member"/);
      assert.doesNotMatch(page, /id="erase-household"/, "no household erasure for a viewer");

      const asked = await app.post("/settings/privacy/erasure", { scope: "member", confirm: "1" });
      assert.equal(asked.status, 303);
      assert.equal(requests(db, "member"), 1);

      const mine = pendingErasures(db).find((r) => r.scope === "member" && r.member_id === PRIYA)!;
      const cancelled = await app.post(`/settings/privacy/erasure/${mine.id}/cancel`, {});
      assert.equal(cancelled.status, 303);
      assert.equal(requests(db, "member"), 0);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("they can neither ask for the household's erasure nor cancel one", async () => {
    const db = household();
    const app = await startTestApp(db, { memberId: PRIYA, config: HOSTED });
    try {
      const refused = await app.post("/settings/privacy/erasure", { scope: "household", confirm: "1", password: "x" });
      assert.equal(refused.status, 403);
      assert.equal(requests(db, "household"), 0);

      const full = requestErasure(db, { scope: "household", requestedBy: RAVI, resolution: null });
      const page = await (await app.get("/settings/privacy")).text();
      assert.match(page, /This household is due to be erased/, "they are told");
      assert.doesNotMatch(page, new RegExp(`erasure/${full.id}/cancel`), "but offered no cancel");
      const cancel = await app.post(`/settings/privacy/erasure/${full.id}/cancel`, {});
      assert.equal(cancel.status, 403);
      assert.equal(requests(db, "household"), 1, "the household's request stands");
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });
});
