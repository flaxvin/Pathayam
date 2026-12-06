/**
 * CUR-6 · A transfer between two accounts in one currency moves one figure.
 * createTransfer took a second (`fromAmount`) whatever the currencies, so a
 * caller could have ₹1,228 leave one rupee account and ₹1,436 arrive in the
 * other, and the budget was out by ₹208 in every month after. The transfer
 * form never sends it; the domain now refuses it for any caller.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, identityProblems, RAVI } from "../engine/identity.test-data.ts";
import { createAccount } from "./accounts.ts";
import { createTransfer } from "./transactions.ts";
import { queryOne } from "../db/db.ts";

const actor = { memberId: RAVI, source: "ui" as const };

test("a second amount that differs is refused between two accounts in one currency", () => {
  const db = freshHousehold();
  const open = { kind: "budget" as const, subtype: "savings" as const, openingDate: "2026-11-01" as const };
  const one = createAccount(db, actor, { ...open, name: "Fictional bank", openingBalance: 50_000_00 });
  const two = createAccount(db, actor, { ...open, name: "Fictional second bank" });
  assert.throws(
    () => createTransfer(db, actor, { fromAccountId: one.id, toAccountId: two.id, amount: 1_436_00, fromAmount: 1_228_00, date: "2026-11-10" }),
    /are both in INR, so what leaves one is what arrives in the other/,
  );
  assert.equal(queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM transactions`)!.n, 0);
  // The same figure twice is the same transfer, and still goes through.
  const [out, back] = createTransfer(db, actor, {
    fromAccountId: one.id, toAccountId: two.id, amount: 1_436_00, fromAmount: 1_436_00, date: "2026-11-10",
  });
  assert.equal(out.amount, -1_436_00);
  assert.equal(back.amount, 1_436_00);
  assert.deepEqual(identityProblems(db, "2026-12"), []);
});
