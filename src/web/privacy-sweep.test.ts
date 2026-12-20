/**
 * Every screen, as two different people, diffed.
 *
 * Six privacy leaks were found in two days and every one had the same shape: a
 * surface that reads the whole household's data and shows it to one person. The
 * account list, net worth and the loans page had been fixed once. Then
 * `queryTransactions` had not, and Query, Search, the CSV export and the whole
 * reports page were printing one member's private spending line by line. Then
 * the category pickers had not, and five screens offered another member's
 * private envelopes by name. Then the write side had not, and posting the id by
 * hand still worked. Then the rule proposals had not — "You've put Blinkist in
 * Books and courses 36 times" — and then the Rules screen had not either.
 *
 * Each fix was correct. Each was found by hand, by signing in as somebody else
 * and looking. This does that: it plants strings that exist nowhere else in the
 * household, renders every screen as the member who cannot see them, and fails
 * if any of them appears.
 *
 * The point is that it needs no list of screens to keep in step with the app —
 * the route table is the list. A screen added tomorrow is swept tomorrow.
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { freshDb, seedMember, startTestApp, type TestApp } from "./harness.test-data.ts";
import { execute } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { todayIST, nowIST } from "../core/dates.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory, setAssigned } from "../domain/budget.ts";
import { createTransaction } from "../domain/transactions.ts";
import { createLoan } from "../domain/loans.ts";
import { createFamilyLoan, recordAdvance } from "../domain/family-loans.ts";
import { createPolicy } from "../domain/insurance.ts";
import { ensurePersonalBudget } from "../domain/budgets.ts";
import { monthOf } from "../core/dates.ts";
import { reviewCount } from "./viewmodel.ts";
import { queryAll } from "../db/db.ts";
import { setMemberRole } from "../auth/sessions.ts";
import { createChit } from "../domain/chits.ts";
import { createGift } from "../domain/gifts.ts";
import { addJewellery } from "../domain/jewellery.ts";
import { createGoal } from "../domain/goals.ts";
import { createSchedule } from "../domain/schedules.ts";
import { createScenario } from "../domain/forecast.ts";
import { createAssetAccount, findOrCreateInstrument, recordPurchase } from "../domain/assets.ts";
import { setDepositTerms } from "../domain/deposits.ts";
import { units, price } from "../portfolio/holdings.ts";

const RAVI = "m-ravi";
const PRIYA = "m-priya";
const ravi: Actor = { memberId: RAVI, source: "ui" };

/**
 * Strings that exist nowhere else in the household, one per private thing, so a
 * match in somebody else's HTML is unambiguous — no false positive from a
 * shared word, and the failure message says exactly which thing leaked.
 */
const SECRETS = {
  account: "Zzyzx Private Account",
  envelope: "Qwertyuiop Envelope",
  payee: "Vantablack Merchant",
  loan: "Xylophone Finance",
  arrangement: "Pennyfarthing Cousin",
  unfiled: "Okapi Unfiled Payee",
  statementLine: "Narwhal Statement Narration",
  statementFile: "Axolotl-statement.pdf",
  policy: "Gryphon Private Assurance",
} as const;

let app: TestApp;
let paths: string[];
let visibleOfHisId: string;

