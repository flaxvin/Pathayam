/**
 * OPS-3 · A member who is removed, or made view-only, keeps no Gmail access
 * here: their connection (a refresh token for their mailbox) and their own
 * Google keys are deleted, Google is asked to forget the grant, and Activity
 * says so. The household's shared keys, which others connect with, stay.
 *
 * Google is a stub throughout: no test here touches the network.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { deriveSecretsKey } from "../gmail/secrets.ts";
import { saveClient, clientView, HOUSEHOLD } from "../gmail/clients.ts";
import { saveConnection, getConnection } from "../gmail/connection.ts";
import { revokeToken } from "../gmail/oauth.ts";
import { removeMember, setMemberRole } from "../auth/sessions.ts";
import { eraseMember } from "../privacy/erasure.ts";
import { queryAll, queryOne } from "../db/db.ts";
import { freshDb, seedMember, startTestApp, testConfig } from "./harness.test-data.ts";

const KEY = deriveSecretsKey("k".repeat(40));
const RAVI = "m-ravi";
const VANI = "m-vani";
const PRIYA = "m-priya";
const REFRESH = "1//refresh-token-for-vani-mailbox";
const VANI_KEYS = { clientId: "111-vani.apps.googleusercontent.com", clientSecret: "GOCSPX-vani-secret-value" };
const HOME_KEYS = { clientId: "222-home.apps.googleusercontent.com", clientSecret: "GOCSPX-home-secret-value" };
const REVOKE = "https://oauth2.googleapis.com/revoke";

const overrides = { secretsKey: KEY, features: { gmailByo: true } };

/** Ravi and Priya stay; Vani has a mailbox connected under her own keys, and saved the household's. */
function household() {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  seedMember(db, VANI, "Vani");
  seedMember(db, PRIYA, "Priya");
  const config = testConfig(overrides);
  const vani = { memberId: VANI, source: "ui" as const };
  saveClient(db, config, vani, { scope: "member", ...VANI_KEYS });
  saveClient(db, config, vani, { scope: "household", ...HOME_KEYS });
  saveConnection(db, vani, {
    email: "vani.personal@gmail.example", refreshToken: REFRESH, scope: "gmail.readonly", clientId: VANI_KEYS.clientId,
  }, KEY);
  // Priya connected with the household's keys: hers must survive Vani leaving.
  saveConnection(db, { memberId: PRIYA, source: "ui" }, {
    email: "priya@gmail.example", refreshToken: "1//priya", scope: "gmail.readonly", clientId: HOME_KEYS.clientId,
  }, KEY);
  return db;
}

interface Call { url: string; body: string; signal: AbortSignal | null }

