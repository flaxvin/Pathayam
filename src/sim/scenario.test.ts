/**
 * The top-down test.
 *
 * Every other test in this suite asks whether one function is right. This one
 * asks whether the whole thing still adds up after thirty-six months of a
 * household of four actually using it — including the two months where the
 * household changes shape, which is where the arithmetic is hardest and where
 * nothing else looks.
 *
 * What it checks, in the order that matters:
 *
 * 1. **The identity holds after every month, in every budget.** Not at the end:
 *    after each month as the history grows, so a break names the month it
 *    started in rather than the month you happened to look.
 * 2. **The cache agrees with the arithmetic.** Every month is computed twice,
 *    once from the rollup and once from the ledger, and the two must match. A
 *    rollup that disagrees with a cold compute is a rollup that will one day be
 *    the only thing anybody reads.
 * 3. **Everything got exercised.** Every mutating function the domain exports is
 *    called by the scenario, checked against the source rather than a list
 *    somebody maintains by hand. A new domain mutation that nothing simulates
 *    fails this test on the day it is written, which is the point.
 * 4. **Removing a member is a state, not a deletion** (F1.6): their name stays
 *    on everything they entered, and adding them back finds them again.
 *
 * `scenario.ts` holds the household. This holds the questions.
 */

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { openDatabase, ensureHousehold, queryOne, queryAll, type DB } from "../db/db.ts";
import { formatPaise } from "../core/money.ts";
import { todayIST } from "../core/dates.ts";
import type { MonthKey } from "../core/dates.ts";
import { loadEngineInput } from "../engine/repository.ts";
import { computeBudget, identityResidual } from "../engine/engine.ts";
import { listBudgets } from "../domain/budgets.ts";
import { listMembers } from "../auth/sessions.ts";
import { netWorthStatement, assetAllocation } from "../domain/networth.ts";
import { fireProjection } from "../domain/fire.ts";
import { aisSummary } from "../domain/ais.ts";
import { ltcgHarvestHint } from "../domain/ltcg-harvest.ts";
import { getInstrument } from "../domain/assets.ts";
import { fiscalYearOf } from "../core/dates.ts";
import { GAINS_RULES } from "../domain/capital-gains-tax.ts";
import { bhavcopyCanPrice } from "../portfolio/refresh.ts";
import { paymentCategoryForLoan } from "../domain/loans.ts";
import {
  simulateHousehold, DEPARTURE_AT, RETURN_AT, SIGNED_IN_AS, type SimResult,
} from "./scenario.ts";

const here = dirname(fileURLToPath(import.meta.url));

let db: DB;
let sim: SimResult;
/** Months whose identity did not close, collected as the history was built. */
const brokeDuringBuild: string[] = [];

before(() => {
  db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  sim = simulateHousehold(db, {
    afterMonth: (month) => {
      // Only the month just built, because re-deriving all of history after
      // every month is quadratic and the full sweep below covers the rest.
      for (const budget of listBudgets(db)) {
        const state = computeBudget(
          loadEngineInput(db, { through: month, budgetId: budget.id }),
        ).get(month);
        if (state && identityResidual(state) !== 0) {
          brokeDuringBuild.push(
            `${month} · ${budget.name} · off by ${formatPaise(identityResidual(state))}`,
          );
        }
      }
    },
  });
});

describe("top-down · thirty-six months of a household of four", () => {
  test("the identity closed after every month it was built in", () => {
    assert.deepEqual(
      brokeDuringBuild.slice(0, 8), [],
      "a month's books did not balance at the moment it was written",
    );
  });

  test("and still closes now, in every month of every budget", () => {
    const broken: string[] = [];
    for (const budget of listBudgets(db)) {
      const states = computeBudget(
        loadEngineInput(db, { through: sim.months.at(-1)!, budgetId: budget.id }),
      );
      for (const [month, state] of states) {
        const residual = identityResidual(state);
        if (residual !== 0) broken.push(`${month} · ${budget.name} · ${formatPaise(residual)}`);
      }
    }
    assert.deepEqual(broken.slice(0, 8), []);
  });

  test("the rollup cache agrees with the ledger, month for month", () => {
    const disagreements: string[] = [];
    for (const budget of listBudgets(db)) {
      const through = sim.months.at(-1)!;
      const warm = computeBudget(loadEngineInput(db, { through, budgetId: budget.id, useRollup: true }));
      const cold = computeBudget(loadEngineInput(db, { through, budgetId: budget.id, useRollup: false }));
      for (const [month, hot] of warm) {
        const raw = cold.get(month);
        if (!raw) { disagreements.push(`${month} missing from the cold compute`); continue; }
        if (hot.readyToAssign !== raw.readyToAssign) {
          disagreements.push(
            `${month} · ${budget.name} · RTA ${formatPaise(hot.readyToAssign)} cached, ` +
            `${formatPaise(raw.readyToAssign)} derived`,
          );
        }
      }
    }
    assert.deepEqual(disagreements.slice(0, 8), []);
  });
});