before(async () => {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  seedMember(db, PRIYA, "Priya");

  // The household's own money, so the screens have something ordinary to show.
  const joint = createAccount(db, ravi, {
    name: "Joint current", kind: "budget", subtype: "savings",
    openingDate: "2026-01-01", openingBalance: rupees(2_00_000),
  });
  const shared = createGroup(db, ravi, "Everyday");
  const groceries = createCategory(db, ravi, { groupId: shared.id, name: "Groceries" });
  setAssigned(db, ravi, monthOf(todayIST()), groceries.id, rupees(20_000) as Paise);
  createTransaction(db, ravi, {
    accountId: joint.id, amount: -rupees(1_200) as Paise, date: todayIST(),
    categoryId: groceries.id, payeeName: "DMart", cleared: true, ownerMemberId: RAVI,
  });

  // And Ravi's own, every kind of private thing the app has.
  const his = ensurePersonalBudget(db, RAVI, "Ravi");
  const secretAccount = createAccount(db, ravi, {
    name: SECRETS.account, kind: "budget", subtype: "savings",
    openingDate: "2026-01-01", openingBalance: rupees(3_00_000),
    holderMemberId: RAVI, visibility: "private", budgetId: his.id,
  });
  const hisGroup = createGroup(db, ravi, "Mine", "normal", his.id);
  const secretEnvelope = createCategory(db, ravi, {
    groupId: hisGroup.id, name: SECRETS.envelope,
  });
  setAssigned(db, ravi, monthOf(todayIST()), secretEnvelope.id, rupees(9_000) as Paise);
  createTransaction(db, ravi, {
    accountId: secretAccount.id, amount: -rupees(4_321) as Paise, date: todayIST(),
    categoryId: secretEnvelope.id, payeeName: SECRETS.payee, cleared: true, ownerMemberId: RAVI,
  });

  createLoan(db, ravi, {
    lender: SECRETS.loan, loanType: "personal", sanctioned: rupees(1_00_000),
    sanctionDate: "2026-01-01", interestModel: "reducing", annualRatePct: 13,
    tenureMonths: 24, currentOutstanding: rupees(1_00_000),
    repaymentAccountId: secretAccount.id, holderMemberId: RAVI, visibility: "private",
  });

  const arrangement = createFamilyLoan(db, ravi, {
    counterparty: SECRETS.arrangement, holderMemberId: RAVI, visibility: "private",
  });
  recordAdvance(db, ravi, {
    loanId: arrangement.id, amount: rupees(5_000) as Paise, date: todayIST(),
    fromAccountId: secretAccount.id,
  });

  // INSURANCE-1 · A private policy, due today so Overview and the tax page would name it.
  createPolicy(db, ravi, {
    insurer: SECRETS.policy, kind: "health", premium: rupees(31_000) as Paise, frequency: "yearly",
    nextDue: todayIST(), taxGroup: "80d-self", holderMemberId: RAVI, visibility: "private",
    categoryId: secretEnvelope.id,
  });

  /*
   * The review queue's own lists. Each read the whole household: an unfiled
   * expense, a reimbursable one, a statement line waiting for approval and a
   * broken reconciliation on Ravi's private account were all on Priya's
   * /review, by payee, narration and account name.
   */
  execute(
    db,
    `INSERT INTO transactions (id,account_id,date,amount,payee_id,category_id,is_split,cleared,
       owner_member_id,reimbursable,source,created_at,created_by,updated_at)
     VALUES ('tx-secret-unfiled',?,?,?,NULL,NULL,0,0,?,1,'manual',?,?,?)`,
    secretAccount.id, todayIST(), -rupees(777), RAVI, nowIST(), RAVI, nowIST(),
  );
  execute(db, `INSERT INTO payees (id,name,created_at) VALUES ('payee-secret-unfiled',?,?)`,
    SECRETS.unfiled, nowIST());
  execute(db, `UPDATE transactions SET payee_id = 'payee-secret-unfiled' WHERE id = 'tx-secret-unfiled'`);
  execute(
    db,
    `INSERT INTO import_batches (id,source,adapter,account_id,file_name,member_id,created_at)
     VALUES ('batch-secret','file','csv',?,?,?,?)`,
    secretAccount.id, SECRETS.statementFile, RAVI, nowIST(),
  );
  execute(
    db,
    `INSERT INTO staged_transactions (id,batch_id,account_id,date,amount,raw_narration,status,created_at)
     VALUES ('staged-secret','batch-secret',?,?,?,?,'pending',?)`,
    secretAccount.id, todayIST(), -rupees(333), SECRETS.statementLine, nowIST(),
  );
  execute(
    db,
    `INSERT INTO reconciliations (id,account_id,as_of,bank_balance,app_balance,created_at,
       created_by,broken_at,broken_reason)
     VALUES ('recon-secret',?,?,0,0,?,?,?,'edited')`,
    secretAccount.id, todayIST(), nowIST(), RAVI, nowIST(),
  );

  /*
   * An account of Ravi's the household may see, in his own budget, whose
   * spending is filed to his private envelope. The account is visible; the
   * envelope is not, and memberScope hides every transaction filed to it.
   */
  const visibleOfHis = createAccount(db, ravi, {
    name: "Ravi's shared savings", kind: "budget", subtype: "savings",
    openingDate: "2026-01-01", openingBalance: rupees(50_000),
    holderMemberId: RAVI, budgetId: his.id,
  });
  visibleOfHisId = visibleOfHis.id;
  createTransaction(db, ravi, {
    accountId: visibleOfHis.id, amount: -rupees(1_234) as Paise, date: todayIST(),
    categoryId: secretEnvelope.id, payeeName: "Cafe", cleared: true, ownerMemberId: RAVI,
  });

  // A rule about the private envelope, which is how the learning feature leaked.
  execute(
    db,
    `INSERT INTO rules (id,name,stage,conditions_json,actions_json,enabled,proposed,created_at)
     VALUES (?,?,?,?,?,1,1,?)`,
    "rule-secret", `${SECRETS.payee} → ${SECRETS.envelope}`, "default",
    JSON.stringify([{ field: "narration", op: "contains", value: SECRETS.payee }]),
    JSON.stringify([{ type: "setCategory", categoryId: secretEnvelope.id }]),
    nowIST(),
  );

  // Priya is looking. She can see none of the above.
  app = await startTestApp(db, { memberId: PRIYA });
  paths = sweepablePaths();
});

