/**
 * SEC-P2 (td 03-12) · The hosted security log holds the signals an
 * investigation starts from: failed password sign-ins and lockouts, and every
 * download of the household's figures as a file, not only the full exports.
 *
 * A failed sign-in is logged by client address only. The address typed may be
 * anybody's, and the log is kept a year and outlives an erasure, so the email
 * never reaches it.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryOne } from "../db/db.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { startTestApp, type TestConfigOverrides } from "./harness.test-data.ts";
import { DEFAULT_GRIEVANCE } from "../privacy/settings.ts";
import { acceptNotice } from "../privacy/consent.ts";
import { listSecurityLog } from "../privacy/security-log.ts";
import { setPassword } from "../auth/passwords.ts";

const HOSTED: TestConfigOverrides = {
  plan: "household",
  localLogin: true,
  hosted: { grievance: { ...DEFAULT_GRIEVANCE, email: "grievance@example.in" }, securityLogDays: 365 },
};
const GOOD = "seven pathayam granary evenings";

describe("SEC-P2 · failed password sign-ins and lockouts", () => {
  test("each is logged with the client address and never the email typed", async () => {
    const db = freshHousehold();
    setPassword(db, RAVI, GOOD);
    const email = queryOne<{ email: string }>(db, `SELECT email FROM members WHERE id = ?`, RAVI)!.email;
    const app = await startTestApp(db, { memberId: null, config: HOSTED });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 8; i++) {
        statuses.push((await app.post("/auth/password", { email, password: "not the password" })).status);
      }
      assert.equal(statuses.at(-1), 429, "the eighth wrong password locks the account");
      // An address that is not a member is logged the same way.
      assert.equal((await app.post("/auth/password", { email: "nobody@example.in", password: "x" })).status, 401);

      const rows = listSecurityLog(db);
      const failed = rows.filter((r) => r.kind === "sign-in-failed");
      const locked = rows.filter((r) => r.kind === "locked");
      assert.equal(failed.length, 8, "seven before the lock, and the stranger");
      assert.equal(locked.length, 1);
      for (const r of [...failed, ...locked]) {
        assert.equal(r.member_id, null);
        assert.ok(r.ip_hint, "the client address is kept");
        assert.equal(r.detail, "/auth/password");
      }
      const all = JSON.stringify(rows);
      assert.ok(!all.includes(email) && !all.includes("nobody@example.in"), "no email in the log");
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });
});

describe("SEC-P2 · every CSV download is an export", () => {
  test("the query, net-worth and portfolio CSVs are logged with their path, not their query string", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED });
    try {
      const paths = [
        "/query.csv?q=salary", "/net-worth.csv", "/portfolio/holdings.csv",
        "/portfolio/lots.csv", "/portfolio/prices.csv",
      ];
      for (const path of paths) assert.equal((await app.get(path)).status, 200, path);
      const exports = listSecurityLog(db).filter((r) => r.kind === "export");
      assert.deepEqual(
        exports.map((r) => r.detail).sort(),
        ["/net-worth.csv", "/portfolio/holdings.csv", "/portfolio/lots.csv", "/portfolio/prices.csv", "/query.csv"],
      );
      assert.ok(exports.every((r) => r.member_id === RAVI && !r.detail!.includes("salary")));
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });
});
