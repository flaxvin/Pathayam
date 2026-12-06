/**
 * CUR-5 · Undoing the envelope two budgets share, while something still uses
 * it, was refused with "there is card payments between the two budgets that
 * needs it". The sentence now reads the same for one reason or two.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { createAccount } from "./accounts.ts";
import { createTransaction } from "./transactions.ts";
import { ensurePersonalBudget } from "./budgets.ts";
import { createGroup, createCategory, startPersonalBudget } from "./budget.ts";
import { ensureCommitmentEnvelope } from "./commitments.ts";
import { queryEvents, undoEvent } from "../core/events.ts";

const actor = { memberId: RAVI, source: "ui" as const };

test("the refusal to remove a shared envelope that is still in use is a plain sentence", () => {
  const db = freshHousehold();
  const ravi = ensurePersonalBudget(db, RAVI, "Ravi").id;
  startPersonalBudget(db, actor, ravi);
  const envelope = ensureCommitmentEnvelope(db, actor, ravi);
  const group = createGroup(db, actor, "Mine", "normal", ravi);
  const fun = createCategory(db, actor, { groupId: group.id, name: "Fun" });
  const joint = createAccount(db, actor, {
    name: "Fictional joint account", kind: "budget", subtype: "savings",
    openingBalance: 1_00_000_00, openingDate: "2026-11-01",
  });
  createTransaction(db, actor, { accountId: joint.id, amount: -500_00, date: "2026-11-10", categoryId: fun.id });

  const created = queryEvents(db, { entity: "category", entityId: envelope.id }).find((e) => e.action === "create")!;
  let said = "";
  try {
    const result = undoEvent(db, created.id, actor, { force: true });
    said = result.reason ?? "";
  } catch (err) {
    said = (err as Error).message;
  }
  assert.match(said, /owe each other, and is still needed by spending filed across the two budgets\. Removing it/);
  assert.doesNotMatch(said, /there is|that needs it/);
});
