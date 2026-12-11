/**
 * IMPORT-SND-16/17 · Routing and duplicate handling for the newly read alerts:
 * a three-digit ICICI mask finds its account, an ambiguous one is left alone,
 * and an alert read from Gmail and its statement line stay one transaction.
 *
 * Fictional rows throughout.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, queryAll, type DB } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { saveConnection } from "./connection.ts";
import { fetchGmail } from "./fetch.ts";
import { approveStaged, ingest, listStaged } from "../import/pipeline.ts";
import { parseStatement } from "../import/csv.ts";

const RAVI = "m-ravi";
const actor: Actor = { memberId: RAVI, source: "ui" };

function setup(): DB {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  db.prepare("INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)")
    .run(RAVI, "ravi@example.com", "Ravi", nowIST());
  saveConnection(db, actor, { email: "ravi@example.com", refreshToken: "rt", scope: "gmail.readonly" });
  return db;
}

function fakeGoogle(messages: Record<string, { from: string; subject: string; body: string }>) {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.includes("oauth2.googleapis.com/token")) return json({ access_token: "at", expires_in: 3600 });
    if (url.includes("/messages?")) return json({ messages: Object.keys(messages).map((id) => ({ id })) });
    const get = /\/messages\/([^/?]+)\?/.exec(url);
    if (get) {
      const msg = messages[get[1]!]!;
      return json({
        id: get[1], internalDate: "1796000000000",
        payload: {
          mimeType: "multipart/alternative",
          headers: [{ name: "From", value: msg.from }, { name: "Subject", value: msg.subject }],
          parts: [{ mimeType: "text/plain", body: { data: Buffer.from(msg.body, "utf8").toString("base64url") } }],
        },
      });
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
}

const ICICI_CREDIT = {
  from: "customernotification@icici.bank.in",
  subject: "Transaction alert for your ICICI Bank account",
  body: "Dear Customer, Your ICICI Bank Account XX000 has been credited with INR 1,200.00 on 02-Dec-26. Info: UPI/400111222333/ZZ FRIEND.",
};

describe("IMPORT-SND-16 · a three-digit account mask", () => {
  test("finds the one account whose last four end in it", async () => {
    const db = setup();
    const icici = createAccount(db, actor, {
      name: "ZZ ICICI Savings", kind: "budget", subtype: "savings", openingDate: "2026-08-01", last4: "7000",
    });
    createAccount(db, actor, {
      name: "ZZ Other Savings", kind: "budget", subtype: "savings", openingDate: "2026-08-01", last4: "7001",
    });
    const result = await fetchGmail(db, actor, {
      clientId: "id", clientSecret: "secret", fetchImpl: fakeGoogle({ m1: ICICI_CREDIT }),
    });
    assert.equal(result.alerts.staged, 1);
    const staged = queryAll<{ account_id: string; amount: number }>(db, `SELECT account_id, amount FROM staged_transactions`);
    assert.equal(staged[0]!.account_id, icici.id);
    assert.equal(staged[0]!.amount, rupees(1200));
    db.close();
  });

  test("two accounts ending in it leave the alert alone, with a note", async () => {
    const db = setup();
    for (const last4 of ["7000", "8000"]) {
      createAccount(db, actor, { name: `ZZ ${last4}`, kind: "budget", subtype: "savings", openingDate: "2026-08-01", last4 });
    }
    const result = await fetchGmail(db, actor, {
      clientId: "id", clientSecret: "secret", fetchImpl: fakeGoogle({ m1: ICICI_CREDIT }),
    });
    assert.equal(result.alerts.staged, 0);
    assert.equal(result.alerts.unmatched, 1);
    assert.ok(result.notes.some((n) => /More than one of your accounts ends in 000/.test(n)));
    db.close();
  });
});

describe("IMPORT-SND-17 · an alert and its statement line are one transaction", () => {
  test("a Kotak alert read by the generic reader and its statement line stay one transaction", async () => {
    const db = setup();
    const kotak = createAccount(db, actor, {
      name: "ZZ Kotak Savings", kind: "budget", subtype: "savings", openingDate: "2026-08-01", last4: "1234",
    });
    const food = createCategory(db, actor, { groupId: createGroup(db, actor, "ZZ").id, name: "ZZ Food" }).id;

    await fetchGmail(db, actor, {
      clientId: "id", clientSecret: "secret",
      fetchImpl: fakeGoogle({
        m1: {
          from: "alerts@zz.kotak.bank.in", subject: "Transaction alert",
          body: "Dear Customer, Rs. 450.00 has been debited from your account XX1234 on 04-12-2026 towards UPI/ZZ CAFE/400111222333.",
        },
      }),
    });
    const alertRow = listStaged(db).find((r) => r.account_id === kotak.id)!;
    assert.ok(alertRow, "the alert is staged against the account");
    const alertTx = approveStaged(db, actor, alertRow.id, { categoryId: food });

    const { result } = parseStatement("Date,Narration,Amount\n05-12-2026,UPI-ZZ CAFE-zzcafe@okicici-400111222333,-450.00");
    const out = ingest(db, actor, {
      accountId: kotak.id, source: "csv", adapter: "csv", fileName: "zz.csv",
      records: result.records, errors: result.errors, rowsRead: result.rowsRead,
    });
    // The UPI reference the alert carried ties the two together: the line is
    // matched to the alert's transaction rather than staged as a second spend.
    assert.deepEqual(out.outcomes, ["matched"]);
    assert.equal(out.staged, 0);
    assert.equal(listStaged(db).length, 0);
    assert.ok(alertTx);
    const live = queryAll<{ n: number }>(db,
      `SELECT COUNT(*) AS n FROM transactions WHERE deleted_at IS NULL AND amount = ?`, -rupees(450));
    assert.equal(live[0]!.n, 1, "one transaction in the ledger");
    db.close();
  });
});

describe("IMPORT-SND-18 · a wallet alert finds the wallet by name", () => {
  test("Amazon Pay balance spend lands on the account named for it", async () => {
    const db = setup();
    const wallet = createAccount(db, actor, {
      name: "ZZ Amazon Pay balance", kind: "budget", subtype: "wallet", openingDate: "2026-08-01",
    });
    createAccount(db, actor, { name: "ZZ Savings", kind: "budget", subtype: "savings", openingDate: "2026-08-01", last4: "1234" });
    const result = await fetchGmail(db, actor, {
      clientId: "id", clientSecret: "secret",
      fetchImpl: fakeGoogle({
        m1: {
          from: "no-reply@amazonpay.in", subject: "Rs 199.00 was paid on Amazon.in",
          body: "Hi Ravi,\nThanks for using Amazon Pay Balance. Your payment was successful.",
        },
      }),
    });
    assert.equal(result.alerts.staged, 1);
    const staged = queryAll<{ account_id: string; amount: number }>(db, `SELECT account_id, amount FROM staged_transactions`);
    assert.equal(staged[0]!.account_id, wallet.id);
    assert.equal(staged[0]!.amount, -rupees(199));
    db.close();
  });

  test("with no such account the alert is left alone with a note", async () => {
    const db = setup();
    const result = await fetchGmail(db, actor, {
      clientId: "id", clientSecret: "secret",
      fetchImpl: fakeGoogle({
        m1: { from: "no-reply@amazonpay.in", subject: "Your cashback of ₹50.00 is here!", body: "Here's ₹50.00 cashback!" },
      }),
    });
    assert.equal(result.alerts.staged, 0);
    assert.equal(result.alerts.unmatched, 1);
    db.close();
  });
});