describe("top-down · the household changes shape", () => {
  test("four to begin with, two after the departures, three after the return", () => {
    assert.equal(listMembers(db).length, 3, "Ravi, Priya and Anil are here at the end");
    assert.equal(
      listMembers(db, { includeRemoved: true }).length, 4,
      "and Meera is still on the books, because removal is a state (F1.6)",
    );
  });

  test("what a departed member entered keeps their name", () => {
    const meera = sim.members.meera.id;
    const theirs = queryOne<{ n: number }>(
      db, `SELECT COUNT(*) AS n FROM transactions WHERE owner_member_id = ?`, meera,
    )!.n;
    assert.ok(theirs > 0, "Meera's transactions are still attributed to Meera");
    const removed = queryOne<{ removed_at: string | null }>(
      db, `SELECT removed_at FROM members WHERE id = ?`, meera,
    )!;
    assert.ok(removed.removed_at, "and she is marked removed rather than deleted");
  });

  test("the member who came back is the same member", () => {
    const anil = sim.members.anil.id;
    const row = queryOne<{ removed_at: string | null; name: string }>(
      db, `SELECT removed_at, name FROM members WHERE id = ?`, anil,
    )!;
    assert.equal(row.removed_at, null, "re-inviting the same address cleared the removal");
    assert.equal(row.name, "Anil");
    assert.ok(
      DEPARTURE_AT < RETURN_AT,
      "the scenario's own arc: they leave before they come back",
    );
  });

  /**
   * The demo signs everybody into the oldest member who has not been removed.
   * If the simulation removed that member, a demo instance would open on a
   * person the household no longer has — their name in the corner, their budget
   * on screen, and no row for them on the page that lists who is here.
   */
  test("the member a demo signs you in as is still in the household", () => {
    const chosen = queryOne<{ id: string; name: string }>(
      db,
      `SELECT id, name FROM members WHERE removed_at IS NULL ORDER BY created_at LIMIT 1`,
    );
    assert.ok(chosen, "a demo instance would have nobody to sign in as");
    assert.equal(
      chosen.id, sim.members[SIGNED_IN_AS].id,
      `the demo would sign in as ${chosen.name}, not the scenario's ${SIGNED_IN_AS}`,
    );

    // And they are a real participant, not a bystander: a budget of their own
    // and a standing commitment, which is what the demo is there to show.
    assert.equal(sim.budgets.ravi.length > 0, true);
    const committed = queryOne<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM categories WHERE commits_to_budget_id IS NOT NULL
        AND budget_id = ?`,
      sim.budgets.ravi,
    )!.n;
    assert.ok(committed > 0, "the signed-in member has no commitment to show");
  });

  test("their budget survived them, with its history intact", () => {
    const budget = sim.budgets.anil;
    const state = computeBudget(
      loadEngineInput(db, { through: sim.months.at(-1)!, budgetId: budget }),
    );
    assert.ok(state.size > 0, "Anil's budget still computes");
    assert.equal(
      identityResidual(state.get(sim.months.at(-1)!)!), 0,
      "and it balances in the month after he came back",
    );
  });
});

describe("top-down · nothing in the domain went unexercised", () => {
  /**
   * Read straight from the source rather than kept as a list: a domain mutation
   * added tomorrow is in this set tomorrow, and fails until the scenario does
   * something with it.
   */
  function mutatingDomainFunctions(): string[] {
    const found: string[] = [];
    /*
     * `domain/` and `import/` both: money arrives by being typed *and* by being
     * imported, and the ingestion half — the parser, the mapping guess, the
     * duplicate tiers, the review queue, the rules it learns — had only ever
     * been exercised by unit tests against fixtures, never against three years
     * of a household's own ledger.
     */
    for (const dir of ["domain", "import"]) {
      for (const file of readdirSync(join(here, "..", dir))) {
        if (!file.endsWith(".ts") || file.endsWith(".test.ts") || file.includes("test-data")) continue;
        const source = readFileSync(join(here, "..", dir, file), "utf8");
        for (const m of source.matchAll(
          /export function ([A-Za-z0-9_]+)\s*\(\s*\n?\s*db: DB,\s*actor/g,
        )) {
          found.push(m[1]!);
        }
      }
    }
    return [...new Set(found)].sort();
  }

  /**
   * Mutations the scenario reaches through another one rather than calling
   * directly, or that only a repair script would ever run. Each needs a reason,
   * the same rule `reachability.test.ts` uses.
   */
  const REACHED_INDIRECTLY: Record<string, string> = {
    // RSU-1 · Employer shares. The simulated household has no foreign
    // employer; each is driven end to end in equity-comp.test.ts and over
    // HTTP in web/equity-screens.test.ts.
    createGrant: "Driven in equity-comp.test.ts and over HTTP in equity-screens.test.ts.",
    recordVest: "Driven, with sell-to-cover, in equity-comp.test.ts and equity-screens.test.ts.",
    deleteVest: "Driven in equity-comp.test.ts, which checks the lot goes with it.",
    cancelGrant: "Driven in equity-comp.test.ts, which checks the unvested units go.",
    deleteGrant: "Driven in equity-comp.test.ts, refused while vests exist.",
    recordForeignDividend: "Driven in equity-comp.test.ts and over HTTP in equity-screens.test.ts.",
    findOrCreateHolding: "Called by recordPurchase, which the scenario does every month, and by recordVest.",
    // EPF-2 / NRI-1 · Driven with their undo in epf.test.ts and nri-accounts.test.ts,
    // and over HTTP in web/epf-nri-routes.test.ts; the scenario household holds no
    // EPF with member IDs and no NRI account.
    addEpfMemberId: "Driven in epf.test.ts and epf-nri-routes.test.ts.",
    removeEpfMemberId: "Driven with its undo in epf.test.ts.",
    setEpfMemberIdTransferred: "Driven in epf.test.ts and epf-nri-routes.test.ts.",
    setEpfSettings: "Driven in epf.test.ts, which checks the PF interest it decides.",
    setResidenceTag: "Driven with its undo in nri-accounts.test.ts and over HTTP in epf-nri-routes.test.ts.",
    // LEDGERS-1 · Jewellery, chits, domestic help and gifts are driven end to
    // end, undo and privacy included, in domain/ledgers.test.ts and
    // web/ledgers-routes.test.ts; the household scenario keeps none yet.
    ...Object.fromEntries([
      "addJewellery", "updateJewellery", "sellJewellery", "deleteJewellery", "jewelleryAccountFor", "setGoldRate",
      "createChit", "updateChit", "deleteChit", "recordChitMonth", "recordChitWin",
      "createHelper", "updateHelper", "deleteHelper", "addHelperEntry", "deleteHelperEntry",
      "createGift", "updateGift", "deleteGift",
    ].map((fn) => [fn, "Driven in domain/ledgers.test.ts and web/ledgers-routes.test.ts (LEDGERS-1)."])),
    // REVIEW-3 · The scenario imports through ingest() directly; the preview
    // is a step in front of it that only the upload routes take.
    dryRunIngest: "An import run and rolled back for its counts; driven through the routes " +
      "in review-queue-preview.test.ts, where nothing it does may remain.",
    confirmPreview: "ingest() on a stored preview, then deleting it; driven through the " +
      "routes in review-queue-preview.test.ts.",
    // 02-12-2026 regulatory changes: the scenario now holds an NPS from a
    // CAS, an SGB and a cycle change; these two are written inside applyCasPlan.
    recordNpsSnapshot: "Written by a CAS import's NPS section; cas-plan-sections " +
      "and the CAS route tests drive it from a statement.",
    setNpsAccount: "Written with recordNpsSnapshot by a CAS import, driven in " +
      "the same tests.",
    ensureGoalEnvelope: "createGoal makes the envelope; calling it directly would " +
      "be testing the helper rather than the feature.",
    syncLoanPaymentTarget: "Every loan write calls it — createLoan, a disbursement, " +
      "a rate change, a prepayment. It has no caller of its own by design.",
    prepareClaim: "Called by createTransaction whenever an account and a category " +
      "sit in different budgets, which the scenario does every month.",
    prepareTransferClaim: "Called by createTransfer before every transfer; it only " +
      "acts when one side is another budget's card.",
    backfillMonthlySnapshots: "A one-off repair for databases that predate dated " +
      "net-worth history. It rewrites history and is run from a console.",
    reanchorToLenderBalance: "Drift is surfaced and reconciled through the statement " +
      "form; re-anchoring directly bypasses the reconciliation it exists to record.",
    editReconciledHistory: "Editing behind a checkpoint is a deliberate, warned act " +
      "in the UI, not something a simulated household does by accident.",
    breakCheckpoints: "The consequence of editReconciledHistory, above.",
    startBlank: "The other half of applyStartingTemplate: a household picks one.",
    proposePayeeDefault: "Only an AI connection allowed to make changes calls it " +
      "(set_payee_default, AI_WRITE); the simulated household connects no AI. " +
      "src/web/ai-writes.test.ts drives it over /mcp.",
    setCategoryHidden: "Exercised — but on a category the scenario later deletes, " +
      "so it is called before the deletion rather than after.",
    setInstrumentListed: "The simulated household's one bond is a Sovereign Gold Bond, " +
      "taxed by how it was bought rather than by listing. capital-gains-bonds.test.ts " +
      "and portfolio-bond-listed.test.ts drive it.",
    importBudgetApp: "A household moves from YNAB or Actual Budget once, before it " +
      "starts here; the simulated one starts here. It ends in ingest(), which the " +
      "scenario calls every month, and budget-app-import.test.ts drives it end to end.",
    keepLongerCardDigits: "A card's digits beyond its last four only unlock a locked " +
      "statement, and the simulated household's statements are not locked; the " +
      "account form calls it, driven by card-number-digits.test.ts.",
    setCardNumberDigits: "Called when a locked statement opens with digits typed at " +
      "import or after a Gmail fetch — neither of which the simulated household " +
      "meets; card-number-digits.test.ts drives it.",
    setBudgetCurrency: "Every budget in the simulated household is kept in rupees, with " +
      "its dollar and dirham accounts inside rupee budgets; a budget in another currency " +
      "is driven by budget-currency.test.ts and foreign-account.test.ts.",
    createScenario: "A what-if never touches the ledger, so the simulated household has nothing to gain from one; " +
      "forecast.test.ts and forecast-routes.test.ts drive it, with its undo and its privacy.",
    updateScenario: "A what-if never touches the ledger, so the simulated household has nothing to gain from one; " +
      "forecast.test.ts and forecast-routes.test.ts drive it, with its undo and its privacy.",
    deleteScenario: "A what-if never touches the ledger, so the simulated household has nothing to gain from one; " +
      "forecast.test.ts and forecast-routes.test.ts drive it, with its undo and its privacy.",
    addScenarioChange: "A what-if never touches the ledger, so the simulated household has nothing to gain from one; " +
      "forecast.test.ts and forecast-routes.test.ts drive it, with its undo and its privacy.",
    removeScenarioChange: "A what-if never touches the ledger, so the simulated household has nothing to gain from one; " +
      "forecast.test.ts and forecast-routes.test.ts drive it, with its undo and its privacy.",
  };

  test("every mutating domain function is called by the scenario", () => {
    const all = mutatingDomainFunctions();
    const missing = all.filter((fn) => !sim.calls.has(fn) && !(fn in REACHED_INDIRECTLY));
    assert.deepEqual(
      missing, [],
      "the scenario never does these, so nothing here is tested end to end — " +
      `add them to the scenario, or to REACHED_INDIRECTLY with a reason: ${missing.join(", ")}`,
    );
  });

  test("the indirection list has no stale entries", () => {
    const all = new Set(mutatingDomainFunctions());
    const stale = Object.keys(REACHED_INDIRECTLY).filter((fn) => !all.has(fn));
    assert.deepEqual(stale, [], `no longer domain mutations: ${stale.join(", ")}`);
  });

  test("the scenario did a great deal of it", () => {
    const total = [...sim.calls.values()].reduce((a, b) => a + b, 0);
    assert.ok(total > 1_500, `only ${total} domain calls; the scenario has thinned out`);
    assert.ok(sim.calls.size > 60, `only ${sim.calls.size} distinct functions exercised`);
  });
});

describe("top-down · the ledger is internally consistent", () => {
  test("no transaction points at an account that does not exist", () => {
    const orphans = queryAll<{ id: string }>(
      db,
      `SELECT t.id FROM transactions t
         LEFT JOIN accounts a ON a.id = t.account_id
        WHERE a.id IS NULL`,
    );
    assert.deepEqual(orphans, []);
  });

  test("every transfer has both of its legs, and they cancel", () => {
    const lonely = queryAll<{ transfer_pair_id: string; legs: number; total: number }>(
      db,
      `SELECT transfer_pair_id, COUNT(*) AS legs, SUM(amount) AS total
         FROM transactions
        WHERE transfer_pair_id IS NOT NULL AND deleted_at IS NULL
        GROUP BY transfer_pair_id
       HAVING COUNT(*) <> 2 OR SUM(amount) <> 0`,
    );
    assert.deepEqual(
      lonely.slice(0, 5), [],
      "a transfer with one leg, or two legs that do not cancel, is money that went nowhere",
    );
  });

  test("WEBUX-5 · no bank account or wallet goes below zero, on any day", () => {
    /*
     * The joint account paid the household's bills on a flat ₹30,000 a month
     * and ended the run about ₹20 lakh overdrawn, with Cash a lakh or two
     * under: arithmetic the engine balanced perfectly and a public demo that
     * looked broken. A savings account or a wallet cannot do that. Checked at
     * the end of every day, not only at the end, because a register shows the
     * running balance on every row.
     */
    const overdrawn = queryAll<{ name: string; date: string; balance: number }>(
      db,
      `WITH daily AS (
         SELECT account_id, date, SUM(amount) AS amount FROM transactions
          WHERE deleted_at IS NULL GROUP BY account_id, date
       ), running AS (
         SELECT d.account_id, d.date,
                a.opening_balance + SUM(d.amount) OVER (PARTITION BY d.account_id ORDER BY d.date) AS balance
           FROM daily d JOIN accounts a ON a.id = d.account_id
          WHERE a.kind = 'budget'
       )
       SELECT a.name, r.date, MIN(r.balance) AS balance
         FROM running r JOIN accounts a ON a.id = r.account_id
        WHERE r.balance < 0
        GROUP BY a.id`,
    );
    assert.deepEqual(
      overdrawn.map((o) => `${o.name} ${formatPaise(o.balance as never)} on ${o.date}`), [],
    );
  });

  test("net worth computes, and its parts sum to its total", () => {
    const statement = netWorthStatement(db);
    const assets = statement.assetGroups
      .flatMap((g) => g.lines).reduce((sum, line) => sum + line.value, 0);
    const liabilities = statement.liabilityGroups
      .flatMap((g) => g.lines).reduce((sum, line) => sum + line.value, 0);
    assert.equal(statement.totalAssets, assets, "the asset total is not its lines");
    assert.equal(statement.totalLiabilities, liabilities, "the liability total is not its lines");
    assert.equal(
      statement.netWorth, assets - liabilities,
      "the headline is not what the lines under it add up to",
    );
  });

  test("a private account stays out of another member's net worth", () => {
    const hers = netWorthStatement(db, undefined, "INR", { viewerMemberId: sim.members.priya.id });
    const named = [...hers.assetGroups, ...hers.liabilityGroups]
      .flatMap((g) => g.lines).map((l) => l.label);
    assert.ok(
      !named.some((label) => label.includes("IDFC")),
      `Ravi's private account is on Priya's statement: ${named.join(", ")}`,
    );

    // And the total moves with it, because a total that includes what you
    // cannot see publishes it by subtraction (H2.2).
    const his = netWorthStatement(db, undefined, "INR", { viewerMemberId: sim.members.ravi.id });
    assert.notEqual(hers.totalAssets, his.totalAssets);
  });

  test("every month of every budget was closed except the current one", () => {
    const closes = queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM month_closes`)!.n;
    assert.ok(closes >= (sim.months.length - 1), `only ${closes} months were ever closed`);
  });
});

