/**
 * SET-VER · Settings says which release this instance runs and links to that
 * release's notes, for a full member and a view-only one alike.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { setMemberRole } from "../auth/sessions.ts";
import { VERSION, RELEASE_URL } from "../version.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const ravi: Actor = { memberId: "m-ravi", source: "ui" };

test("the release URL is this version's tag", () => {
  assert.equal(RELEASE_URL, `https://github.com/flaxvin/Pathayam/releases/tag/v${VERSION}`);
});

for (const role of ["member", "viewer"] as const) {
  test(`Settings shows the version to a ${role}`, async () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    seedMember(db, "m-vani", "Vani");
    if (role === "viewer") setMemberRole(db, ravi, "m-vani", "viewer");
    const app = await startTestApp(db, { memberId: "m-vani" });
    try {
      const body = await (await app.get("/settings")).text();
      assert.match(body, new RegExp(`Pathayam ${VERSION.replace(/\./g, "\\.")} ·`));
      assert.ok(body.includes(`href="${RELEASE_URL}"`), "links to this version's release notes");
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });
}
