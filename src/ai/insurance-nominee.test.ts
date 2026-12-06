/**
 * SEC (td 06-12) · A policy's nominee reaches an AI app as initials only.
 *
 * FAMILY-1 masked nominees in the `family_handbook` tool: a nominee is often
 * somebody outside the app, and the AI needs only to know one is recorded. The
 * same policy's nominee still went out in full from the `insurance` tool and
 * inside `snapshot`, so the handbook's mask hid nothing an AI app could not
 * read one call away.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rupees, type Paise } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import { createPolicy } from "../domain/insurance.ts";
import { aiInsurance, aiSnapshot, aiHandbook } from "./analysis.ts";
import { buildTools } from "./tools.ts";

const RAVI = "m-ravi";
const ravi: Actor = { memberId: RAVI, source: "ui" };

test("the insurance tool and the snapshot carry a policy's nominee as initials, as the handbook does", async () => {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  createPolicy(db, ravi, {
    insurer: "Fictional Life", kind: "term-life", premium: rupees(18_000) as Paise, frequency: "yearly",
    holderMemberId: RAVI, nominee: "Zubeida Varghese",
  });

  const insurance = aiInsurance(db, RAVI);
  assert.ok(!("enabled" in insurance));
  assert.equal(insurance.policies[0]!.nominee, "Z••• V•••");

  const tool = buildTools(db, RAVI, {}).find((t) => t.name === "insurance")!;
  const fromTool = JSON.stringify(await tool.run({}));
  const snapshot = JSON.stringify(aiSnapshot(db, RAVI));
  const handbook = JSON.stringify(aiHandbook(db, RAVI));
  for (const [what, text] of [["insurance tool", fromTool], ["snapshot", snapshot], ["family_handbook", handbook]] as const) {
    assert.ok(!text.includes("Zubeida"), `${what} names the nominee`);
    assert.ok(!text.includes("Varghese"), `${what} names the nominee`);
  }
  assert.ok(fromTool.includes("Z••• V•••"), "the tool still says a nominee is recorded");
  db.close();
});