/**
 * A household the app has never seen.
 *
 * Everything above runs on one seed, and a suite that only ever checks one set
 * of numbers checks the numbers rather than the arithmetic. This is the same
 * thirty-six months with different amounts, different dry months, different
 * duplicates in the review queue and a different order of events — the app has
 * no memory of it, and the identity has to close anyway.
 *
 * One extra seed rather than ten: each run is a full three years of four
 * people's money, and a suite nobody waits for is a suite nobody runs.
 */
describe("top-down · and again, with money it has not seen", () => {
  test("the identity closes for a different household too", () => {
    const other = openDatabase({ path: ":memory:", verbose: false });
    ensureHousehold(other);
    const broken: string[] = [];

    const run = simulateHousehold(other, {
      seed: 987654321,
      afterMonth: (month) => {
        for (const budget of listBudgets(other)) {
          const state = computeBudget(
            loadEngineInput(other, { through: month, budgetId: budget.id }),
          ).get(month);
          if (state && identityResidual(state) !== 0) {
            broken.push(`${month} · ${budget.name} · ${formatPaise(identityResidual(state))}`);
          }
        }
      },
    });

    assert.deepEqual(broken.slice(0, 6), []);
    assert.equal(run.months.length, sim.months.length);

    // Different money, or the seed is not doing anything. ENG-5 · The money,
    // not only the count: run on 15 June 2027 both seeds happen to make 2,103
    // transactions, and a count alone called that "the seed is ignored".
    const fingerprint = (d: typeof db) => queryOne<{ f: string }>(
      d, `SELECT COUNT(*) || ':' || COALESCE(SUM(amount), 0) AS f FROM transactions`,
    )!.f;
    assert.notEqual(fingerprint(other), fingerprint(db), "both households came out identical; the seed is ignored");
    other.close();
  });
});

