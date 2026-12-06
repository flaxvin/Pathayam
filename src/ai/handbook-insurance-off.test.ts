/**
 * OPS (td 06-12 b) · With the insurance module off, an AI app is not handed
 * the policy register through the family handbook.
 *
 * PLAN-1 hides the `insurance` tool and answers `{ enabled: false }` inside
 * `snapshot` when FEATURE_INSURANCE is off, and the /handbook page leaves the
 * policies out. The `family_handbook` tool ignored the setting, so every
 * policy's insurer, cover and holder still went out one call away, and the
 * snapshot's handbook counts still counted them.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rupees, type Paise } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import { createPolicy } from "../domain/insurance.ts";
import { aiSnapshot } from "./analysis.ts";
import { buildTools } from "./tools.ts";
import { ALL_FEATURES_ON } from "../features.ts";

const RAVI = "m-ravi";
const ravi: Actor = { memberId: RAVI, source: "ui" };

test("family_handbook leaves the policies out when the insurance module is off", async () => {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  createPolicy(db, ravi, {
    insurer: "Fictional Life", kind: "term-life", premium: rupees(18_000) as Paise, frequency: "yearly",
    holderMemberId: RAVI,
  });

  const run = async (insurance: boolean) => {
    const features = { ...ALL_FEATURES_ON, insurance };
    const tool = buildTools(db, RAVI, { features }).find((t) => t.name === "family_handbook")!;
    return {
      tool: JSON.stringify(await tool.run({})),
      snapshot: aiSnapshot(db, RAVI, {}, { features }) as unknown as { family_handbook: { missing_nominees: number } },
    };
  };

  const on = await run(true);
  assert.ok(on.tool.includes("Fictional Life"), "listed while the module is on");
  assert.equal(on.snapshot.family_handbook.missing_nominees, 1);

  const off = await run(false);
  assert.ok(!off.tool.includes("Fictional Life"), "the handbook tool names a policy with insurance off");
  assert.ok(!off.tool.includes("insurance_policy"));
  assert.equal(off.snapshot.family_handbook.missing_nominees, 0, "the snapshot counts a policy with insurance off");
  db.close();
});
