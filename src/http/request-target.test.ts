/**
 * OPS-8 · The request target is a path on this server, whatever it looks like.
 *
 * Sent over a raw socket, because fetch and every browser tidy the target
 * before it leaves: these are what a script or a scanner sends.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { freshDb, seedMember, startTestApp, type TestApp } from "../web/harness.test-data.ts";

function raw(app: TestApp, target: string, headers: string[] = []): Promise<{ status: number; head: string; body: string }> {
  const { port } = new URL(app.baseUrl);
  return new Promise((ok, fail) => {
    const socket = connect(Number(port), "127.0.0.1", () => {
      socket.write([`GET ${target} HTTP/1.1`, `Host: 127.0.0.1:${port}`, "Connection: close", ...headers, "", ""].join("\r\n"));
    });
    let text = "";
    socket.on("data", (chunk) => { text += chunk.toString(); });
    socket.on("error", fail);
    socket.on("close", () => {
      const [head = "", ...rest] = text.split("\r\n\r\n");
      ok({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(head)?.[1] ?? 0), head, body: rest.join("\r\n\r\n") });
    });
  });
}

test("OPS-8 · a target of slashes alone is the front page's answer, not a bare 500", async () => {
  const db = freshDb();
  seedMember(db);
  const app = await startTestApp(db, { memberId: null });
  try {
    const plain = await raw(app, "/");
    for (const target of ["//", "///", "/\\", "//?x=1"]) {
      const res = await raw(app, target);
      assert.equal(res.status, plain.status, `${target} answers as / does`);
      assert.notEqual(res.status, 500);
      assert.match(res.head, /content-security-policy/i, "with the usual headers");
      assert.doesNotMatch(res.body, /^Something went wrong\.$/);
    }
    assert.deepEqual(app.failures, []);
  } finally { await app.close(); }
});

test("OPS-8 · //name/path is the path /name/path, never a host and a path", async () => {
  const db = freshDb();
  seedMember(db);
  const app = await startTestApp(db, { memberId: null });
  try {
    const signin = await raw(app, "/signin");
    assert.equal(signin.status, 200);
    const honest = await raw(app, "/evil.example/signin");
    assert.notEqual(honest.status, 200);
    // Read as a host, these served /signin (and //tokens served the front page).
    for (const target of ["//evil.example/signin", "/\\evil.example/signin", "///evil.example/signin"]) {
      const res = await raw(app, target);
      assert.equal(res.status, honest.status, `${target} answers as /evil.example/signin does`);
      assert.doesNotMatch(res.body, /name="password"|action="\/auth\//, "and is not the sign-in page");
    }
    // A doubled slash before a real route is that route, as a doubled slash anywhere is.
    assert.equal((await raw(app, "//signin")).status, 200);
    assert.equal((await raw(app, "//healthz")).status, 200);
    assert.equal((await raw(app, "/assets//nothing")).status, (await raw(app, "/assets/nothing")).status);
    assert.deepEqual(app.failures, []);
  } finally { await app.close(); }
});

test("OPS-8 · a target that cannot be read at all is a 400 with the usual page, in JSON for a script", async () => {
  const db = freshDb();
  seedMember(db);
  const app = await startTestApp(db, { memberId: null });
  try {
    const res = await raw(app, "http://[/");
    assert.equal(res.status, 400);
    assert.match(res.head, /content-security-policy/i);
    assert.match(res.body, /That address cannot be read\./);
    const json = await raw(app, "http://[/", ["Accept: application/json"]);
    assert.equal(json.status, 400);
    assert.match(json.body, /"error":"That address cannot be read\."/);
    assert.deepEqual(app.failures, [], "a deliberate refusal, not a fault");
  } finally { await app.close(); }
});
