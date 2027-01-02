/**
 * Non-interference, as a differential: two households built the same way, one
 * with and one without Ravi's private things (a private budget, account,
 * envelope, payee, schedule, goal, what-if, a demat holding a fund the
 * household also holds, a flat, a deposit at the household deposit's bank with
 * Form 121 marked, a policy, a loan, a gift, jewellery, a chit with a win,
 * private pay to the shared helper, the shared chit's prize into his private
 * account, a stay abroad, a tax payment, an AIS import).
 *
 * Every GET route in src/app.ts, with the shared ids in every `:param`, the
 * exports, and every AI tool, is fetched from both as Priya (a full member)
 * and as Vani (view only). What they are shown must be the same, byte for byte
 * once ids and clock times are normalised, except for the differences listed
 * in ALLOWED, each of which is a decision written down where it was made.
 *
 * Marker strings (privacy-sweep.test.ts) catch a private name on a page. This
 * catches what has no name: a sum, a count, a row more or fewer. It found
 * WEB-70 on its first run (the weekly pass of 23-12-2026).
 *
 * A new difference fails the test with the lines that differ. Either it is a
 * leak to fix, or a decision to add to ALLOWED with its reason.
 * Every name and figure is invented.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import type { Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { todayIST, monthOf, nowIST } from "../core/dates.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory, setAssigned } from "../domain/budget.ts";
import { createTransaction } from "../domain/transactions.ts";
import { ensurePersonalBudget } from "../domain/budgets.ts";
import { createChit, recordChitWin, recordChitMonth } from "../domain/chits.ts";
import { createGift } from "../domain/gifts.ts";
import { addJewellery } from "../domain/jewellery.ts";
import { createGoal } from "../domain/goals.ts";
import { createSchedule } from "../domain/schedules.ts";
import { createScenario } from "../domain/forecast.ts";
import { createAssetAccount, findOrCreateInstrument, recordPurchase } from "../domain/assets.ts";
import { setDepositTerms } from "../domain/deposits.ts";
import { setForm121 } from "../domain/deposit-tds.ts";
import { createHelper, addHelperEntry } from "../domain/helpers.ts";
import { createPolicy } from "../domain/insurance.ts";
import { createLoan } from "../domain/loans.ts";
import { addStay } from "../domain/residency.ts";
import { addTaxPayment } from "../domain/tax.ts";
import { units, price } from "../portfolio/holdings.ts";
import { execute, type DB } from "../db/db.ts";
import { mintToken } from "../auth/tokens.ts";
import { setMemberRole } from "../auth/sessions.ts";

const RAVI = "m-ravi", PRIYA = "m-priya", VANI = "m-vani";
const ravi: Actor = { memberId: RAVI, source: "ui" };
const priyaA: Actor = { memberId: PRIYA, source: "ui" };
const today = todayIST();
const month = monthOf(today);

/** The two households, for a probe that wants to aim something else at them. */
export const buildForProbe = (w: boolean) => build(w);
function build(withPrivate: boolean): { db: DB; shared: Record<string, string> } {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi"); seedMember(db, PRIYA, "Priya"); seedMember(db, VANI, "Vani");
  const joint = createAccount(db, ravi, { name: "Joint current", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: rupees(2_00_000) });
  const g = createGroup(db, ravi, "Everyday");
  const groceries = createCategory(db, ravi, { groupId: g.id, name: "Groceries" });
  const wages = createCategory(db, ravi, { groupId: g.id, name: "Wages" });
  setAssigned(db, ravi, month, groceries.id, rupees(20_000) as Paise);
  createTransaction(db, ravi, { accountId: joint.id, amount: -rupees(1_200) as Paise, date: today, categoryId: groceries.id, payeeName: "DMart", cleared: true, ownerMemberId: RAVI });
  const maidTxn = createTransaction(db, ravi, { accountId: joint.id, amount: -rupees(8_000) as Paise, date: today, categoryId: wages.id, payeeName: "Lakshmi", cleared: true, ownerMemberId: RAVI });
  const payeeId = (db.prepare(`SELECT payee_id AS p FROM transactions WHERE id = ?`).get(maidTxn.id) as { p: string }).p;
  const helper = createHelper(db, ravi, { name: "Lakshmi", role: "cook", payeeId, payDay: 1, startedOn: "2026-06-01", monthlyPay: rupees(8000) as Paise });
  addHelperEntry(db, ravi, helper.id, { date: today, kind: "paid", amount: rupees(8000) as Paise, transactionId: maidTxn.id });
  const hfd = createAccount(db, ravi, { name: "SBI FD shared", kind: "tracking", subtype: "fixed-deposit", openingDate: "2026-04-01", openingBalance: rupees(500000), holderMemberId: PRIYA });
  setDepositTerms(db, ravi, hfd.id, { kind: "fd", principal: rupees(500000) as Paise, rateBp: 700, startDate: "2026-04-01", maturityDate: "2028-04-01", bank: "SBI" } as never);
  const hchit = createChit(db, ravi, { name: "Household chit", chitValue: rupees(5_00_000) as Paise, membersCount: 20, startMonth: "2026-06" });
  recordChitWin(db, ravi, hchit.id, { monthNo: 3, bidDiscount: rupees(75000) as Paise });
  const pchit = createChit(db, priyaA, { name: "Priya chit", chitValue: rupees(2_00_000) as Paise, membersCount: 20, startMonth: "2026-06", holderMemberId: PRIYA, visibility: "private" });
  recordChitWin(db, priyaA, pchit.id, { monthNo: 3, bidDiscount: rupees(20000) as Paise });
  const demat = createAssetAccount(db, ravi, { name: "Shared Demat", subtype: "investment" });
  const inst = findOrCreateInstrument(db, ravi, { name: "Shared Fund", kind: "mutual-fund", provider: "manual" });
  recordPurchase(db, ravi, { accountId: demat.id, instrumentId: inst.id, tradeDate: "2024-08-01", price: price(10), units: units(100) });
  createLoan(db, ravi, { lender: "Shared Bank", loanType: "personal", sanctioned: rupees(1_00_000), sanctionDate: "2026-01-01", interestModel: "reducing", annualRatePct: 13, tenureMonths: 24, currentOutstanding: rupees(1_00_000), repaymentAccountId: joint.id });
  setMemberRole(db, ravi, VANI, "viewer");

  if (withPrivate) {
    const his = ensurePersonalBudget(db, RAVI, "Ravi");
    const acc = createAccount(db, ravi, { name: "Zzyzx Private Account", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: rupees(3_13_370), holderMemberId: RAVI, visibility: "private", budgetId: his.id });
    const hg = createGroup(db, ravi, "Mine", "normal", his.id);
    const env = createCategory(db, ravi, { groupId: hg.id, name: "Secret Env Qq" });
    setAssigned(db, ravi, month, env.id, rupees(9_000) as Paise);
    createTransaction(db, ravi, { accountId: acc.id, amount: -rupees(4321) as Paise, categoryId: env.id, payeeName: "Secret Payee Qq", date: today });
    // PRIV-60: pay to the shared helper from the private account
    const t2 = createTransaction(db, ravi, { accountId: acc.id, amount: -rupees(7313) as Paise, categoryId: env.id, payeeName: "Lakshmi", date: today });
    addHelperEntry(db, ravi, helper.id, { date: today, kind: "paid", amount: rupees(7313) as Paise, transactionId: t2.id });
    // private chit, won the same month as others; prize into the private account
    const c = createChit(db, ravi, { name: "Pangolin Chit", chitValue: rupees(1_00_000) as Paise, membersCount: 20, startMonth: "2026-06", holderMemberId: RAVI, visibility: "private" });
    recordChitWin(db, ravi, c.id, { monthNo: 3, bidDiscount: rupees(10000) as Paise });
    recordChitMonth(db, ravi, c.id, { monthNo: 1, dividend: 0 as Paise, paid: rupees(5000) as Paise, paidOn: null });
    // household chit's prize into the private account
    createTransaction(db, ravi, { accountId: acc.id, amount: rupees(425000) as Paise, date: today, memo: "Chit prize: Household chit, month 3", ownerMemberId: RAVI });
    createGift(db, ravi, { direction: "given", person: "Quokka Gifter", date: today, amount: rupees(1001) as Paise, holderMemberId: RAVI, visibility: "private" });
    addJewellery(db, ravi, { name: "Marmoset Mala", karat: 22, grossMg: 10000, netMg: 9000, kept: "home", ownerMemberId: RAVI, visibility: "private", purchaseDate: "2026-01-01", cost: rupees(50000) as Paise });
    createGoal(db, ravi, { name: "Capybara Goal", targetAmount: rupees(10000) as Paise, budgetId: his.id });
    createSchedule(db, ravi, { name: "Wombat Schedule", accountId: acc.id, categoryId: env.id, amount: -rupees(500) as Paise, recurrence: "monthly", nextDue: today } as never);
    createScenario(db, ravi, { name: "Lemur Scenario" });
    const pd = createAssetAccount(db, ravi, { name: "Tarsier Demat", subtype: "investment", holderMemberId: RAVI, visibility: "private" });
    const pi = findOrCreateInstrument(db, ravi, { name: "Tarsier Fund", kind: "mutual-fund", provider: "manual" });
    recordPurchase(db, ravi, { accountId: pd.id, instrumentId: pi.id, tradeDate: "2017-08-01", price: price(10), units: units(100) });
    recordPurchase(db, ravi, { accountId: pd.id, instrumentId: inst.id, tradeDate: "2023-08-01", price: price(10), units: units(55) });
    createAssetAccount(db, ravi, { name: "Ocelot Flat", subtype: "physical", holderMemberId: RAVI, visibility: "private", openingValue: rupees(5000000) as Paise, asOf: "2026-01-01" });
    const fd = createAccount(db, ravi, { name: "Dugong FD", kind: "tracking", subtype: "fixed-deposit", openingDate: "2026-04-01", openingBalance: rupees(900000), holderMemberId: RAVI, visibility: "private" });
    setDepositTerms(db, ravi, fd.id, { kind: "fd", principal: rupees(900000) as Paise, rateBp: 700, startDate: "2026-04-01", maturityDate: "2028-04-01", bank: "SBI" } as never);
    setForm121(db, ravi, fd.id, 2026);
    createPolicy(db, ravi, { insurer: "Gryphon Private Assurance", kind: "health", premium: rupees(31_000) as Paise, frequency: "yearly", nextDue: today, taxGroup: "80d-self", holderMemberId: RAVI, visibility: "private" } as never);
    createLoan(db, ravi, { lender: "Xylophone Finance", loanType: "personal", sanctioned: rupees(1_00_000), sanctionDate: "2026-01-01", interestModel: "reducing", annualRatePct: 13, tenureMonths: 24, currentOutstanding: rupees(1_00_000), repaymentAccountId: acc.id, holderMemberId: RAVI, visibility: "private" });
    addStay(db, RAVI, "2026-05-01", "2026-05-20");
    addTaxPayment(db, RAVI, { fy: 2026, kind: "advance", date: "2026-06-15", amount: rupees(73133) as Paise, note: "Narwhal challan" });
    execute(db, `INSERT INTO ais_imports (member_id, fy, imported_at, pan_checked) VALUES (?,?,?,1)`, RAVI, 2026, nowIST());
    execute(db, `INSERT INTO ais_lines (id, member_id, fy, section, category, code, label, source, amount, tds) VALUES ('ais1',?,?,'tds','salary','192','Salary','Axolotl Employer',7313300,731330)`, RAVI, 2026);
  }
  return { db, shared: { joint: joint.id, helper: helper.id, hchit: hchit.id, pchit: pchit.id, hfd: hfd.id, demat: demat.id } };
}

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "app.ts"), "utf8");
const gets = [...new Set([...src.matchAll(/router\.get\(\s*"([^"]+)"/g)].map((m) => m[1]!))];

/** Every id becomes U, and clock times are dropped. */
function normalise(text: string): string {
  // Every id reads the same. Numbering them by first appearance made the text
  // depend on the order of rows that tie (two transactions on one day sort by
  // their random ids), which differs from one build of the household to the next.
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "U")
    .replace(/\d{4}-\d\d-\d\dT[\d:.+Z-]+/g, "TS").replace(/\d\d:\d\d(:\d\d)?/g, "TM");
}

/**
 * A tool's answer with its records in a fixed order, so that two answers
 * holding the same records compare equal whichever way rows that tie came out.
 */
function unordered(text: string): string {
  return text.split(/(?<=\})\s*,\s*(?=\{)/).sort().join("\n");
}

/** What only Ravi's private things are called, or amount to. None may appear in a line that differs. */
const MARKERS = [
  "Zzyzx", "Secret Env Qq", "Secret Payee Qq", "Pangolin", "Quokka", "Marmoset", "Capybara", "Wombat",
  "Lemur", "Tarsier", "Ocelot", "Dugong", "Gryphon", "Xylophone", "Narwhal", "Axolotl",
  "3,13,370", "4,321", "7,313", "4,25,000", "73,133", "9,00,000", "50,00,000",
];

/**
 * The differences a full member is meant to see. `lines` are the only lines
 * that may differ on the page (either side); `whole` lets the page differ
 * freely. Either way no differing line may carry a marker.
 */
const ALLOWED: { path: RegExp; why: string; whole?: true; lines?: RegExp[] }[] = [
  {
    path: /^\/household$/, whole: true,
    why: "that another member keeps a budget of their own, and what they commit to the shared one, is the household's to know (15 §4A)",
  },
  {
    path: /^\/months\/\d{4}-\d\d\/close$/, whole: true,
    why: "the household's close reports what each member put in (15 §6.1)",
  },
  {
    path: /^\/ledgers\/help\/U?[0-9a-f-]+$/,
    why: "PRIV-60: pay handed over from a private account is said to exist, and not shown or counted",
    lines: [/^<p class="faint">Some pay was handed over from a member's private account\. It is private to that member, so it is not shown or counted here\.<\/p>$/],
  },
  {
    path: /^\/health$/,
    why: "Health counts the household's events (a known nit of 23-12-2026)",
    lines: [/^<div class="faint">Connected\. \d+ transactions, \d+ events\.<\/div>$/],
  },
  {
    path: /^\/activity(\?all=1)?$/,
    why: "Activity's filter lists kinds only another member has (a known nit), and an undo over a private later change is refused in words (WEB-70, then the forced-undo refusal)",
    lines: [
      /^<option value="[a-z-]+" >[a-z-]+<\/option>$/,
      /^<span class="faint" style="text-align:right;max-width:18rem">A later change to this is private to another member, so it cannot be undone here\. Ask them to undo theirs first\.<\/span>$/,
      // The rows it is refused on lose their button, which renumbers the ids after them…
      /^<form method="post" action="\/activity\/U\d+\/undo">$/,
      /^<button class="button-small" type="submit">Undo<\/button>$/,
      // …and their list of the household's own later changes.
      /^<li>\d\d-\d\d-\d{4} TM — Pay handed over ₹8,000 for Lakshmi, \d\d-\d\d-\d{4}<\/li>$/,
      /^<summary class="button-small">Undo — \d+ later changes?<\/summary>$/,
    ],
  },
];

/** The lines of each page the other does not have. */
function differing(a: string, b: string): { onlyA: string[]; onlyB: string[] } {
  const la = a.split("\n").map((l) => l.trim()), lb = b.split("\n").map((l) => l.trim());
  const sa = new Set(la), sb = new Set(lb);
  return { onlyA: la.filter((l) => !sb.has(l)), onlyB: lb.filter((l) => !sa.has(l)) };
}

const SKIP = /signout|callback|gmail\/connect|auth\/|healthz|^\/mcp/;
const EXTRA = [
  "/tax?fy=2026", "/tax?fy=2025", "/reports?months=12", "/net-worth?range=all", "/query?group=payee",
  "/query?group=account", "/export/analysis.json?months=12", "/fire", "/forecast", "/activity?all=1",
];

test("what a member or a viewer is shown does not depend on another member's private things", async () => {
  const A = build(false), B = build(true);
  const unexpected: string[] = [];
  for (const who of [PRIYA, VANI]) {
    const a = await startTestApp(A.db, { memberId: who }), b = await startTestApp(B.db, { memberId: who });
    try {
      const paths = new Map<string, string>();
      for (const r of gets) {
        if (SKIP.test(r)) continue;
        if (!r.includes(":")) { paths.set(r, r); continue; }
        for (const k of Object.keys(A.shared)) {
          const fill = (S: Record<string, string>) =>
            r.replace(/:month/g, month).replace(/:fy/g, "2026").replace(/:\w+/g, S[k]!);
          paths.set(fill(A.shared), fill(B.shared));
        }
      }
      for (const extra of EXTRA) paths.set(extra, extra);

      for (const [pa, pb] of paths) {
        const ra = await a.get(pa), rb = await b.get(pb);
        const ta = normalise(await ra.text()), tb = normalise(await rb.text());
        if (ra.status !== rb.status) {
          unexpected.push(`${who} ${pa}: status ${ra.status} without, ${rb.status} with`);
          continue;
        }
        if (ta === tb) continue;
        const { onlyA, onlyB } = differing(ta, tb);
        const allowed = who === PRIYA ? ALLOWED.find((entry) => entry.path.test(pa)) : undefined;
        const bad = [...onlyA.map((l) => `- ${l}`), ...onlyB.map((l) => `+ ${l}`)].filter((line) => {
          const text = line.slice(2);
          if (MARKERS.some((m) => text.includes(m))) return true;
          if (!allowed) return true;
          return !allowed.whole && !allowed.lines!.some((re) => re.test(text));
        });
        if (bad.length > 0) {
          unexpected.push(`${who} ${pa} (${ra.status}):\n${bad.slice(0, 12).map((l) => `    ${l.slice(0, 300)}`).join("\n")}`);
        }
      }
      assert.deepEqual([...a.failures, ...b.failures], [], `${who}: no page failed`);
    } finally {
      await a.close(); await b.close();
    }
  }
  assert.deepEqual(unexpected, [], "a page reads differently when another member has private things");
});

test("nor does what a member's AI connection is answered", async () => {
  const A = build(false), B = build(true);
  const a = await startTestApp(A.db, { memberId: PRIYA }), b = await startTestApp(B.db, { memberId: PRIYA });
  try {
    const token = (db: DB) => {
      const m = mintToken(db, { memberId: PRIYA, source: "ui" }, { name: "Claude Code", scope: "read", expiresInDays: 30 });
      execute(db, `UPDATE api_tokens SET for_ai = 1 WHERE id = ?`, m.token.id);
      return m.secret;
    };
    const sa = token(A.db), sb = token(B.db);
    const MODERN = "2026-07-28";
    const rpc = async (app: typeof a, secret: string, method: string, params: Record<string, unknown> = {}) => {
      const headers: Record<string, string> = {
        "Content-Type": "application/json", Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": MODERN, "Mcp-Method": method, Authorization: `Bearer ${secret}`,
      };
      if (typeof params.name === "string") headers["Mcp-Name"] = params.name;
      const res = await fetch(app.baseUrl + "/mcp", {
        method: "POST", headers,
        body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method,
          params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": MODERN } },
        }),
      });
      return await res.text();
    };
    const list = (JSON.parse(await rpc(b, sb, "tools/list")) as {
      result: { tools: { name: string; inputSchema?: { properties?: Record<string, unknown> } }[] };
    }).result.tools;
    assert.ok(list.length > 10, "the tools are listed");
    const from = `${month}-01`;
    const variants: Record<string, unknown>[] = [
      {}, { months: 12 }, { fy: 2026 }, { month }, { from, to: today }, { from, to: today, group_by: "payee" },
      { from, to: today, group_by: "account" }, { query: "Lakshmi" }, { text: "Lakshmi" }, { payee: "Lakshmi" },
      { what: "ready_to_assign" }, { loan_id: "no-such-loan" },
    ];
    const unexpected: string[] = [];
    let answered = 0;
    for (const t of list) {
      for (const v of variants) {
        const args: Record<string, unknown> = {};
        for (const k of Object.keys(v)) if (t.inputSchema?.properties?.[k]) args[k] = v[k];
        if (Object.keys(v).length > 0 && Object.keys(args).length === 0) continue;
        const ta = normalise(await rpc(a, sa, "tools/call", { name: t.name, arguments: args }));
        const tb = normalise(await rpc(b, sb, "tools/call", { name: t.name, arguments: args }));
        if (!ta.includes('"isError":true')) answered++;
        if (ta !== tb && unordered(ta) !== unordered(tb)) {
          let i = 0;
          while (i < ta.length && ta[i] === tb[i]) i++;
          unexpected.push(`${t.name} ${JSON.stringify(args)}\n    - ${ta.slice(Math.max(0, i - 100), i + 200)}\n    + ${tb.slice(Math.max(0, i - 100), i + 200)}`);
        }
      }
    }
    assert.ok(answered >= list.length, "most calls were answered, not refused");
    assert.deepEqual(unexpected, [], "a tool answers differently when another member has private things");
    assert.deepEqual([...a.failures, ...b.failures], []);
  } finally {
    await a.close(); await b.close();
  }
});