after(async () => {
  assert.deepEqual(app.failures, [], "a screen 500ed during the sweep");
  await app.close();
});

/**
 * Every GET route the app serves that renders a page for a person, taken from
 * the router itself so the list cannot fall behind. Parameterised routes are
 * left out: they address one thing, and a thing Priya cannot see answers
 * not-found anyway — which `privacy-by-url.test.ts` checks directly.
 */
function sweepablePaths(): string[] {
  const app = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "app.ts"), "utf8",
  );
  const skip = new Set([
    "/signin", "/signout", "/auth/google", "/auth/google/callback", "/gmail/callback",
    "/gmail/connect", "/healthz", "/export.csv", "/export.json", "/net-worth.csv",
    "/query.csv", "/portfolio/holdings.csv", "/portfolio/lots.csv", "/portfolio/prices.csv",
  ]);
  return [...new Set(
    [...app.matchAll(/router\.get\(\s*"([^"]+)"/g)].map((m) => m[1]!),
  )].filter((p) => !p.includes(":") && !skip.has(p)).sort();
}

describe("15 · nobody sees anybody else's anything, on any screen", () => {
  test("the sweep covers most of the app", () => {
    assert.ok(paths.length > 25, `only ${paths.length} screens swept`);
  });

  for (const [what, secret] of Object.entries(SECRETS)) {
    test(`no screen shows Priya Ravi's private ${what}`, async () => {
      const leaked: string[] = [];
      for (const path of paths) {
        const res = await app.get(path);
        if (res.status !== 200) continue;
        if ((await res.text()).includes(secret)) leaked.push(path);
      }
      assert.deepEqual(
        leaked, [],
        `"${secret}" is in Ravi's own budget and these screens showed it to Priya: ` +
        leaked.join(", "),
      );
    });
  }

  test("and the exports do not either", async () => {
    // Deliberately separate: an export is a file somebody carries off, so it is
    // the worst place for this and the easiest one to forget.
    for (const path of ["/query.csv", "/net-worth.csv"]) {
      const body = await (await app.get(path)).text();
      for (const secret of Object.values(SECRETS)) {
        assert.ok(!body.includes(secret), `${path} carries "${secret}" off the machine`);
      }
    }
  });
});

describe("15 · the places a sweep of plain paths cannot reach", () => {
  test("a visible account's register leaves out rows filed to a private envelope", async () => {
    const res = await app.get(`/accounts/${visibleOfHisId}`);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.ok(!body.includes(SECRETS.envelope), "the register names Ravi's private envelope");
    // Every row it does list opens: nothing links to a transaction page that 404s.
    for (const [, id] of body.matchAll(/href="\/transaction\/([^"]+)"/g)) {
      assert.equal((await app.get(`/transaction/${id}`)).status, 200, `row ${id} links to a 404`);
    }
    // Ravi still sees his own row, envelope and all.
    const his = await startTestApp(app.db, { memberId: RAVI });
    try {
      const own = await (await his.get(`/accounts/${visibleOfHisId}`)).text();
      assert.ok(own.includes(SECRETS.envelope), "the register hides Ravi's own envelope from Ravi");
      assert.deepEqual(his.failures, []);
    } finally {
      await his.close();
    }
  });

  test("another member's statement line cannot be approved, dismissed or merged", async () => {
    for (const verb of ["approve", "reject", "merge"]) {
      const res = await app.post(`/review/${verb}`, { staged_id: "staged-secret" });
      assert.equal(res.status, 404, `/review/${verb} acted on Ravi's private statement line`);
    }
    const row = app.db.prepare(`SELECT status FROM staged_transactions WHERE id = 'staged-secret'`)
      .get() as { status: string };
    assert.equal(row.status, "pending");
  });

  test("another member's import cannot be undone", async () => {
    // The history hid the batch; the undo button's route took its id anyway.
    const res = await app.post("/import/undo", { batch_id: "batch-secret" });
    assert.equal(res.status, 404, "/import/undo undid Ravi's private statement");
    const batch = app.db.prepare(`SELECT undone_at FROM import_batches WHERE id = 'batch-secret'`)
      .get() as { undone_at: string | null };
    assert.equal(batch.undone_at, null);
    const line = app.db.prepare(`SELECT status FROM staged_transactions WHERE id = 'staged-secret'`)
      .get() as { status: string };
    assert.equal(line.status, "pending");
  });

  test("the badge counts what the review page shows the same reader", async () => {
    const mine = reviewCount(app.db, RAVI);
    const hers = reviewCount(app.db, PRIYA);
    // Ravi's pending statement line, unfiled expense and broken checkpoint.
    assert.ok(mine - hers >= 3, `Priya's badge ${hers} counts Ravi's queue (his: ${mine})`);
  });
});

