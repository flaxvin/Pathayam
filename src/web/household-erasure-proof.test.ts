/**
 * SEC-P4 (td 03-12) · Asking to erase the whole household needs proof that the
 * person at the keyboard is the member: their password, or for a member with
 * none (Google or the household's own sign-in), a sign-in in the last few
 * minutes. Every member is emailed when one is asked for, where the instance
 * can send mail; where it cannot, that is skipped and the security log says so.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryValue } from "../db/db.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { startTestApp, type TestConfigOverrides } from "./harness.test-data.ts";
import { DEFAULT_GRIEVANCE } from "../privacy/settings.ts";
import { acceptNotice } from "../privacy/consent.ts";
import { listSecurityLog } from "../privacy/security-log.ts";
import { setPassword } from "../auth/passwords.ts";
import { getMember } from "../auth/sessions.ts";
import type { MailSender, OutboundMessage } from "../mail/outbound.ts";

const HOSTED: TestConfigOverrides = {
  plan: "household",
  hosted: { grievance: { ...DEFAULT_GRIEVANCE, email: "grievance@example.in" }, securityLogDays: 365 },
};
const GOOD = "seven pathayam granary evenings";
const requests = (db: ReturnType<typeof freshHousehold>) => queryValue<number>(db, `SELECT COUNT(*) FROM erasure_requests`);

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !check(); i++) await new Promise((ok) => setTimeout(ok, 10));
}

describe("SEC-P4 · a household erasure needs the member's password", () => {
  test("refused without it or with a wrong one, which counts towards the lockout; taken with it", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    setPassword(db, RAVI, GOOD);
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED });
    try {
      const page = await (await app.get("/settings/privacy")).text();
      assert.match(page, /name="password"/, "the form asks for it");

      assert.equal((await app.post("/settings/privacy/erasure", { scope: "household", confirm: "1" })).status, 403);
      const wrong = await app.post("/settings/privacy/erasure", { scope: "household", confirm: "1", password: "guess" });
      assert.equal(wrong.status, 403);
      assert.equal(requests(db), 0, "nothing asked for");
      assert.equal(queryValue<number>(db, `SELECT failed_count FROM member_passwords WHERE member_id = ?`, RAVI), 2,
        "each wrong guess counted, even though the request was refused");
      assert.ok(listSecurityLog(db).some((r) => r.kind === "sign-in-failed" && r.detail === "/settings/privacy/erasure"));

      const ok = await app.post("/settings/privacy/erasure", { scope: "household", confirm: "1", password: GOOD });
      assert.equal(ok.status, 303);
      assert.equal(requests(db), 1);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("a member's own erasure still needs only the tick", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    setPassword(db, RAVI, GOOD);
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED });
    try {
      assert.equal((await app.post("/settings/privacy/erasure", { scope: "member", confirm: "1" })).status, 303);
    } finally {
      await app.close();
    }
  });
});

describe("SEC-P4 · a member with no password signs in again first", () => {
  test("a session older than ten minutes is refused, and the page says to sign in again", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    const later = new Date(Date.now() + 11 * 60_000);
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED, clock: () => later });
    try {
      const page = await (await app.get("/settings/privacy")).text();
      assert.match(page, /sign out and sign in again/);
      const refused = await app.post("/settings/privacy/erasure", { scope: "household", confirm: "1" });
      assert.equal(refused.status, 403);
      assert.match(await refused.text(), /sign in again/);
      assert.equal(requests(db), 0);
    } finally {
      await app.close();
    }
  });

  test("a fresh sign-in is enough", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED });
    try {
      assert.equal((await app.post("/settings/privacy/erasure", { scope: "household", confirm: "1" })).status, 303);
      assert.equal(requests(db), 1);
    } finally {
      await app.close();
    }
  });
});

describe("SEC-P4 · every member is emailed", () => {
  test("each current member gets a note naming who asked, when it runs and where to cancel", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    const sent: OutboundMessage[] = [];
    const mail: MailSender = { async send(m) { sent.push(m); } };
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED, mail });
    try {
      assert.match(await (await app.get("/settings/privacy")).text(), /is emailed/);
      assert.equal((await app.post("/settings/privacy/erasure", { scope: "household", confirm: "1" })).status, 303);
      await until(() => listSecurityLog(db).some((r) => r.kind === "erasure-notified"));
      assert.deepEqual(sent.map((m) => m.to).sort(), [getMember(db, PRIYA)!.email, getMember(db, RAVI)!.email].sort());
      for (const m of sent) {
        assert.match(m.text, new RegExp(getMember(db, RAVI)!.name));
        assert.match(m.text, /\/settings\/privacy#household-erasure/);
      }
      assert.match(listSecurityLog(db).find((r) => r.kind === "erasure-notified")!.detail!, /2 of 2 emailed/);
    } finally {
      await app.close();
    }
  });

  test("with no mail sender it is skipped, and the log says so", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED });
    try {
      assert.doesNotMatch(await (await app.get("/settings/privacy")).text(), /is emailed/);
      assert.equal((await app.post("/settings/privacy/erasure", { scope: "household", confirm: "1" })).status, 303);
      await until(() => listSecurityLog(db).some((r) => r.kind === "erasure-notified"));
      assert.match(listSecurityLog(db).find((r) => r.kind === "erasure-notified")!.detail!, /mail not configured/);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });
});