/**
 * N7 · Money that is not in rupees.
 *
 * The feature flag has existed since the beginning and no scenario ever turned
 * it on, so nothing had ever held an account in another currency. The holdings
 * path converts — a USD instrument is priced in dollars and carried at the dated
 * rate — and the hand-valued path did not: it summed the number as typed, so an
 * account worth S$42,000 counted as ₹42,000 in net worth while the allocation
 * beside it correctly labelled the slice "SGD".
 *
 * Two code paths for one idea, one of them exercised and one of them not. This
 * exercises it.
 */
describe("top-down · an account held in another currency", () => {
  test("net worth carries it at the rate, not at face value", () => {
    const account = queryOne<{ id: string; currency: string }>(
      db, `SELECT id, currency FROM accounts WHERE name LIKE 'CPF%'`,
    );
    assert.ok(account, "the scenario stopped holding a foreign hand-valued account");
    assert.equal(account!.currency, "SGD");

    const valuation = queryOne<{ value: number; as_of: string }>(
      db,
      `SELECT value, as_of FROM asset_valuations WHERE account_id = ?
        ORDER BY as_of DESC LIMIT 1`,
      account!.id,
    )!;
    // The rate as of the day being asked about, which is how a holding is
    // converted too — not the rate of the day the figure was typed in.
    const today = todayIST();
    const rate = queryOne<{ rate: number }>(
      db,
      `SELECT rate FROM fx_rates WHERE base = 'SGD' AND quote = 'INR' AND as_of <= ?
        ORDER BY as_of DESC LIMIT 1`,
      today,
    )!;

    const statement = netWorthStatement(db, today);
    const line = statement.assetGroups
      .flatMap((g) => g.lines)
      .find((l) => l.accountId === account!.id);
    assert.ok(line, "the foreign account fell out of net worth entirely");

    assert.equal(
      line!.value, Math.round(valuation.value * rate.rate),
      "S$42,000 is not ₹42,000 — the hand-valued path was summing the number as typed",
    );
    assert.ok(
      line!.value > valuation.value * 50,
      "the conversion did not happen: the line is still the raw figure",
    );
  });

  test("the allocation labels the slice in its own currency and sizes it in ours", () => {
    const allocation = assetAllocation(db);
    const sgd = allocation.byCurrency.find((s) => s.key === "SGD");
    assert.ok(sgd, "an SGD account produced no SGD slice");
    // Shares are a fraction of one total, so the total has to be in one unit.
    const shares = allocation.byCurrency.reduce((sum, s) => sum + s.share, 0);
    assert.ok(Math.abs(shares - 1) < 0.001, `the currency slices sum to ${shares}`);
  });
});