describe("15 · and the holder still sees their own", () => {
  test("every private thing is visible to Ravi somewhere", async () => {
    const db = freshDb();
    seedMember(db, RAVI, "Ravi");
    const his = ensurePersonalBudget(db, RAVI, "Ravi");
    const account = createAccount(db, ravi, {
      name: SECRETS.account, kind: "budget", subtype: "savings",
      openingDate: "2026-01-01", openingBalance: rupees(3_00_000),
      holderMemberId: RAVI, visibility: "private", budgetId: his.id,
    });
    createLoan(db, ravi, {
      lender: SECRETS.loan, loanType: "personal", sanctioned: rupees(1_00_000),
      sanctionDate: "2026-01-01", interestModel: "reducing", annualRatePct: 13,
      tenureMonths: 24, currentOutstanding: rupees(1_00_000),
      repaymentAccountId: account.id, holderMemberId: RAVI, visibility: "private",
    });
    createFamilyLoan(db, ravi, {
      counterparty: SECRETS.arrangement, holderMemberId: RAVI, visibility: "private",
    });
    createPolicy(db, ravi, {
      insurer: SECRETS.policy, kind: "health", premium: rupees(31_000) as Paise, frequency: "yearly",
      holderMemberId: RAVI, visibility: "private",
    });

    const mine = await startTestApp(db, { memberId: RAVI });
    try {
      const seen = [
        [SECRETS.account, `/accounts?budget=${encodeURIComponent(his.id)}`],
        [SECRETS.loan, "/loans"],
        [SECRETS.arrangement, "/family"],
        [SECRETS.policy, "/insurance"],
      ] as const;
      for (const [secret, path] of seen) {
        const body = await (await mine.get(path)).text();
        assert.ok(body.includes(secret), `${path} hides Ravi's own ${secret} from Ravi`);
      }
      assert.deepEqual(mine.failures, []);
    } finally {
      await mine.close();
    }
  });
});

/*
 * PRIV-61 (weekly 16-12, web proposal 3) · The kinds of private thing the
 * sweep above does not plant, and every `:param` route filled in turn with each
 * of their ids, as a member and as a view-only member. Ravi reads the plain
 * screens too, which proves each plant shows somewhere.
 */
