/**
 * UI-92 · A PDF upload that is refused keeps the account that was picked.
 *
 * A statement for the second account in the list, with a wrong password typed:
 * the form came back with "Which account?" on the first account. The file has
 * to be chosen again anyway (a browser does not keep it), so the next try,
 * with the right password, staged the statement on the wrong account unless
 * the reader noticed. Only the card-digits prompt (IMP-19) kept the choice.
 *
 * Synthetic statement and password (src/import/statements.test-data.ts).
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { createAccount } from "../domain/accounts.ts";
import { STATEMENTS } from "../import/statements.test-data.ts";
import { freshDb, seedMember, startTestApp, type TestApp } from "./harness.test-data.ts";

const RAVI = "m-ravi";
const ravi: Actor = { memberId: RAVI, source: "ui" };

async function upload(app: TestApp, accountId: string, pdf: Uint8Array, password: string): Promise<Response> {
  const form = new FormData();
  form.set("account_id", accountId);
  form.set("statement", new Blob([pdf], { type: "application/pdf" }), "statement.pdf");
  form.set("password", password);
  return app.get("/import/pdf", { method: "POST", body: form, headers: { Origin: app.baseUrl } });
}

describe("UI-92 · a refused PDF upload comes back on the account that was picked", () => {
  test("a wrong password keeps the second account selected, under the name the other form uses", async () => {
    const db = freshDb();
    seedMember(db, RAVI, "Ravi");
    const first = createAccount(db, ravi, { name: "Fictional First Savings", kind: "budget", subtype: "savings", openingDate: "2026-08-01" }).id;
    const second = createAccount(db, ravi, {
      name: "Fictional Second Savings", nickname: "Joint account", kind: "budget", subtype: "savings", openingDate: "2026-08-01",
    }).id;
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      const res = await upload(app, second, STATEMENTS.hdfcEncrypted, "not-the-password");
      const body = await res.text();
      assert.match(body, /That password did not open the statement\./);
      assert.doesNotMatch(body, /needs a password/);
      assert.match(body, new RegExp(`<option value="${second}"\\s+selected`));
      assert.doesNotMatch(body, new RegExp(`<option value="${first}"\\s+selected`));
      // The PDF form names an account as the CSV form does: by its nickname where it has one.
      assert.match(body, new RegExp(`<option value="${second}"\\s+selected>Joint account</option>`));

      // A fresh visit selects nothing in particular.
      const fresh = await (await app.get("/import")).text();
      assert.doesNotMatch(fresh, new RegExp(`id="pdf-account"[^]*?<option value="${second}"\\s+selected`));
    } finally { await app.close(); }
  });

  test("a locked statement sent with no password still says it needs one", async () => {
    const db = freshDb();
    seedMember(db, RAVI, "Ravi");
    const account = createAccount(db, ravi, { name: "Fictional First Savings", kind: "budget", subtype: "savings", openingDate: "2026-08-01" }).id;
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      const body = await (await upload(app, account, STATEMENTS.hdfcEncrypted, "")).text();
      assert.match(body, /needs a password/);
      assert.doesNotMatch(body, /did not open the statement/);
    } finally { await app.close(); }
  });
});
