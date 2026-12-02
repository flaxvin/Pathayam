/**
 * UI-12 · Spending from another member's private account into a shared
 * envelope.
 *
 * Arun (his own budget, a private account) paid ₹2,499 and ₹1,111 for the
 * household and filed both to the household's Personal envelope, which the
 * design allows: his commitment to the household covers it. Meera's budget
 * said Personal spent ₹6,010, but her Explain listed only her own ₹2,400,
 * Reports and Query showed Personal ₹2,400, and the Overview's "Spent this
 * month" left Arun's ₹3,610 out. Now each of them carries one unnamed line per
 * hidden source, so the figures reconcile, and nothing about Arun's account
 * reaches Meera's screens: not its name, payee, memo, the single amounts or
 * the days.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rupees, formatPaise } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { todayIST, monthOf, formatDate } from "../core/dates.ts";
import type { DB } from "../db/db.ts";
import { createAccount } from "../domain/accounts.ts";
import { ensurePersonalBudget } from "../domain/budgets.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { createTransaction } from "../domain/transactions.ts";
import { queryTransactions, hiddenSourceRows, envelopeSpendByMonth } from "../domain/reports.ts";
import { freshDb, seedMember, startTestApp, type TestApp } from "./harness.test-data.ts";

const MEERA = "m-meera";
const ARUN = "m-arun";
const meera: Actor = { memberId: MEERA, source: "ui" };
const arun: Actor = { memberId: ARUN, source: "ui" };
const month = monthOf(todayIST());
const day = (d: number) => `${month}-${String(Math.min(d, Number(todayIST().slice(8)))).padStart(2, "0")}`;

// Everything here belongs to Arun's private account and must never reach Meera.
const SECRETS = ["Quokkabank Private", "Zzyzx Gadgets", "Ptarmigan memo", "2,499", "1,111", "····7731"];

let db: DB;
let personal: string;
let asMeera: TestApp;
let asArun: TestApp;

before(async () => {
  db = freshDb();
  seedMember(db, MEERA, "Meera");
  seedMember(db, ARUN, "Arun");
  const sbi = createAccount(db, meera, {
    name: "SBI", kind: "budget", subtype: "savings", openingDate: `${month}-01`, openingBalance: rupees(50_000),
  }).id;
  const own = ensurePersonalBudget(db, ARUN, "Arun").id;
  const hisBank = createAccount(db, arun, {
    name: "Quokkabank Private", kind: "budget", subtype: "savings", last4: "7731",
    openingDate: `${month}-01`, openingBalance: rupees(20_000),
    holderMemberId: ARUN, visibility: "private", budgetId: own,
  }).id;
  const everyday = createGroup(db, meera, "Everyday").id;
  personal = createCategory(db, meera, { groupId: everyday, name: "Personal" }).id;

  createTransaction(db, meera, { accountId: sbi, amount: rupees(-2_400), categoryId: personal, date: day(1), payeeName: "Chemist" });
  createTransaction(db, arun, {
    accountId: hisBank, amount: rupees(-2_499), categoryId: personal, date: day(1),
    payeeName: "Zzyzx Gadgets", memo: "Ptarmigan memo",
  });
  createTransaction(db, arun, { accountId: hisBank, amount: rupees(-1_111), categoryId: personal, date: day(2) });

  asMeera = await startTestApp(db, { memberId: MEERA });
  asArun = await startTestApp(db, { memberId: ARUN });
});

after(async () => {
  await asMeera.close();
  await asArun.close();
});

const noSecrets = (where: string, text: string) => {
  for (const s of SECRETS) assert.ok(!text.includes(s), `${where} shows "${s}"`);
};

test("Explain lists the ₹3,610 as one unnamed line, so its lines add up to ₹6,010", async () => {
  const page = await (await asMeera.get(`/explain/category/${personal}?month=${month}`)).text();
  assert.match(page, /₹6,010 spent/);
  assert.match(page, /₹3,610 spent from another member(&#39;|')s private account/);
  assert.equal(page.match(/another member(&#39;|')s private account/g)?.length, 1, "one line for one source");
  noSecrets("Explain", page);
});

test("Reports put Personal at ₹6,010, as the budget does", async () => {
  const page = await (await asMeera.get("/reports?period=this-month")).text();
  assert.match(page, /₹6,010/);
  noSecrets("Reports", page);
});

test("Query and its CSV total ₹6,010 with a month line for the hidden part", async () => {
  const page = await (await asMeera.get(`/query?period=this-month&category=${personal}`)).text();
  assert.match(page, /-₹6,010/);
  assert.match(page, /Spent from another member(&#39;|')s private account/);
  noSecrets("Query", page);
  // Meera's own row is on day(1); the day of Arun's later row is not shown.
  const table = /<h2>Transactions<\/h2>[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
  assert.match(table, /Spent from another member/);
  if (day(2) !== day(1)) assert.ok(!table.includes(formatDate(day(2) as never)), "the hidden row's day");
  const csv = await (await asMeera.get(`/query.csv?period=this-month&category=${personal}`)).text();
  const total = csv.split("\n").slice(1).reduce((sum, line) => {
    const cells = line.split(",");
    return sum + Number(cells[5]);
  }, 0);
  assert.equal(Math.round(total * 100), rupees(-6_010));
  noSecrets("Query CSV", csv);

  // An account or text filter asks about details a total cannot answer.
  assert.equal(hiddenSourceRows(db, { viewerMemberId: MEERA, text: "Zzyzx" }).length, 0);
  assert.equal(hiddenSourceRows(db, { viewerMemberId: MEERA, accountIds: ["x"] }).length, 0);
});

test("the Overview's spent this month counts it", () => {
  assert.equal(envelopeSpendByMonth(db, `${month}-01`, todayIST(), undefined, MEERA).at(-1)?.spent, rupees(6_010));
});

test("Arun sees his own rows as rows, and no hidden line of his own spending", async () => {
  const rows = queryTransactions(db, { viewerMemberId: ARUN, categoryIds: [personal] });
  assert.equal(rows.length, 3);
  assert.equal(hiddenSourceRows(db, { viewerMemberId: ARUN, categoryIds: [personal] }).length, 0);
  const page = await (await asArun.get(`/explain/category/${personal}?month=${month}`)).text();
  assert.doesNotMatch(page, /another member(&#39;|')s private account/);
  assert.match(page, new RegExp(formatPaise(rupees(2_499)).replace(/[₹,]/g, ".")));
});