describe("15 · every kind of private thing, by every route and every id", () => {
  const VANI = "m-vani";
  const KINDS = {
    chit: "Pangolin Chit", gift: "Quokka Gifter", jewel: "Marmoset Mala", goal: "Capybara Goal",
    schedule: "Wombat Schedule", fund: "Tarsier Fund", demat: "Tarsier Demat", flat: "Ocelot Flat",
    scenario: "Lemur Scenario", fd: "Dugong FD", account: "Zzyzx Private Account",
  } as const;
  const ids: string[] = [];
  let priya: TestApp, vani: TestApp, his: TestApp;

  before(async () => {
    const db = freshDb();
    seedMember(db, RAVI, "Ravi"); seedMember(db, PRIYA, "Priya"); seedMember(db, VANI, "Vani");
    const budget = ensurePersonalBudget(db, RAVI, "Ravi");
    const acc = createAccount(db, ravi, {
      name: KINDS.account, kind: "budget", subtype: "savings", openingDate: "2026-01-01",
      openingBalance: rupees(3_00_000), holderMemberId: RAVI, visibility: "private", budgetId: budget.id,
    });
    const env = createCategory(db, ravi, { groupId: createGroup(db, ravi, "Mine", "normal", budget.id).id, name: "Secret Env Qq" });
    const t = createTransaction(db, ravi, { accountId: acc.id, amount: -rupees(100) as Paise, categoryId: env.id, payeeName: "Secret Payee Qq" });
    ids.push(acc.id, env.id, t.id);
    ids.push(createChit(db, ravi, {
      name: KINDS.chit, chitValue: rupees(1_00_000) as Paise, membersCount: 20, startMonth: monthOf(todayIST()),
      holderMemberId: RAVI, visibility: "private",
    }).id);
    ids.push(createGift(db, ravi, {
      direction: "given", person: KINDS.gift, date: todayIST(), amount: rupees(1001) as Paise, holderMemberId: RAVI, visibility: "private",
    }).id);
    ids.push(addJewellery(db, ravi, {
      name: KINDS.jewel, karat: 22, grossMg: 10000, netMg: 9000, kept: "home", ownerMemberId: RAVI, visibility: "private",
      purchaseDate: "2026-01-01", cost: rupees(50000) as Paise,
    }).id);
    ids.push(createGoal(db, ravi, { name: KINDS.goal, targetAmount: rupees(10000) as Paise, budgetId: budget.id }).id);
    ids.push(createSchedule(db, ravi, {
      name: KINDS.schedule, accountId: acc.id, categoryId: env.id, amount: -rupees(500) as Paise, recurrence: "monthly", nextDue: todayIST(),
    } as never).id);
    ids.push(createScenario(db, ravi, { name: KINDS.scenario }).id);
    const demat = createAssetAccount(db, ravi, { name: KINDS.demat, subtype: "investment", holderMemberId: RAVI, visibility: "private" });
    const inst = findOrCreateInstrument(db, ravi, { name: KINDS.fund, kind: "mutual-fund", provider: "manual" });
    // Bought before 2018, so the grandfathering screens have something of his to name.
    recordPurchase(db, ravi, { accountId: demat.id, instrumentId: inst.id, tradeDate: "2017-08-01", price: price(10), units: units(100) });
    ids.push(demat.id, inst.id);
    for (const r of queryAll<{ id: string }>(db, `SELECT id FROM holdings UNION ALL SELECT id FROM lots`)) ids.push(r.id);
    ids.push(createAssetAccount(db, ravi, {
      name: KINDS.flat, subtype: "physical", holderMemberId: RAVI, visibility: "private",
      openingValue: rupees(5000000) as Paise, asOf: "2026-01-01",
    }).id);
    const fd = createAccount(db, ravi, {
      name: KINDS.fd, kind: "tracking", subtype: "fixed-deposit", openingDate: "2026-01-01",
      openingBalance: rupees(100000), holderMemberId: RAVI, visibility: "private",
    });
    setDepositTerms(db, ravi, fd.id, { kind: "fd", principal: rupees(100000) as Paise, rateBp: 700, startDate: "2026-01-01", maturityDate: "2027-01-01" });
    ids.push(fd.id);
    setMemberRole(db, ravi, VANI, "viewer");
    priya = await startTestApp(db, { memberId: PRIYA });
    vani = await startTestApp(db, { memberId: VANI });
    his = await startTestApp(db, { memberId: RAVI });
  });
  after(async () => {
    assert.deepEqual([...priya.failures, ...vani.failures, ...his.failures], [], "a screen 500ed during the sweep");
    await priya.close(); await vani.close(); await his.close();
  });

  const routes = () => [...new Set([...readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "app.ts"), "utf8",
  ).matchAll(/router\.get\(\s*"([^"]+)"/g)].map((m) => m[1]!))]
    .filter((r) => !/signout|callback|gmail\/connect|auth\//.test(r));

  test("Ravi sees each of them somewhere, so the plants worked", async () => {
    const seen = new Set<string>();
    for (const route of routes().filter((r) => !r.includes(":"))) {
      const body = await (await his.get(route)).text();
      for (const [kind, name] of Object.entries(KINDS)) if (body.includes(name)) seen.add(kind);
    }
    assert.deepEqual(Object.keys(KINDS).filter((k) => !seen.has(k)), []);
  });

  test("neither a member nor a view-only member is shown any of them, at any id", async () => {
    const leaks: string[] = [];
    for (const [who, app] of [["Priya", priya], ["Vani", vani]] as const) {
      for (const route of routes()) {
        const paths = route.includes(":")
          ? ids.map((id) => route.replace(/:month/g, monthOf(todayIST())).replace(/:fy/g, "2026").replace(/:\w+/g, encodeURIComponent(id)))
          : [route];
        for (const path of paths) {
          const res = await app.get(path);
          const body = await res.text();
          for (const [kind, name] of Object.entries(KINDS)) {
            if (body.includes(name)) leaks.push(`${who} ${res.status} ${path} -> ${kind}`);
          }
        }
      }
    }
    assert.deepEqual(leaks, []);
  });
});
