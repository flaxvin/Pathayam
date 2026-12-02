/**
 * Decision 10 (P2) · A "matches a pattern" rule cannot stall imports.
 *
 * A member's regex ran unbounded over every imported narration, and on the
 * public demo any visitor could write one: (a+)+$ against a long run of the
 * same letter backtracks for minutes, on every row of every import. Such a
 * pattern is now refused when the rule is saved (or tested), one stored before
 * is skipped with a warning rather than run, and only the first 500 characters
 * of a narration are ever tested.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execute, newId, queryAll } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { nowIST } from "../core/dates.ts";
import {
  evaluateCondition, extractNarrationFields, patternProblem, PATTERN_INPUT_LIMIT, PatternBudget,
  PATTERN_ROW_BUDGET_MS, PATTERN_FILE_BUDGET_MS, type RuleSubject,
} from "./rules.ts";
import { ingest, listStaged } from "./pipeline.ts";
import { freshDb, seedMember, startTestApp } from "../web/harness.test-data.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

function subject(narration: string): RuleSubject {
  return {
    ...extractNarrationFields(narration),
    narration, payee: null, importedPayee: null, account: "a", amount: -100, absoluteAmount: 100,
    direction: "out", date: "2026-09-01", dayOfMonth: 1, memo: null, tags: [], category: null,
    cleared: false, source: "csv", cardLast4: null,
  } as unknown as RuleSubject;
}

describe("Decision 10 · which patterns a rule may hold", () => {
  test("refuses nested repeats, overlapping repeated choices, too many repeats and over-long patterns", () => {
    // These patterns are deliberately catastrophic: the test proves they are refused.
    // They live in a JSON file so the code scanner does not report test data as a
    // vulnerable regex in our own code; patternProblem only compiles them, never runs them.
    const evilPatterns = JSON.parse(
      readFileSync(new URL("./evil-patterns.test-data.json", import.meta.url), "utf8"),
    ) as string[];
    for (const evil of [...evilPatterns, "a".repeat(201)]) {
      assert.ok(patternProblem(evil), `should refuse ${evil.slice(0, 40)}`);
    }
  });

  test("accepts the patterns a household writes", () => {
    for (const fine of [
      "SWIGGY", "^UPI.*SWIGGY.*$", "AMAZON|FLIPKART", "(foo|bar)+", "\\d{2}-\\d{2}", "^NEFT/[A-Z0-9]+/",
      "(\\d{2})+", "colou?r", "a{2,5}", "\\(a+\\)+", "[(a+)+]", "(?<n>ab)c\\k<n>", "a".repeat(200),
      "^UPI.*SWIGGY.*INSTA ?MART", "AMAZON ?PAY", "[A-Z]{3,20}/\\d{4,12}", "(?:\\d{2})?\\d{4}",
      // Weekly 25-11 · exact repeats and choices that cannot both match stay accepted.
      "(\\d{1,3}\\.){3}\\d{1,3}", "(?:SWIGGY|ZOMATO){1,3}", "(?:\\d{2}){3}", "(?:\\w*){2}", "(?:\\w{3}){10}",
      "(?:a|b){30}", "UPI/(?:P2M|P2A)/\\d+",
    ]) {
      assert.equal(patternProblem(fine), null, fine);
    }
  });

  /*
   * IMPORT-2 (td 01-12) · The check read "[^]" as an unfinished class and
   * "\p{…}", "\u{…}", "\k<…>", "\c(" as one atom up to their closer, where
   * the "i"-flag RegExp reads ordinary text: whatever stood between was never
   * looked at. `[^](\w+)+!]` passed and took 0.7 s on a 28-character
   * narration, doubling with each character more.
   */
  test("td 01-12 · a nested repeat hidden after [^] or inside \\p{…} is still refused", () => {
    const evilPatterns = JSON.parse(
      readFileSync(new URL("./evil-patterns.test-data.json", import.meta.url), "utf8"),
    ) as string[];
    const hidden = evilPatterns.filter((p) => /^\[\^?\]|^\\[pPuk][{<]|^\\c\(/.test(p));
    assert.equal(hidden.length, 7);
    for (const evil of hidden) assert.ok(patternProblem(evil), `should refuse ${evil}`);
    // What those escapes really are still passes.
    for (const fine of ["a[^]b", "\\p{L}", "\\x41BC", "\\u0041", "\\cJ", "\\xZZ", "(?<n>ab)\\k<n>"]) {
      assert.equal(patternProblem(fine), null, fine);
    }
  });

  test("weekly 18-11 · what it accepts gives up quickly on a hostile 500-character narration", () => {
    // Bounded repeats and ? used to pass uncounted: \w{0,20} eight times ran for minutes.
    // The near-limit shapes that are still accepted must answer in well under a second or two.
    const hostile = "a".repeat(PATTERN_INPUT_LIMIT);
    for (const nearLimit of [
      "\\w*\\s?\\w*\\s?!", "\\w*\\w*!", "\\w{0,20}\\w{0,20}\\w{0,20}!", "\\w?".repeat(14) + "!",
      "(?:\\d|\\w|[0-9])".repeat(8) + "!",
    ]) {
      assert.equal(patternProblem(nearLimit), null, nearLimit);
      const started = Date.now();
      new RegExp(nearLimit, "i").test(hostile);
      assert.ok(Date.now() - started < 2_000, `${nearLimit} took ${Date.now() - started} ms`);
    }
  });

  test("a classic evil pattern is refused by /rules/new and /rules/test, quickly, and nothing is saved", async () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    const g = createGroup(db, actor, "ZZ Group");
    const cat = createCategory(db, actor, { groupId: g.id, name: "ZZ Eating" }).id;
    const account = createAccount(db, actor, {
      name: "ZZ Savings", kind: "budget", subtype: "savings", openingDate: "2026-01-01",
    });
    const app = await startTestApp(db, { memberId: "m-ravi" });
    try {
      // History a /rules/test would run the pattern over.
      await app.post("/import", {
        account_id: account.id, file_name: "zz.csv",
        csv: `Date,Narration,Amount\n03-09-2026,${"a".repeat(29)}!,-60.00`,
      });
      const started = Date.now();
      for (const path of ["/rules/test", "/rules/new"]) {
        const res = await app.post(path, {
          name: "ZZ Evil", field: "narration", op: "matches", value: "(a+)+$", category_id: cat,
        });
        assert.equal(res.status, 422, path);
        assert.match(await res.text(), /repeat something that itself repeats/, path);
      }
      assert.ok(Date.now() - started < 2_000, `took ${Date.now() - started} ms`);
      assert.deepEqual(queryAll(db, `SELECT 1 FROM rules WHERE name = 'ZZ Evil'`), []);

      // A good one still saves.
      assert.equal((await app.post("/rules/new", {
        name: "ZZ Swiggy", field: "narration", op: "matches", value: "^UPI.*SWIGGY", category_id: cat,
      })).status, 303);
    } finally { await app.close(); }
  });
});

