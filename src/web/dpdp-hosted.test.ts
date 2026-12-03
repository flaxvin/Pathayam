/**
 * DPDP · The hosted instance's notice, consents and erasure, over HTTP.
 *
 * Two promises: a hosted instance asks before it does anything, and lets a
 * member take each thing back from one place; and a self-hosted install
 * behaves exactly as it did before any of this existed.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execute, queryAll, queryOne, queryValue } from "../db/db.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { startTestApp, type TestConfigOverrides } from "./harness.test-data.ts";
import { DEFAULT_GRIEVANCE } from "../privacy/settings.ts";
import { acceptNotice } from "../privacy/consent.ts";
import { runDueErasures } from "../privacy/erasure.ts";
import { listSecurityLog } from "../privacy/security-log.ts";

const HOSTED: TestConfigOverrides = {
  plan: "household",
  hosted: { grievance: { ...DEFAULT_GRIEVANCE, email: "grievance@example.in" }, securityLogDays: 365 },
};

describe("DPDP · a self-hosted install is unchanged", () => {
  test("no notice, no privacy pages, nothing logged", async () => {
    const db = freshHousehold();
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      assert.equal((await app.get("/")).status, 200);
      assert.equal((await app.get("/privacy/notice")).status, 404);
      assert.equal((await app.get("/settings/privacy")).status, 404);
      assert.equal((await app.get("/export.csv")).status, 200);
      const settings = await (await app.get("/settings")).text();
      assert.doesNotMatch(settings, /Your privacy/);
      assert.equal(queryValue<number>(db, `SELECT COUNT(*) FROM security_log`), 0);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });
});

describe("DPDP · the notice comes first on a hosted instance", () => {
  test("a member is shown it, accepts it, and the acceptance is recorded", async () => {
    const db = freshHousehold();
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED });
    try {
      const first = await app.get("/accounts");
      assert.equal(first.status, 303);
      assert.equal(first.headers.get("location"), "/privacy/notice?next=%2Faccounts");

      const notice = await (await app.get("/privacy/notice?next=%2Faccounts")).text();
      assert.match(notice, /Your data, in plain words/);
      assert.match(notice, /grievance@example\.in/, "the configured contact is named");
      assert.match(notice, /Data Protection Board of India/);
      assert.match(notice, /I agree/);
      assert.doesNotMatch(notice, /every (read|access) is logged|all access is logged/i);

      // A write before accepting is refused rather than slipping past.
      assert.equal((await app.post("/settings/theme", { theme: "dark" })).status, 403);

      const accepted = await app.post("/privacy/notice/accept", { next: "/accounts" });
      assert.equal(accepted.status, 303);
      assert.equal(accepted.headers.get("location"), "/accounts");
      assert.equal((await app.get("/accounts")).status, 200);

      const row = queryOne<{ version: string; given_at: string }>(
        db, `SELECT version, given_at FROM privacy_consents WHERE member_id = ? AND purpose = 'notice'`, RAVI,
      );
      assert.ok(row?.version && row.given_at, "recorded with version and time");
      assert.ok(listSecurityLog(db).some((r) => r.kind === "notice-accepted" && r.member_id === RAVI));
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("a new notice version asks again", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    execute(db, `UPDATE privacy_consents SET version = '2000-01-01'`);
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED });
    try {
      assert.equal((await app.get("/")).status, 303);
    } finally {
      await app.close();
    }
  });

  test("the notice lists only what this plan collects", async () => {
    const db = freshHousehold();
    const solo = { ...HOSTED, plan: "solo" as const, features: { ai: false, forwarding: false, gmail: false, gmailByo: false } };
    const app = await startTestApp(db, { memberId: RAVI, config: solo });
    try {
      const notice = await (await app.get("/privacy/notice")).text();
      assert.doesNotMatch(notice, /connect an AI app/i);
      assert.doesNotMatch(notice, /connect Gmail/i);
      assert.doesNotMatch(notice, /forwarding address/i);
    } finally {
      await app.close();
    }
  });
});

describe("DPDP · consents are given and withdrawn in one place", () => {
  test("an AI connection records consent when made and withdraws it when disconnected", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED });
    try {
      const page = await (await app.get("/tokens/ai")).text();
      assert.match(page, /sent to its provider/, "the connect screen says where the data goes");

      assert.equal((await app.post("/tokens/ai", { name: "Claude", expires_in_days: "30" })).status, 200);
      const token = queryOne<{ id: string }>(db, `SELECT id FROM api_tokens WHERE member_id = ?`, RAVI)!;
      assert.ok(queryOne(db, `SELECT 1 FROM privacy_consents WHERE purpose = 'ai' AND ref = ? AND withdrawn_at IS NULL`, token.id));

      const privacy = await (await app.get("/settings/privacy")).text();
      assert.match(privacy, /Claude/);

      const revoked = await app.post(`/tokens/${token.id}/revoke`, { back: "/settings/privacy" });
      assert.equal(revoked.headers.get("location")?.startsWith("/settings/privacy"), true);
      assert.ok(queryOne(db, `SELECT 1 FROM privacy_consents WHERE purpose = 'ai' AND ref = ? AND withdrawn_at IS NOT NULL`, token.id));
      const kinds = listSecurityLog(db).map((r) => r.kind);
      assert.ok(kinds.includes("ai-connected") && kinds.includes("ai-disconnected"));
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("Gmail asks for its own consent before sending the member to Google", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED });
    try {
      const consent = await app.get("/gmail/connect");
      assert.equal(consent.status, 200);
      assert.match(await consent.text(), /I agree to my bank emails being read/);
      assert.equal((await app.post("/gmail/connect", {})).status, 400, "not without agreeing");
    } finally {
      await app.close();
    }
  });

  test("exports and sign-outs reach the security log", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED });
    try {
      await app.get("/export.csv");
      await app.post("/signout");
      const kinds = listSecurityLog(db).map((r) => `${r.kind} ${r.detail ?? ""}`.trim());
      assert.ok(kinds.includes("export /export.csv"));
      assert.ok(kinds.includes("sign-out"));
    } finally {
      await app.close();
    }
  });
});

describe("DPDP · erasure from Settings", () => {
  test("a household request shows to every member, any of whom can cancel it", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    acceptNotice(db, PRIYA);
    const ravi = await startTestApp(db, { memberId: RAVI, config: HOSTED });
    const priya = await startTestApp(db, { memberId: PRIYA, config: HOSTED });
    try {
      assert.equal((await ravi.post("/settings/privacy/erasure", { scope: "household" })).status, 400, "not without the tick");
      const asked = await ravi.post("/settings/privacy/erasure", { scope: "household", confirm: "1" });
      assert.equal(asked.status, 303);

      const seen = await (await priya.get("/")).text();
      assert.match(seen, /due to be erased/);
      const id = queryOne<{ id: string }>(db, `SELECT id FROM erasure_requests`)!.id;
      assert.equal((await priya.post(`/settings/privacy/erasure/${id}/cancel`)).status, 303);
      assert.ok(queryOne(db, `SELECT 1 FROM erasure_requests WHERE id = ? AND cancelled_by = ?`, id, PRIYA));
      assert.doesNotMatch(await (await priya.get("/")).text(), /due to be erased/);
      assert.deepEqual([...ravi.failures, ...priya.failures], []);
    } finally {
      await ravi.close();
      await priya.close();
    }
  });

  test("a member asks to erase themselves", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED });
    try {
      const page = await (await app.get("/settings/privacy")).text();
      assert.match(page, /Erase my data/);
      assert.match(page, /backups/i);
      assert.equal((await app.post("/settings/privacy/erasure", { scope: "member", confirm: "1" })).status, 303);
      const request = queryOne<{ member_id: string; due_at: string; requested_at: string }>(
        db, `SELECT member_id, due_at, requested_at FROM erasure_requests`,
      )!;
      assert.equal(request.member_id, RAVI);
      const hours = (Date.parse(request.due_at) - Date.parse(request.requested_at)) / 3_600_000;
      assert.equal(hours, 48);
    } finally {
      await app.close();
    }
  });

  test("an erased household answers every page with a note, and nobody can sign in", async () => {
    const db = freshHousehold();
    acceptNotice(db, RAVI);
    const app = await startTestApp(db, { memberId: RAVI, config: HOSTED });
    try {
      await app.post("/settings/privacy/erasure", { scope: "household", confirm: "1" });
      runDueErasures(db, undefined, new Date(Date.now() + 49 * 3_600_000));
      for (const path of ["/", "/signin", "/auth/first-run", "/settings"]) {
        const r = await app.get(path);
        assert.equal(r.status, 410, path);
        assert.match(await r.text(), /has been erased/);
      }
      assert.equal((await app.get("/healthz")).status, 200, "the operator can still see it is up");
      assert.equal(queryAll(db, `SELECT * FROM members`).length, 0);
    } finally {
      await app.close();
    }
  });
});
