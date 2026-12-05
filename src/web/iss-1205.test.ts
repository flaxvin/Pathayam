/**
 * Fixes from the 05-12-2026 check of an outside issue list (ISS-01..ISS-11).
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { saveConnection } from "../gmail/connection.ts";
import { renderRateReset } from "./pages/loans.ts";
import { createAccount } from "../domain/accounts.ts";

const GOOGLE = { clientId: "cid", clientSecret: "sec" };

describe("ISS-01 · the loan rate page's preview", () => {
  test("the preview button is a GET inside the POST form, so the script must honour it", () => {
    const page = String(renderRateReset({
      loan: { id: "loan-1" } as never,
      effectiveFrom: "2026-12-05",
      keep: "tenure",
      options: {
        newRatePct: 9, oldRatePct: 9,
        keepEmi: { emi: 1000, months: 10, monthsDelta: 0 },
        keepTenure: { emi: 1000, months: 10, emiDelta: 0 },
      } as never,
    }));
    assert.match(page, /<form method="post" action="\/loans\/loan-1\/rate">/);
    assert.match(page, /type="submit" formmethod="get">Work out what it does/);
  });
});

describe("ISS-03 · token forms are not retried", () => {
  for (const path of ["/tokens", "/tokens/ai"]) {
    test(`${path} posts without the script's retry`, async () => {
      const db = freshDb();
      seedMember(db, "m-ravi", "Ravi");
      const app = await startTestApp(db, { memberId: "m-ravi" });
      try {
        const res = await app.get(path);
        assert.equal(res.status, 200);
        const form = new RegExp(`<form method="post" action="${path}" data-no-retry="true">`);
        assert.match(await res.text(), form);
      } finally { await app.close(); }
    });
  }
});

describe("ISS-04 · Gmail's API refusing is not a server fault", () => {
  for (const [status, said] of [[403, /refused access/], [429, /limiting requests/], [404, /refused the request \(404\)/]] as const) {
    test(`Gmail answering ${status} is a 400 with a sentence, not a 500`, async () => {
      const db = freshDb();
      seedMember(db, "m-ravi", "Ravi");
      saveConnection(db, { memberId: "m-ravi", source: "ui" }, {
        email: "m-ravi@example.com", refreshToken: "rt", scope: "gmail.readonly",
      });
      const impl = (async (url: string | URL | Request) => {
        if (String(url).includes("oauth2")) return Response.json({ access_token: "at", expires_in: 3600 });
        return new Response('{"error":{"code":1}}', { status });
      }) as typeof fetch;
      const app = await startTestApp(db, { memberId: "m-ravi", config: { google: GOOGLE }, fetchImpl: impl });
      try {
        const res = await app.post("/gmail/fetch", {});
        assert.equal(res.status, 400);
        assert.match(await res.text(), said);
        assert.deepEqual(app.failures, []);
      } finally { await app.close(); }
    });
  }
});

describe("ISS-11 · small polish", () => {
  test("cancelling Google's consent screen says Gmail was not connected", async () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    const app = await startTestApp(db, { memberId: "m-ravi", config: { google: GOOGLE } });
    try {
      const start = await app.get("/gmail/connect");
      const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
      const res = await app.get(`/gmail/callback?state=${state}&error=access_denied`);
      assert.equal(res.status, 303);
      const location = res.headers.get("location")!;
      assert.match(decodeURIComponent(location), /Gmail was not connected/);
      assert.match(location, /#gmail$/);
    } finally { await app.close(); }
  });

  test("an empty statement file is named as empty, not asked for again", async () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    const app = await startTestApp(db, { memberId: "m-ravi" });
    try {
      const bank = createAccount(db, { memberId: "m-ravi", source: "ui" }, {
        name: "Bank", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: 0,
      }).id;
      const b = "----iss1205";
      const body = [
        `--${b}`, `Content-Disposition: form-data; name="account_id"`, "", bank,
        `--${b}`, `Content-Disposition: form-data; name="statement"; filename="hdfc-nov.pdf"`,
        "Content-Type: application/pdf", "", "",
        `--${b}--`, "",
      ].join("\r\n");
      const res = await app.post("/import/pdf", {}, {
        body, headers: { "Content-Type": `multipart/form-data; boundary=${b}` },
      });
      const text = await res.text();
      assert.match(text, /hdfc-nov\.pdf is empty \(0 bytes\)/);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });
});