function google(answer: (call: Call) => Promise<Response> | Response = () => new Response("{}", { status: 200 })) {
  const calls: Call[] = [];
  const fetchImpl = ((url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), body: String(init?.body ?? ""), signal: init?.signal ?? null };
    calls.push(call);
    return Promise.resolve().then(() => answer(call));
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const ownKeys = (db: ReturnType<typeof freshDb>, owner: string) =>
  queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM gmail_clients WHERE owner = ?`, owner)!.n;
const gmailEvents = (db: ReturnType<typeof freshDb>) =>
  queryAll<{ summary: string; before_json: string | null; after_json: string | null; action: string }>(
    db, `SELECT summary, before_json, after_json, action FROM events WHERE entity = 'gmail' AND entity_id = ? ORDER BY rowid`, VANI,
  );
const settle = () => new Promise((ok) => setTimeout(ok, 30));

function assertGone(db: ReturnType<typeof freshDb>) {
  assert.equal(getConnection(db, VANI), null, "her refresh token is deleted");
  assert.equal(ownKeys(db, VANI), 0, "her own Google keys are deleted");
  assert.equal(ownKeys(db, HOUSEHOLD), 1, "the household's keys stay");
  assert.equal(clientView(db, HOUSEHOLD)?.clientId, HOME_KEYS.clientId);
  assert.ok(getConnection(db, PRIYA), "another member's connection stays");
  const lines = gmailEvents(db).map((e) => e.summary);
  assert.ok(lines.includes("Disconnected Vani's Gmail and deleted its stored access"), lines.join(" | "));
  assert.ok(lines.includes("Deleted Vani's own Google keys for Gmail"), lines.join(" | "));
  const everything = JSON.stringify(queryAll(db, `SELECT * FROM events`));
  assert.ok(!everything.includes(REFRESH), "the token is in no event");
  assert.ok(!everything.includes(VANI_KEYS.clientSecret), "the secret is in no event");
}

describe("OPS-3 · removal and demotion end a member's Gmail access", () => {
  test("removing a member deletes their connection and own keys, and asks Google to forget the grant", async () => {
    const db = household();
    const { calls, fetchImpl } = google();
    const app = await startTestApp(db, { memberId: RAVI, config: overrides, fetchImpl });
    try {
      const res = await app.post(`/members/${VANI}/remove`);
      assert.equal(res.status, 303);
      assertGone(db);
      await settle();
      assert.equal(calls.length, 1);
      assert.equal(calls[0]!.url, REVOKE);
      assert.equal(new URLSearchParams(calls[0]!.body).get("token"), REFRESH);
      assert.ok(calls[0]!.signal, "the call to Google has a time limit");
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test("making a member view-only does the same, and they stay in the household", async () => {
    const db = household();
    const { calls, fetchImpl } = google();
    const app = await startTestApp(db, { memberId: RAVI, config: overrides, fetchImpl });
    try {
      const res = await app.post(`/members/${VANI}/role`, { role: "viewer" });
      assert.equal(res.status, 303);
      assertGone(db);
      await settle();
      assert.equal(calls.length, 1);
      assert.equal(new URLSearchParams(calls[0]!.body).get("token"), REFRESH);
      assert.equal(queryOne<{ role: string }>(db, `SELECT role FROM members WHERE id = ?`, VANI)!.role, "viewer");
      // Letting them change things again brings nothing back.
      assert.equal((await app.post(`/members/${VANI}/role`, { role: "member" })).status, 303);
      assert.equal(getConnection(db, VANI), null);
      assert.equal(calls.length, 1);
    } finally { await app.close(); }
  });

  test("Google unreachable: the removal still happens at once, and the log names no token", async () => {
    const db = household();
    const { calls, fetchImpl } = google(() => { throw Object.assign(new TypeError(`fetch failed for token=${REFRESH}`), { cause: { code: "ENOTFOUND" } }); });
    const logged: Record<string, unknown>[] = [];
    const app = await startTestApp(db, { memberId: RAVI, config: overrides, fetchImpl, log: (l) => logged.push(l) });
    try {
      const res = await app.post(`/members/${VANI}/remove`);
      assert.equal(res.status, 303);
      assertGone(db);
      assert.ok(queryOne<{ removed_at: string | null }>(db, `SELECT removed_at FROM members WHERE id = ?`, VANI)!.removed_at);
      await settle();
      assert.equal(calls.length, 1);
      assert.equal(logged.length, 1);
      assert.equal(logged[0]!.msg, "gmail revoke at Google failed");
      assert.equal(logged[0]!.member, VANI);
      assert.equal(logged[0]!.reason, "TypeError ENOTFOUND");
      assert.ok(!JSON.stringify(logged).includes(REFRESH));
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test("Google never answering does not hold the removal", async () => {
    const db = household();
    const { calls, fetchImpl } = google(() => new Promise<Response>(() => { /* never */ }));
    const app = await startTestApp(db, { memberId: RAVI, config: overrides, fetchImpl });
    try {
      const started = Date.now();
      const res = await app.post(`/members/${VANI}/remove`);
      assert.equal(res.status, 303);
      assert.ok(Date.now() - started < 2000, "answered without waiting on Google");
      assertGone(db);
      assert.equal(calls.length, 1);
    } finally { await app.close(); }
  });

  test("a stalled revoke is given up on after its time limit, and says so", async () => {
    const reasons: string[] = [];
    const stalled = ((_url: string, init?: RequestInit) => new Promise<Response>((_ok, fail) => {
      init!.signal!.addEventListener("abort", () => fail(init!.signal!.reason));
    })) as typeof fetch;
    await revokeToken(REFRESH, stalled, { timeoutMs: 40, onFailure: (r) => reasons.push(r) });
    assert.equal(reasons.length, 1);
    assert.match(reasons[0]!, /^TimeoutError/);
    // Already gone at Google (400) is the aim, not a failure; a 503 is one.
    await revokeToken(REFRESH, (async () => new Response("{}", { status: 400 })) as typeof fetch, { onFailure: (r) => reasons.push(r) });
    assert.equal(reasons.length, 1);
    await revokeToken(REFRESH, (async () => new Response("{}", { status: 503 })) as typeof fetch, { onFailure: (r) => reasons.push(r) });
    assert.equal(reasons[1], "status 503");
  });

  test("a token that cannot be opened here is still deleted, with nothing sent to Google", async () => {
    const db = household();
    const { calls, fetchImpl } = google();
    // The server's key has changed since the mailbox was connected.
    const app = await startTestApp(db, {
      memberId: RAVI, config: { ...overrides, secretsKey: deriveSecretsKey("z".repeat(40)) }, fetchImpl,
    });
    try {
      assert.equal((await app.post(`/members/${VANI}/remove`)).status, 303);
      assert.equal(getConnection(db, VANI), null);
      assert.equal(ownKeys(db, VANI), 0);
      await settle();
      assert.equal(calls.length, 0);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test("a member with no Gmail leaves no Gmail line in Activity", () => {
    const db = household();
    const before = queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM events WHERE entity = 'gmail'`)!.n;
    removeMember(db, { memberId: PRIYA, source: "ui" }, RAVI);
    assert.equal(queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM events WHERE entity = 'gmail'`)!.n, before);
  });

  test("called without the route (a script, the erasure job) the rows still go", () => {
    const db = household();
    const seen: string[] = [];
    setMemberRole(db, { memberId: RAVI, source: "ui" }, VANI, "viewer", { gmailDropped: (c) => seen.push(c.member_id) });
    assert.deepEqual(seen, [VANI]);
    assertGone(db);
    const again = household();
    removeMember(again, { memberId: RAVI, source: "ui" }, VANI);
    assertGone(again);
  });

  test("an erasure afterwards leaves the member's name in no Gmail line", () => {
    const db = household();
    assert.equal(eraseMember(db, VANI, null), null);
    const lines = gmailEvents(db).map((e) => e.summary);
    assert.ok(lines.length > 0);
    for (const line of lines) assert.ok(!line.includes("Vani"), line);
    assert.ok(lines.includes("Disconnected Former member's Gmail and deleted its stored access"), lines.join(" | "));
  });
});
