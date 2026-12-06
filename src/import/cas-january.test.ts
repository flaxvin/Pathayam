/**
 * CASJAN · What the January statement needs, built before it arrives: folios
 * with nothing left folded away, deposits linked rather than duplicated, NPS
 * schemes under PFRDA's new names, and solution-oriented schemes merged
 * without a sale. Every name and figure here is invented.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { createAssetAccount, latestValuation } from "../domain/assets.ts";
import { createAccount, getAccount } from "../domain/accounts.ts";
import { setDepositTerms } from "../domain/deposits.ts";
import { continueSchemes } from "../domain/nps.ts";
import { netWorthStatement } from "../domain/networth.ts";
import { rupees } from "../core/money.ts";
import { queryAll } from "../db/db.ts";
import { parseCasText } from "./cas.ts";
import { planCasImport, applyCasPlan } from "./cas-plan.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };

function household() {
  const db = freshHousehold();
  const funds = createAssetAccount(db, ravi, { name: "Mutual funds", subtype: "investment", openingDate: "2026-01-01" }).id;
  return { db, funds };
}

describe("CASJAN-4 · folios with no units left", () => {
  const FOLIOS = `
Folio No: 1111
Sold Out Fund - Direct Plan - Growth
ISIN: INF000A01ZZ9
Closing Unit Balance: 0.000
Folio No: 2222
Still Held Fund - Direct Plan - Growth
ISIN: INF000A01YY8
05/12/2026  Purchase  5,000.00  100.000  50.0000  100.000
Closing Unit Balance: 100.000
Folio No: 3333
Emptied This Month Fund - Direct Plan - Growth
ISIN: INF000A01XX7
05/12/2026  Purchase  5,000.00  100.000  50.0000  100.000
20/12/2026  Redemption  5,100.00  100.000  51.0000  0.000
Closing Unit Balance: 0.000
`;

  test("a folio at nil with nothing new is marked; one emptied by this statement is not", () => {
    const { db, funds } = household();
    const plan = planCasImport(db, parseCasText(FOLIOS), funds, RAVI);
    assert.deepEqual(plan.schemes.map((s) => [s.scheme.folio, s.zeroBalance]), [
      ["1111", true], ["2222", false], ["3333", false],
    ]);
  });
});

describe("CASJAN-3 · the deposits reader, for a layout nobody has published", () => {
  test("headings in the plain ways of saying it, with a date or Account Aggregator note in either order", () => {
    for (const heading of [
      "Bank Deposits", "BANK DEPOSIT ACCOUNTS", "Fixed Deposits", "Term Deposits as on 31-01-2027",
      "Deposits held with Banks", "Summary of Bank Deposits",
      "Bank Deposits (through Account Aggregator)", "Deposit Accounts as on 31-01-2027 - via Account Aggregator",
      "Bank Deposits via Account Aggregator as on 31-01-2027",
    ]) {
      const s = parseCasText([
        heading,
        "Bank                 Account No.        Type              Balance",
        "Fictional Bank       XXXXXXXX4321       Fixed Deposit     1,00,000.00",
      ].join("\n"));
      assert.equal(s.deposits!.length, 1, heading);
    }
  });

  test("a fund or a sentence that mentions deposits is still not a heading", () => {
    for (const line of [
      "Fictional Banking and PSU Deposit Fund - Direct Growth",
      "Fixed Deposits are not covered by this statement",
    ]) {
      assert.equal(parseCasText(`${line}\n`).deposits!.length, 0, line);
    }
  });

  test("Account Aggregator's own words for the kinds, and its ISO dates", () => {
    const s = parseCasText([
      "Bank Deposits",
      "FIP Name           Masked Account Number   Account Type          Current Balance   Maturity Date",
      "Fictional Bank     XXXXXXXX4321            TERM_DEPOSIT          1,03,512.40       2028-06-15",
      "Fictional Bank     XXXXXXXX5555            RECURRING_DEPOSIT        24,000.00      2027-12-01",
      "Fictional Bank     XXXXXXXX7777            SAVINGS                  52,310.00",
    ].join("\n"));
    assert.deepEqual(s.deposits!.map((d) => [d.type, d.last4, d.balance, d.maturity]), [
      ["fd", "4321", 1_03_512_40, "2028-06-15"],
      ["rd", "5555", 24_000_00, "2027-12-01"],
      ["savings", "7777", 52_310_00, null],
    ]);
    assert.deepEqual(s.notRead, []);
  });

  test("what a deposit pays at maturity is never taken for its balance or its maturity date", () => {
    const s = parseCasText([
      "Bank Deposits as on 31-01-2027",
      "Bank            Account No.     Type            Principal      Maturity Date   Maturity Amount   Balance",
      "Fictional Bank  XXXXXX4321      Fixed Deposit   1,00,000.00    15-06-2028      1,15,860.00       1,03,512.40",
    ].join("\n"));
    const [fd] = s.deposits!;
    assert.equal(fd!.balance, 1_03_512_40);
    assert.equal(fd!.principal, 1_00_000_00);
    assert.equal(fd!.maturity, "2028-06-15");
  });

  test("a column this reader does not know keeps its cells to itself", () => {
    const s = parseCasText([
      "Bank Deposits as on 31-01-2027",
      "Bank            Account Holder        Account No.     Type            Balance",
      "Fictional Bank  RAVI KUMAR            XXXXXX4321      Fixed Deposit   1,03,512.40",
    ].join("\n"));
    assert.equal(s.deposits![0]!.bank, "Fictional Bank", "the holder's name is not part of the bank's");
  });

  test("Label : value blocks with AA's labels and a bracketed unit in the label", () => {
    const s = parseCasText([
      "Deposit Accounts (through Account Aggregator)",
      "FIP Name : Fictional Bank         Deposit Type : TERM_DEPOSIT",
      "Masked Account Number : XXXXXXXX6666",
      "Balance (₹) : 2,00,000.00         Maturity Amount : 2,31,000.00",
      "Maturity Date : 01-Apr-2027       Opening Date : 01-Apr-2025",
    ].join("\n"));
    assert.deepEqual(s.deposits!.map((d) => [d.bank, d.type, d.last4, d.balance, d.maturity]), [
      ["Fictional Bank", "fd", "6666", 2_00_000_00, "2027-04-01"],
    ]);
  });
});

describe("CASJAN-1 · a deposit already here without its number is linked, not added", () => {
  const CAS = [
    "BANK DEPOSITS AS ON 31-01-2027",
    "Bank                 Account No.        Type              Principal       Maturity       Balance",
    "Fictional Bank Ltd   XXXXXXXX4321       Fixed Deposit     1,00,000.00     15-06-2028     1,03,512.40",
  ].join("\n");

  function withFd(opts: { terms?: boolean; last4?: string; bank?: string; principal?: number } = {}) {
    const { db } = household();
    const fd = createAccount(db, ravi, {
      name: "Big FD", kind: "tracking", subtype: "fixed-deposit", institution: opts.bank ?? "Fictional Bank",
      last4: opts.last4 ?? null, openingDate: "2026-06-15", openingBalance: rupees(opts.principal ?? 1_00_000),
    }).id;
    if (opts.terms) {
      setDepositTerms(db, ravi, fd, {
        kind: "fd", principal: rupees(opts.principal ?? 1_00_000), rateBp: 710,
        startDate: "2026-06-15", maturityDate: "2028-06-15",
      }, "2026-06-15");
    }
    return { db, fd };
  }

  test("same bank and principal, valued by hand: offered as a link that takes the number and the balance", () => {
    const { db, fd } = withFd();
    const before = netWorthStatement(db, "2027-01-31").netWorth;
    const plan = planCasImport(db, parseCasText(CAS), null, RAVI);
    const [d] = plan.deposits!;
    assert.equal(d!.action, "link");
    assert.equal(d!.accountId, fd);
    assert.equal(d!.revalue, true);
    assert.match(d!.note, /Looks like your "Big FD": same bank, and it was opened with ₹1,00,000\. It will be given the last four digits 4321 and valued at this balance/);

    const result = applyCasPlan(db, ravi, plan, [], { deposits: [0] });
    assert.equal(result.depositsLinked, 1);
    assert.equal(result.depositsAdded, undefined);
    assert.equal(getAccount(db, fd)!.last4, "4321");
    assert.equal(latestValuation(db, fd, "2027-01-31")!.value, 1_03_512_40);
    assert.equal(queryAll(db, `SELECT 1 FROM accounts WHERE subtype = 'fixed-deposit'`).length, 1, "no second FD");
    assert.equal(netWorthStatement(db, "2027-01-31").netWorth - before, 3_512_40, "only the interest it has grown by");

    // The next statement finds it by its number.
    assert.equal(planCasImport(db, parseCasText(CAS), null, RAVI).deposits![0]!.action, "none");
  });

  test("an FD with terms: matched on maturity too, linked without a valuation (its terms value it)", () => {
    const { db, fd } = withFd({ terms: true });
    const [d] = planCasImport(db, parseCasText(CAS), null, RAVI).deposits!;
    assert.equal(d!.action, "link");
    assert.equal(d!.revalue, false);
    assert.match(d!.note, /it matures on 15-06-2028 and it was opened with/);
    assert.equal(d!.accountId, fd);
  });

  test("the person may say it is a different deposit, and it is added", () => {
    const { db, fd } = withFd();
    const plan = planCasImport(db, parseCasText(CAS), null, RAVI);
    const result = applyCasPlan(db, ravi, plan, [], { deposits: [0], depositsAsNew: [0] });
    assert.equal(result.depositsAdded, 1);
    assert.equal(getAccount(db, fd)!.last4, null);
    assert.equal(queryAll(db, `SELECT 1 FROM accounts WHERE subtype = 'fixed-deposit'`).length, 2);
  });

  test("not offered: another bank, another last four, or figures that agree on nothing", () => {
    for (const opts of [{ bank: "Other Bank" }, { last4: "9999" }, { principal: 50_000 }]) {
      const { db } = withFd(opts);
      const [d] = planCasImport(db, parseCasText(CAS), null, RAVI).deposits!;
      assert.equal(d!.action, "create", JSON.stringify(opts));
    }
  });

  test("two that both fit: neither is guessed, and the note names both", () => {
    const { db } = withFd();
    createAccount(db, ravi, {
      name: "Second FD", kind: "tracking", subtype: "fixed-deposit", institution: "Fictional Bank",
      openingDate: "2026-07-01", openingBalance: rupees(1_00_000),
    });
    const [d] = planCasImport(db, parseCasText(CAS), null, RAVI).deposits!;
    assert.equal(d!.action, "none");
    assert.match(d!.note, /Could be "Big FD" or "Second FD"/);
  });

  test("td 06-12 · two deposits in the statement, one FD here that fits both: neither is linked, the second is not lost", () => {
    const { db, fd } = withFd();
    const two = CAS + "\nFictional Bank Ltd   XXXXXXXX8765       Fixed Deposit     1,00,000.00     15-09-2028     1,02,100.00";
    const plan = planCasImport(db, parseCasText(two), null, RAVI);
    assert.equal(plan.deposits!.length, 2);
    // Linking both would give the one account 4321, then 8765, and add neither.
    assert.ok(plan.deposits!.filter((d) => d.action === "link" && d.accountId === fd).length <= 1,
      plan.deposits!.map((d) => `${d.action} ${d.note}`).join(" | "));
    applyCasPlan(db, ravi, plan, [], { deposits: [0, 1] });
    const fds = queryAll<{ last4: string | null }>(db, `SELECT last4 FROM accounts WHERE subtype = 'fixed-deposit'`);
    assert.ok(fds.length === 2 || fds.every((a) => a.last4 === null || a.last4 === "4321"),
      `each FD of the statement is its own account, or left for the person: ${JSON.stringify(fds)}`);
  });

  test("somebody else's private FD is never offered, nor named", () => {
    const { db } = household();
    createAccount(db, { memberId: PRIYA, source: "ui" }, {
      name: "Priya's FD", kind: "tracking", subtype: "fixed-deposit", institution: "Fictional Bank",
      openingDate: "2026-06-15", openingBalance: rupees(1_00_000), holderMemberId: PRIYA, visibility: "private",
    });
    const [d] = planCasImport(db, parseCasText(CAS), null, RAVI).deposits!;
    assert.notEqual(d!.action, "link");
    assert.equal(d!.accountId, null);
    assert.ok(!d!.note.includes("Priya"));
  });
});

describe("CASJAN-2 · NPS schemes under PFRDA's names from 01-12-2026", () => {
  const OLD = [
    "NPS-SP : KFIN                PRAN ID : 110099887766",
    "HOLDING STATEMENT AS ON 30-11-2026",
    "ALPHA PENSION FUND SCHEME E - TIER I      10,000.0000     50.0000",
    "ALPHA PENSION FUND SCHEME G - TIER I       5,000.0000     30.0000",
    "BETA PENSION FUND SCHEME E - TIER II       1,000.0000     40.0000",
  ].join("\n");
  const RENAMED = [
    "NPS-SP : KFIN                PRAN ID : 110099887766",
    "HOLDING STATEMENT AS ON 31-12-2026",
    "ALPHA NPS Bold Equity                     10,100.0000     51.0000",
    "ALPHA PENSION FUND SCHEME G - TIER I       5,000.0000     30.1000",
    "BETA NPS Steady Equity Tier II             1,000.0000     41.0000",
  ].join("\n");

  test("a name in the new form is read; with no tier printed it is Tier I, as the circular says", () => {
    const s = parseCasText(RENAMED);
    assert.deepEqual(s.nps![0]!.schemes.map((x) => [x.name, x.tier, x.pfm, x.schemeClass]), [
      ["ALPHA NPS Bold Equity", "I", "ALPHA", null],
      ["ALPHA PENSION FUND SCHEME G - TIER I", "I", null, "G"],
      ["BETA NPS Steady Equity Tier II", "II", "BETA", null],
    ]);
    assert.deepEqual(s.notRead, []);
  });

  test("an old-form name with no tier is still not guessed", () => {
    const s = parseCasText([
      "PRAN : 110011112222",
      "HOLDING STATEMENT AS ON 31-12-2026",
      "NPS TRUST- A/C GAMMA PENSION FUND SCHEME C        100.0000     20.0000",
    ].join("\n"));
    assert.ok(s.notRead!.some((n) => /No tier/.test(n.reason)));
  });

  test("a printed scheme ID is taken, and kept out of the name", () => {
    const s = parseCasText([
      "PRAN : 110011112222",
      "HOLDING STATEMENT AS ON 31-12-2026",
      "SM001003   ALPHA NPS Bold Equity       100.0000     20.0000",
    ].join("\n"));
    const [x] = s.nps![0]!.schemes;
    assert.equal(x!.schemeId, "SM001003");
    assert.equal(x!.name, "ALPHA NPS Bold Equity");
  });

  test("the renamed statement lands in the same account, says which scheme each was, and keeps their keys", () => {
    const { db } = household();
    const first = planCasImport(db, parseCasText(OLD), null, RAVI);
    applyCasPlan(db, ravi, first, [], { nps: [0] });
    const accountsBefore = queryAll(db, `SELECT id FROM accounts`).length;
    const keysBefore = queryAll<{ scheme: string; scheme_key: string }>(
      db, `SELECT scheme, scheme_key FROM nps_scheme_balances ORDER BY scheme`,
    );

    const plan = planCasImport(db, parseCasText(RENAMED), null, RAVI);
    const [p] = plan.nps!;
    assert.equal(p!.status, "update");
    assert.deepEqual(p!.renamedFrom, ["ALPHA PENSION FUND SCHEME E - TIER I", null, "BETA PENSION FUND SCHEME E - TIER II"]);
    applyCasPlan(db, ravi, plan, [], { nps: [0] });

    assert.equal(queryAll(db, `SELECT id FROM accounts`).length, accountsBefore, "no new account");
    const after = queryAll<{ scheme: string; scheme_key: string }>(
      db, `SELECT scheme, scheme_key FROM nps_scheme_balances WHERE as_of = '2026-12-31'`,
    );
    const keyOf = (name: string) => keysBefore.find((k) => k.scheme === name)!.scheme_key;
    assert.equal(after.find((r) => r.scheme === "ALPHA NPS Bold Equity")!.scheme_key, keyOf("ALPHA PENSION FUND SCHEME E - TIER I"));
    assert.equal(after.find((r) => r.scheme === "BETA NPS Steady Equity Tier II")!.scheme_key, keyOf("BETA PENSION FUND SCHEME E - TIER II"));
    assert.equal(new Set(after.map((r) => r.scheme_key)).size, 3);
  });
});

describe("CASJAN-2 · continueSchemes", () => {
  const prev = (scheme: string, tier: "I" | "II", pfm: string | null, schemeKey: string | null = null) =>
    ({ scheme, tier, pfm, schemeKey, schemeClass: null, units: 1, nav: 1, value: 1 }) as const;

  test("an ID matches across any rename, and replaces a name-made key once printed", () => {
    const c = continueSchemes(
      [prev("OLD NAME", "I", "ALPHA", "SM001001"), prev("KEEP", "I", "BETA")],
      [{ tier: "I", scheme: "ALPHA NPS New", pfm: "ALPHA", schemeId: "SM001001" }, { tier: "I", scheme: "KEEP", pfm: "BETA", schemeId: "SM002001" }],
    );
    assert.deepEqual(c, [{ key: "SM001001", renamedFrom: "OLD NAME" }, { key: "SM002001", renamedFrom: null }]);
  });

  test("two unmatched schemes of the same fund manager in a tier are not paired by guess", () => {
    const c = continueSchemes(
      [prev("ALPHA PENSION FUND SCHEME E - TIER I", "I", "ALPHA PENSION FUND"), prev("ALPHA PENSION FUND SCHEME C - TIER I", "I", "ALPHA PENSION FUND")],
      [{ tier: "I", scheme: "ALPHA NPS One", pfm: "ALPHA" }, { tier: "I", scheme: "ALPHA NPS Two", pfm: "ALPHA" }],
    );
    assert.deepEqual(c.map((x) => x.renamedFrom), [null, null]);
    assert.deepEqual(c.map((x) => x.key), ["name:I:ALPHA NPS ONE", "name:I:ALPHA NPS TWO"]);
  });

  test("a new scheme beside an unchanged one is new, not a rename", () => {
    const c = continueSchemes(
      [prev("ALPHA PENSION FUND SCHEME E - TIER I", "I", "ALPHA PENSION FUND")],
      [{ tier: "I", scheme: "ALPHA PENSION FUND SCHEME E - TIER I", pfm: "ALPHA PENSION FUND" }, { tier: "I", scheme: "BETA NPS Fresh", pfm: "BETA" }],
    );
    assert.deepEqual(c.map((x) => x.renamedFrom), [null, null]);
  });
});

describe("CASJAN-6 · a solution-oriented scheme merged into another", () => {
  const BOUGHT = `
Alpha Mutual Fund
Folio No: 7777
Alpha Retirement Fund - Direct Plan - Growth
ISIN: INF000A01RR1
05/04/2025  Purchase  10,000.00  1,000.000  10.0000  1,000.000
05/05/2025  Purchase  12,000.00  1,000.000  12.0000  2,000.000
Closing Unit Balance: 2,000.000
`;
  const MERGED = `
Alpha Mutual Fund
Folio No: 7777
Alpha Retirement Fund - Direct Plan - Growth
ISIN: INF000A01RR1
05/04/2025  Purchase  10,000.00  1,000.000  10.0000  1,000.000
05/05/2025  Purchase  12,000.00  1,000.000  12.0000  2,000.000
14/11/2026  Switch Out - Merger  40,000.00  2,000.000  20.0000  0.000
Closing Unit Balance: 0.000
Folio No: 7777
Alpha Balanced Advantage Fund - Direct Plan - Growth
ISIN: INF000A01BB2
14/11/2026  Switch In - Merger  40,000.00  800.000  50.0000  800.000
05/12/2026  Purchase  5,000.00  100.000  50.0000  900.000
Closing Unit Balance: 900.000
`;

  test("merger rows are neither a sale nor a purchase", () => {
    const s = parseCasText(MERGED);
    const out = s.schemes[0]!.rows[2]!;
    const into = s.schemes[1]!.rows[0]!;
    assert.deepEqual([out.kind, out.merger, out.units], ["other", "out", -2_000_000]);
    assert.deepEqual([into.kind, into.merger, into.units], ["other", "in", 800_000]);
  });

  test("the lots move across with their cost and dates; nothing is sold and no gain appears", () => {
    const { db, funds } = household();
    applyCasPlan(db, ravi, planCasImport(db, parseCasText(BOUGHT), funds, RAVI), [0]);

    const plan = planCasImport(db, parseCasText(MERGED), funds, RAVI);
    const [retirement, balanced] = plan.schemes;
    assert.equal(retirement!.rows[2]!.status, "merge");
    assert.match(retirement!.rows[2]!.note!, /Merged into Alpha Balanced Advantage Fund .*2,?000\.000 units become 800\.000.*Not a sale, so no gain/);
    assert.equal(balanced!.rows[0]!.status, "merge");
    assert.equal(balanced!.rows[1]!.status, "new");

    const result = applyCasPlan(db, ravi, plan, [0, 1]);
    assert.equal(result.mergers, 1);
    assert.equal(result.sales, 0);
    assert.equal(result.lots, 1, "only the December purchase");
    assert.equal(queryAll(db, `SELECT 1 FROM holding_events WHERE kind = 'sale'`).length, 0);

    const lots = queryAll<{ trade_date: string; units: number; cost: number; name: string }>(db,
      `SELECT l.trade_date, l.units, l.cost, i.name FROM lots l JOIN holdings h ON h.id = l.holding_id
         JOIN instruments i ON i.id = h.instrument_id ORDER BY l.trade_date`);
    assert.deepEqual(lots.map((l) => [l.trade_date, l.units, l.cost]), [
      ["2025-04-05", 400_000, 10_000_00],
      ["2025-05-05", 400_000, 12_000_00],
      ["2026-12-05", 100_000, 5_000_00],
    ]);
    assert.ok(lots.every((l) => l.name.startsWith("Alpha Balanced Advantage Fund")), "all in the new scheme, one holding");
    assert.equal(queryAll(db, `SELECT 1 FROM holdings`).length, 1);

    // The next statement restates it all, and nothing is offered again.
    const again = planCasImport(db, parseCasText(MERGED), funds, RAVI);
    assert.deepEqual(again.schemes.flatMap((s) => s.rows.map((r) => r.status)),
      ["already-held", "already-held", "already-held", "already-held", "already-held"]);
    assert.equal(again.totals.newLots, 0);
  });

  test("a merged scheme not recorded here is not invented; a units mismatch is shown to check", () => {
    const { db, funds } = household();
    const plan = planCasImport(db, parseCasText(MERGED.replace(/05\/04\/2025.*\n05\/05\/2025.*\n/, "")), funds, RAVI);
    assert.equal(plan.schemes[0]!.rows[0]!.status, "skipped");
    assert.match(plan.schemes[0]!.rows[0]!.note!, /not recorded here/);

    const { db: db2, funds: funds2 } = household();
    applyCasPlan(db2, ravi, planCasImport(db2, parseCasText(BOUGHT), funds2, RAVI), [0]);
    const mismatch = planCasImport(db2, parseCasText(
      MERGED.replace("40,000.00  2,000.000  20.0000", "50,000.00  2,500.000  20.0000")), funds2, RAVI);
    const out = mismatch.schemes[0]!.rows.find((r) => r.row.merger === "out")!;
    assert.equal(out.status, "check");
  });

  test("a merger row with no other side is skipped, said plainly", () => {
    const { db, funds } = household();
    const lone = MERGED.split("Folio No: 7777\nAlpha Balanced")[0]!;
    const plan = planCasImport(db, parseCasText(lone), funds, RAVI);
    const out = plan.schemes[0]!.rows.find((r) => r.row.merger)!;
    assert.equal(out.status, "skipped");
    assert.match(out.note!, /no row for the other scheme/);
  });
});
