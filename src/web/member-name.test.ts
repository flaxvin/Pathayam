/**
 * td 06-12 (UI-8) · An invited member has a name.
 *
 * Somebody added by address was called by the front of it ("arun") on every
 * screen, and nothing anywhere changed a member's name. The invite form now
 * takes an optional name, and the person sets theirs when they first sign in:
 * on the page that sets their password, or from what the sign-in provider
 * says they are called.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp, type TestApp } from "./harness.test-data.ts";
import { setPassword } from "../auth/passwords.ts";
import { inviteMember, setMemberName } from "../auth/sessions.ts";
import { execute, queryOne, type DB } from "../db/db.ts";
import { nowIST } from "../core/dates.ts";

const GOOD = "seven pathayam granary evenings";
const SIGNED_OUT = { headers: { Cookie: "" } };
const nameOf = (db: DB, email: string) =>
  queryOne<{ name: string }>(db, `SELECT name FROM members WHERE email = ?`, email)?.name;

function household(): DB {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  setPassword(db, "m-ravi", "ravi's own long password");
  return db;
}

async function linkFor(app: TestApp, db: DB, email: string): Promise<string> {
  const id = queryOne<{ id: string }>(db, `SELECT id FROM members WHERE email = ?`, email)!.id;
  const page = await (await app.post(`/members/${id}/password-link`)).text();
  return /\/auth\/setup\/([A-Za-z0-9_-]{43})/.exec(page)![1]!;
}

describe("the invite form", () => {
  test("has an optional name, and the member is called by it", async () => {
    const db = household();
    const app = await startTestApp(db, { memberId: "m-ravi", config: { localLogin: true } });
    try {
      const settings = await (await app.get("/settings")).text();
      assert.match(settings, /<input id="invite-name" name="name"/);
      assert.doesNotMatch(/<input id="invite-name"[^>]*>/.exec(settings)![0], /required/);

      assert.equal((await app.post("/members/invite", { email: "arun@example.com", name: "  Arun   Menon " })).status, 303);
      assert.equal(nameOf(db, "arun@example.com"), "Arun Menon");

      // Left empty (and from an older form or a script that sends none): as before.
      await app.post("/members/invite", { email: "priya@example.com", name: "" });
      await app.post("/members/invite", { email: "leela@example.com" });
      assert.equal(nameOf(db, "priya@example.com"), "priya");
      assert.equal(nameOf(db, "leela@example.com"), "leela");

      // Asking again for somebody already here does not rename them.
      await app.post("/members/invite", { email: "arun@example.com", name: "Somebody Else" });
      assert.equal(nameOf(db, "arun@example.com"), "Arun Menon");

      const tooLong = await app.post("/members/invite", { email: "long@example.com", name: "x".repeat(81) });
      assert.equal(tooLong.status, 422);
      assert.equal(nameOf(db, "long@example.com"), undefined);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });
});

describe("setting a first password", () => {
  test("asks what to call them, and uses it from the first screen on", async () => {
    const db = household();
    const app = await startTestApp(db, { memberId: "m-ravi", config: { localLogin: true } });
    try {
      await app.post("/members/invite", { email: "arun@example.com" });
      const token = await linkFor(app, db, "arun@example.com");
      const page = await (await app.get(`/auth/setup/${token}`, SIGNED_OUT)).text();
      // Named after the address: the box is empty to type in, not pre-filled with "arun".
      assert.match(page, /<input id="setup-name" name="name"[^>]*value=""/);

      const res = await app.post(`/auth/setup/${token}`, { password: GOOD, confirm: GOOD, name: "Arun Menon" }, SIGNED_OUT);
      assert.equal(res.status, 303);
      assert.match(decodeURIComponent(res.headers.get("location") ?? ""), /You're signed in, Arun Menon\./);
      assert.equal(nameOf(db, "arun@example.com"), "Arun Menon");
      const settings = await (await app.get("/settings")).text();
      assert.match(settings, /<strong>Arun Menon<\/strong>/);
    } finally {
      await app.close();
    }
  });

  test("left empty keeps the name they have; a name the household gave is offered back", async () => {
    const db = household();
    const app = await startTestApp(db, { memberId: "m-ravi", config: { localLogin: true } });
    try {
      await app.post("/members/invite", { email: "priya@example.com", name: "Priya" });
      const token = await linkFor(app, db, "priya@example.com");
      const page = await (await app.get(`/auth/setup/${token}`, SIGNED_OUT)).text();
      assert.match(page, /<input id="setup-name" name="name"[^>]*value="Priya"/);
      const res = await app.post(`/auth/setup/${token}`, { password: GOOD, confirm: GOOD, name: "  " }, SIGNED_OUT);
      assert.equal(res.status, 303);
      assert.equal(nameOf(db, "priya@example.com"), "Priya");

      // An older page of the form, sending no name at all, still works.
      await app.post("/members/invite", { email: "leela@example.com" });
      const older = await linkFor(app, db, "leela@example.com");
      assert.equal((await app.post(`/auth/setup/${older}`, { password: GOOD, confirm: GOOD }, SIGNED_OUT)).status, 303);
      assert.equal(nameOf(db, "leela@example.com"), "leela");
    } finally {
      await app.close();
    }
  });

  test("a name that is refused leaves the link unspent", async () => {
    const db = household();
    const app = await startTestApp(db, { memberId: "m-ravi", config: { localLogin: true } });
    try {
      await app.post("/members/invite", { email: "arun@example.com" });
      const token = await linkFor(app, db, "arun@example.com");
      const refused = await app.post(`/auth/setup/${token}`, { password: GOOD, confirm: GOOD, name: "x".repeat(81) }, SIGNED_OUT);
      assert.equal(refused.status, 422);
      assert.equal(nameOf(db, "arun@example.com"), "arun");
      const again = await app.post(`/auth/setup/${token}`, { password: GOOD, confirm: GOOD, name: "Arun" }, SIGNED_OUT);
      assert.equal(again.status, 303);
      assert.equal(nameOf(db, "arun@example.com"), "Arun");
    } finally {
      await app.close();
    }
  });
});

describe("a first sign-in through Google", () => {
  const GOOGLE = { clientId: "cid", clientSecret: "sec" };
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const answering = (claims: Record<string, unknown>) => (async () => Response.json({
    id_token: `${b64({ alg: "none" })}.${b64({
      iss: "https://accounts.google.com", aud: "cid", exp: Math.floor(Date.now() / 1000) + 600,
      email_verified: true, ...claims,
    })}.sig`,
  })) as unknown as typeof fetch;

  async function signIn(app: TestApp): Promise<Response> {
    const start = await fetch(app.baseUrl + "/auth/google", { redirect: "manual" });
    const cookie = (start.headers.get("set-cookie") ?? "").split(";")[0]!;
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    return fetch(`${app.baseUrl}/auth/google/callback?state=${state}&code=x`, { redirect: "manual", headers: { cookie } });
  }

  test("takes the name Google gives for somebody still named after their address", async () => {
    const db = household();
    inviteMember(db, { memberId: "m-ravi", source: "ui" }, { email: "arun@example.com" });
    const app = await startTestApp(db, {
      memberId: null, config: { google: GOOGLE },
      fetchImpl: answering({ sub: "g-arun", email: "arun@example.com", name: "Arun Menon" }),
    });
    try {
      assert.equal((await signIn(app)).status, 303);
      assert.equal(nameOf(db, "arun@example.com"), "Arun Menon");
    } finally {
      await app.close();
    }
  });

  test("leaves a name the household typed, and anybody who has signed in before", async () => {
    const db = household();
    inviteMember(db, { memberId: "m-ravi", source: "ui" }, { email: "priya@example.com", name: "Priya" });
    inviteMember(db, { memberId: "m-ravi", source: "ui" }, { email: "leela@example.com" });
    execute(db, `UPDATE members SET last_seen_at = ? WHERE email = 'leela@example.com'`, nowIST());
    for (const [email, was] of [["priya@example.com", "Priya"], ["leela@example.com", "leela"]] as const) {
      const app = await startTestApp(db, {
        memberId: null, config: { google: GOOGLE },
        fetchImpl: answering({ sub: `g-${was}`, email, name: "A Different Name" }),
      });
      try {
        assert.equal((await signIn(app)).status, 303);
        assert.equal(nameOf(db, email), was);
      } finally {
        await app.close();
      }
    }
  });
});

describe("setMemberName", () => {
  test("renames a personal budget still called by the old name, and records it", () => {
    const db = household();
    const arun = inviteMember(db, { memberId: "m-ravi", source: "ui" }, { email: "arun@example.com" });
    const hid = queryOne<{ id: string }>(db, `SELECT id FROM budgets WHERE kind = 'household'`)?.id;
    assert.ok(hid);
    execute(db, `INSERT INTO budgets (id, kind, member_id, name, created_at) VALUES ('b-own', 'personal', ?, 'arun', ?)`, arun.id, nowIST());
    const renamed = setMemberName(db, { memberId: arun.id, source: "ui" }, arun.id, " Arun  Menon ");
    assert.equal(renamed.name, "Arun Menon");
    assert.equal(queryOne<{ name: string }>(db, `SELECT name FROM budgets WHERE id = 'b-own'`)!.name, "Arun Menon");
    assert.equal(
      queryOne<{ summary: string }>(db, `SELECT summary FROM events WHERE entity = 'member' AND action = 'rename'`)!.summary,
      "arun is now called Arun Menon",
    );
    assert.throws(() => setMemberName(db, { memberId: arun.id, source: "ui" }, arun.id, "   "), /Type a name/);
  });
});