/**
 * The middle of a feature is the part nothing exercises.
 *
 * A census of what three years of simulation actually produced found three
 * tables empty. Not wrong — empty. `rule_applications` had no rows, because the
 * household proposed forty-three rules and confirmed none of them, so the step
 * between "the app noticed a pattern" and "the app files things for you" had
 * never run once. `transaction_splits` had no rows, so F4.3's arithmetic was
 * tested by unit tests alone. And one tag had been used, once.
 *
 * Each was invisible from the inside: every test passed, the identity closed,
 * and the coverage check was satisfied because the *functions* were all called.
 * What nothing asked was whether calling them had produced anything.
 */
describe("top-down · the features that leave a trace", () => {
  const rows = (sql: string): number =>
    queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${sql}`)!.n;

  test("rules are proposed, confirmed, and then actually file things", () => {
    assert.ok(
      rows("rules WHERE proposed = 0 AND dismissed_at IS NULL") > 0,
      "no proposal was ever confirmed, so no rule could ever fire",
    );
    assert.ok(
      rows("rules WHERE dismissed_at IS NOT NULL") > 0,
      "no proposal was ever refused — L5's suppression never ran",
    );
    assert.ok(
      rows("rule_applications") > 0,
      "rules were confirmed and then matched nothing: the household taught the " +
      "app a pattern and the app never used it on a later import",
    );
  });

  test("a receipt is split across envelopes", () => {
    assert.ok(rows("transaction_splits") > 0, "F4.3 was never exercised");
    // And the split sums to its transaction, which is the invariant that makes
    // a split safe to have at all.
    const broken = queryAll<{ id: string; total: number; amount: number }>(
      db,
      `SELECT t.id, SUM(s.amount) AS total, t.amount
         FROM transactions t JOIN transaction_splits s ON s.transaction_id = t.id
        WHERE t.deleted_at IS NULL
        GROUP BY t.id
       HAVING SUM(s.amount) <> t.amount`,
    );
    assert.deepEqual(broken, [], "a split stopped adding up to its transaction");
  });

  test("more than one tag is in use", () => {
    assert.ok(
      queryOne<{ n: number }>(
        db, `SELECT COUNT(DISTINCT tag_id) AS n FROM transaction_tags`,
      )!.n > 1,
      "one tag used once is not a tagging feature being exercised",
    );
  });
});

/*
 * What the demo shows of the newer screens. The demo is this household, so a
 * card that would open empty there is a feature nobody visiting can see.
 */
describe("top-down · the demo has something on the newer screens", () => {
  const me = () => sim.members[SIGNED_IN_AS].id;

  // ENGINE-2 · From 1 April until the new year's rates are added, the seed has
  // no year to put an AIS or a harvest suggestion in (both refuse an unknown year).
  const NO_RULES = !(fiscalYearOf(todayIST()) in GAINS_RULES)
    && "this financial year's tax and gains rules are not in the app yet";

  test("TAX-AIS · the signed-in member has an AIS for this year, read and checked", { skip: NO_RULES }, () => {
    const fy = fiscalYearOf(todayIST());
    const s = aisSummary(db, me(), fy);
    assert.ok(s, "no AIS for the year in progress");
    assert.equal(s.panChecked, true);
    // Invented sources only, never a real statement's.
    for (const t of s.tdsBySource) assert.match(t.source, /^EXAMPLE /);
    if (todayIST() >= `${fy}-05-01`) {
      assert.ok(s.tdsTotal > 0, "no TDS to show by deductor");
      assert.ok(s.incomeOffer > 0, "no salary, interest or dividends to offer");
    }
  });

  test("HARVEST-1 · the tax-free gains card suggests a sale, within the exemption", { skip: NO_RULES }, () => {
    const hint = ltcgHarvestHint(db, me());
    const suggested = hint.lines.filter((l) => l.suggestUnits > 0);
    assert.ok(suggested.length > 0, "nothing suggested: the card would only say there is nothing to do");
    assert.ok(hint.suggestedGain > 0 && hint.suggestedGain <= hint.unused);
    assert.ok(hint.lines.some((l) => l.shortTermUnits > 0 && l.nextLongTermOn),
      "no lot still short-term, so the card never shows when one turns long-term");
    assert.ok(!hint.excluded.some((e) => /names no holder/.test(e.reason)),
      "the demat account names no holder, so its gains use nobody's exemption");
  });

  test("PRICES-1 · a held Indian share and ETF are priced from the exchanges' files", () => {
    const held = queryAll<{ instrument_id: string }>(
      db, `SELECT DISTINCT instrument_id FROM holdings`,
    ).map((r) => getInstrument(db, r.instrument_id)!);
    const priced = held.filter((i) => bhavcopyCanPrice(i) && i.isin && i.symbol);
    assert.deepEqual(priced.map((i) => i.kind).sort(), ["equity", "etf"]);
  });

  test("UI-14 · a private loan's envelope is in its holder's own budget", () => {
    const loan = queryOne<{ id: string }>(
      db, `SELECT l.id FROM loans l JOIN accounts a ON a.id = l.account_id WHERE a.visibility = 'private'`,
    );
    assert.ok(loan, "no private loan");
    const envelope = paymentCategoryForLoan(db, loan.id)!;
    const row = queryOne<{ budget: string }>(db, `SELECT budget_id AS budget FROM categories WHERE id = ?`, envelope.id);
    assert.equal(row?.budget, sim.budgets.ravi);
  });
});

/*
 * td 03-12 · The demo shows every feature shipped by December 2026, and the
 * decision on the DBS account (10): money she could draw tomorrow, not a
 * balance locked until sixty.
 */
describe("top-down · the demo shows the December 2026 features", () => {
  const one = <T,>(sql: string, ...args: unknown[]) => queryOne<T>(db, sql, ...(args as never[]));

  test("decision 10 · the DBS savings account is available now, at the rate", () => {
    const fire = fireProjection(db);
    const dbs = sim.accounts.dbs!;
    assert.ok(fire.drawableLines.some((l) => l.accountId === dbs), "DBS is not counted as available now");
    assert.ok(!fire.lockedLines.some((l) => l.accountId === dbs), "DBS is listed as locked");
    const line = netWorthStatement(db).assetGroups.flatMap((g) => g.lines).find((l) => l.accountId === dbs)!;
    const sgd = one<{ total: number }>(`SELECT opening_balance + (SELECT COALESCE(SUM(amount),0) FROM transactions WHERE account_id = a.id AND deleted_at IS NULL) AS total FROM accounts a WHERE id = ?`, dbs)!.total;
    assert.ok(line.value > sgd * 50, "S$ counted as rupees");
  });

  test("a dollar and a dirham account, each in a rupee budget", () => {
    for (const [id, currency] of [[sim.accounts.usd, "USD"], [sim.accounts.aed, "AED"]] as const) {
      assert.ok(id, `no ${currency} account`);
      assert.equal(one<{ currency: string }>(`SELECT currency FROM accounts WHERE id = ?`, id)!.currency, currency);
      assert.ok(one<{ n: number }>(`SELECT COUNT(*) AS n FROM transactions WHERE account_id = ? AND native_amount IS NOT NULL`, id)!.n > 0);
    }
  });

  test("an NPS from a CAS in two tiers, a PPF and EPF at the government's rate, an RD from the CAS", () => {
    assert.ok(one<{ n: number }>(`SELECT COUNT(*) AS n FROM nps_accounts`)!.n > 0);
    assert.equal(one<{ n: number }>(`SELECT COUNT(*) AS n FROM deposit_terms WHERE rate_source = 'government'`)!.n, 2);
    assert.ok(one<{ id: string }>(`SELECT id FROM accounts WHERE subtype = 'recurring-deposit'`));
    const fire = fireProjection(db);
    assert.ok(fire.nps.some((n) => n.tierII > 0), "no Tier II counted as available now");
  });

  test("an SGB bought at issue, a buyback, a billing-cycle change, UPI Lite and an EPFO transfer", () => {
    assert.ok(one(`SELECT 1 AS x FROM holdings WHERE sgb_origin = 'issue'`));
    assert.ok(one(`SELECT 1 AS x FROM card_cycle_changes`));
    assert.ok(one(`SELECT 1 AS x FROM accounts a JOIN transactions t ON t.account_id = a.id WHERE a.subtype = 'wallet' AND t.transfer_pair_id IS NOT NULL`));
    assert.ok(one(`SELECT 1 AS x FROM transactions t WHERE t.account_id = ? AND t.transfer_pair_id IS NOT NULL AND t.amount < 0`, sim.accounts.epf));
  });

  test("the settled loan is settled in an earlier month, and memoed as a settlement", () => {
    const row = one<{ date: string; memo: string }>(
      `SELECT t.date, t.memo FROM loan_payments p JOIN transactions t ON t.id = p.transaction_id WHERE p.kind = 'foreclosure'`,
    );
    assert.ok(row, "no settlement");
    assert.match(row.memo, /settlement$/);
    assert.ok(row.date < `${sim.months.at(-1)}-01`, "settled in the current month");
  });
});