describe("Decision 10 · at match time", () => {
  test("a bad pattern stored before is skipped, with a warning, instead of stalling an import", async (t) => {
    const warned: string[] = [];
    t.mock.method(console, "warn", (...args: unknown[]) => { warned.push(args.join(" ")); });
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    const g = createGroup(db, actor, "ZZ Group");
    const cat = createCategory(db, actor, { groupId: g.id, name: "ZZ Eating" }).id;
    const account = createAccount(db, actor, {
      name: "ZZ Savings", kind: "budget", subtype: "savings", openingDate: "2026-01-01",
    });
    execute(db,
      `INSERT INTO rules (id,name,stage,conditions_json,actions_json,enabled,proposed,created_at,created_by)
       VALUES (?,?,?,?,?,1,0,?,?)`,
      newId(), "ZZ Old evil", "default",
      JSON.stringify([{ field: "narration", op: "matches", value: "(a+)+$" }]),
      JSON.stringify([{ type: "setCategory", categoryId: cat }]), nowIST(), "m-ravi");
    const app = await startTestApp(db, { memberId: "m-ravi" });
    try {
      const started = Date.now();
      await app.post("/import", {
        account_id: account.id, file_name: "zz.csv",
        csv: `Date,Narration,Amount\n03-09-2026,${"a".repeat(28)}!,-60.00\n04-09-2026,${"a".repeat(30)},-70.00`,
      });
      assert.ok(Date.now() - started < 2_000, `took ${Date.now() - started} ms`);
      assert.equal(listStaged(db).length, 2);
      assert.ok(listStaged(db).every((r) => r.category_id === null));
      assert.ok(warned.some((w) => /skipped a "matches a pattern" condition/.test(w)), warned.join("\n"));
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test(`only the first ${PATTERN_INPUT_LIMIT} characters of a narration are tested`, () => {
    const cond = { field: "narration", op: "matches", value: "SWIGGY" } as const;
    assert.equal(evaluateCondition(subject(`UPI/SWIGGY/${"x".repeat(600)}`), cond), true);
    assert.equal(evaluateCondition(subject(`${"x".repeat(PATTERN_INPUT_LIMIT)}SWIGGY`), cond), false);
  });
});

/*
 * Decision 12 (25-11 decision 7) · Whatever the static check lets through, a
 * slow pattern cannot hold an import: it gets a time budget per row and per
 * file. "\w*\w?\w?\w*!" is accepted and takes about 0.1 s a row on a hostile
 * 500-character narration (a second for the first): a 1,000-row file of
 * those held the server for close to two minutes.
 */
describe("Decision 12 · a time budget for patterns", () => {
  const cond = (value: string) => ({ field: "narration", op: "matches", value }) as const;

  test("a pattern slower than the row budget is not run again; the file budget stops them all", (t) => {
    t.mock.method(console, "warn", () => {});
    // A scripted clock: each run reads it once before and once after.
    const times = [0, PATTERN_ROW_BUDGET_MS + 1, 200, 201, 300, 301];
    const budget = new PatternBudget(PATTERN_ROW_BUDGET_MS, PATTERN_ROW_BUDGET_MS + 2, () => times.shift()!);
    const row = subject("UPI/SLOW/OK");
    budget.startRow();
    assert.equal(evaluateCondition(row, cond("SLOW"), budget), true, "the first run still answers");
    budget.startRow();
    assert.equal(evaluateCondition(row, cond("SLOW"), budget), false, "then it is left out");
    assert.equal(evaluateCondition(row, cond("OK"), budget), true, "other patterns still run");
    assert.equal(budget.cutShort, 1);
    assert.deepEqual(budget.slow, ["SLOW"]);
    // 101 + 1 ms spent: the file budget of 102 ms is used up, so nothing more runs.
    budget.startRow();
    assert.equal(evaluateCondition(row, cond("OK"), budget), false);
    assert.equal(budget.cutShort, 2);
    assert.deepEqual(times, [300, 301], "and it was not run");
  });

  test("a row's patterns stop once the row has used its budget", () => {
    let clock = 0;
    const budget = new PatternBudget(10, PATTERN_FILE_BUDGET_MS, () => (clock += 6));
    budget.startRow();
    // Each run is charged 6 ms by the clock above: the second takes the row past 10.
    assert.equal(evaluateCondition(subject("A B C"), cond("A"), budget), true);
    assert.equal(evaluateCondition(subject("A B C"), cond("B"), budget), true);
    assert.equal(evaluateCondition(subject("A B C"), cond("C"), budget), false);
    budget.startRow();
    assert.equal(evaluateCondition(subject("A B C"), cond("C"), budget), true);
    assert.equal(budget.cutShort, 1);
  });

  test("an import of many rows against a slow accepted pattern finishes quickly and says so", (t) => {
    const warned: string[] = [];
    t.mock.method(console, "warn", (...args: unknown[]) => { warned.push(args.join(" ")); });
    const slow = "\\w*\\w?\\w?\\w*!";
    assert.equal(patternProblem(slow), null, "accepted by the static check");
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    const g = createGroup(db, actor, "ZZ Group");
    const cat = createCategory(db, actor, { groupId: g.id, name: "ZZ Eating" }).id;
    const account = createAccount(db, actor, {
      name: "ZZ Savings", kind: "budget", subtype: "savings", openingDate: "2026-01-01",
    });
    execute(db,
      `INSERT INTO rules (id,name,stage,conditions_json,actions_json,enabled,proposed,created_at,created_by)
       VALUES (?,?,?,?,?,1,0,?,?)`,
      newId(), "ZZ Slow", "default",
      JSON.stringify([{ field: "narration", op: "matches", value: slow }]),
      JSON.stringify([{ type: "setCategory", categoryId: cat }]), nowIST(), "m-ravi");
    const narration = "a".repeat(PATTERN_INPUT_LIMIT);
    const records = Array.from({ length: 40 }, (_, i) => ({
      rowNumber: i + 1, date: `2026-09-${String((i % 28) + 1).padStart(2, "0")}`, amount: -(100 + i), narration,
      reference: null, raw: { date: "", amount: "", narration },
    }));
    const started = Date.now();
    const outcome = ingest(db, actor, { accountId: account.id, source: "csv", adapter: "csv", records } as never);
    const took = Date.now() - started;
    assert.ok(took < 3_000, `took ${took} ms`);
    assert.equal(listStaged(db).length, 40);
    assert.ok(outcome.rulesCutShort >= 30, `left out on ${outcome.rulesCutShort} rows`);
    assert.ok(warned.some((w) => /left out for the rest of this import/.test(w)), warned.join("\n"));
  });
});
