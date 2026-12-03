import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, type DB } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { createAssetAccount, listHoldings, lotsFor, listInstruments } from "../domain/assets.ts";
import { parseCasPdf, parseCasText, unitsDisagreement } from "./cas.ts";
import { planCasImport, applyCasPlan } from "./cas-plan.ts";
import { FIXTURES, CAS_PASSWORD } from "../pdf/fixtures.test-data.ts";

const RAVI = "m-ravi";
const actor: Actor = { memberId: RAVI, source: "ui" };

function setup() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    RAVI, "ravi@example.com", "Ravi", nowIST());
  const account = createAssetAccount(db, actor, {
    name: "Mutual funds", subtype: "investment", openingDate: "2026-04-01",
  });
  return { db, account };
}

function statement(db: DB, accountId: string) {
  return planCasImport(db, parseCasPdf(FIXTURES.aes_256, CAS_PASSWORD), accountId);
}

describe("07 F19.14 · reading a CAS", () => {
  test("finds every folio, scheme and identifier", () => {
    const cas = parseCasPdf(FIXTURES.aes_256, CAS_PASSWORD);

    assert.deepEqual(cas.period, { from: "2026-04-01", to: "2026-07-31" });
    assert.equal(cas.schemes.length, 2);

    const [hdfc, icici] = cas.schemes;
    assert.equal(hdfc!.folio, "12345678 / 90");
    assert.equal(hdfc!.isin, "INF179K01XQ0");
    assert.equal(hdfc!.registrar, "CAMS");
    assert.match(hdfc!.amc, /HDFC Asset Management/);

    assert.equal(icici!.folio, "99887766");
    assert.equal(icici!.isin, "INF109K01BL4");
    assert.equal(icici!.registrar, "KFINTECH");
  });

  test("IL3 · nothing that looked like a row is silently dropped", () => {
    assert.deepEqual(parseCasPdf(FIXTURES.aes_256, CAS_PASSWORD).unparsed, []);
  });

  test("R24.3 · units to three decimals, prices in micro-rupees", () => {
    const [hdfc] = parseCasPdf(FIXTURES.aes_256, CAS_PASSWORD).schemes;
    assert.deepEqual(
      hdfc!.rows.map((r) => [r.date, r.kind, r.amount, r.units, r.nav]),
      [
        ["2026-04-05", "purchase", 2_500_000, 312_500, 80_000_000],
        ["2026-05-12", "purchase", 2_500_000, 303_030, 82_500_000],
        ["2026-06-20", "purchase", 2_600_000, 320_513, 81_120_000],
      ],
    );
  });

  test("the closing balance reconciles, and matches 07 §10 as errata E13 corrects it", () => {
    const [hdfc] = parseCasPdf(FIXTURES.aes_256, CAS_PASSWORD).schemes;
    // 936.043 units, not 936.043123… — R24.3 governs, per E13.
    assert.equal(hdfc!.closingUnits, 936_043);
    assert.equal(hdfc!.closingValue, 8_087_412); // ₹80,874.12
    assert.equal(unitsDisagreement(hdfc!), null);
  });

  test("a redemption is negative even when the statement brackets it", () => {
    const [, icici] = parseCasPdf(FIXTURES.aes_256, CAS_PASSWORD).schemes;
    const sale = icici!.rows.find((r) => r.kind === "redemption");
    assert.ok(sale);
    assert.equal(sale!.units, -100_000);
    assert.equal(sale!.amount, -1_100_000);
    assert.equal(unitsDisagreement(icici!), null);
  });
});

describe("07 F19.14 · the text parser on shapes the fixture does not cover", () => {
  test("dd/mm/yyyy dates, and an unbracketed redemption", () => {
    const cas = parseCasText(`
Statement Period: 01/04/2026 To 31/07/2026
Axis Asset Management Company Limited
Folio No: 55554444
Axis Bluechip Fund - Direct Plan - Growth
ISIN: INF846K01131    Registrar : KFINTECH
01/05/2026  Purchase  10,000.00  200.000  50.0000  200.000
01/06/2026  Redemption  5,500.00  100.000  55.0000  100.000
Closing Unit Balance: 100.000
`);
    const [scheme] = cas.schemes;
    assert.equal(scheme!.folio, "55554444");
    assert.equal(scheme!.rows[1]!.units, -100_000, "the word, not the brackets, decides the sign");
    assert.equal(unitsDisagreement(scheme!), null);
  });

  test("R27.5 · a dividend payout carries no units", () => {
    const cas = parseCasText(`
Folio No: 1111
Some Fund - IDCW Option
ISIN: INF846K01131
01/05/2026  Purchase  10,000.00  200.000  50.0000  200.000
15/06/2026  Dividend Payout  350.00  0.000  0.0000  200.000
Closing Unit Balance: 200.000
`);
    const payout = cas.schemes[0]!.rows.find((r) => r.kind === "dividend");
    assert.equal(payout!.units, 0);
    assert.equal(payout!.amount, 35_000);
  });

  test("dividend *reinvestment* is a purchase, not a payout", () => {
    // Getting this backwards would leave the units unrecorded and the cost
    // basis wrong for every subsequent FIFO sale.
    const cas = parseCasText(`
Folio No: 2222
Some Fund - IDCW Reinvestment
ISIN: INF846K01131
15/06/2026  Dividend Reinvestment  350.00  7.000  50.0000  207.000
`);
    assert.equal(cas.schemes[0]!.rows[0]!.kind, "purchase");
    assert.equal(cas.schemes[0]!.rows[0]!.units, 7_000);
  });

  test("an impossible date is reported as unparsed, not dated 2026-02-31", () => {
    const cas = parseCasText(`
Statement Period: 01/04/2026 To 31/13/2026
Folio No: 4444
Some Fund - Growth
ISIN: INF846K01131
31/02/2026  Purchase  10,000.00  200.000  50.0000  200.000
30-Feb-2026  Purchase  5,000.00  100.000  50.0000  300.000
01/05/2026  Purchase  1,000.00  20.000  50.0000  320.000
`);
    assert.deepEqual(cas.schemes[0]!.rows.map((r) => r.date), ["2026-05-01"]);
    assert.equal(cas.unparsed.length, 2, "IL3: the unreadable rows are shown, not dropped");
    assert.equal(cas.period, null, "a period ending in month 13 is no period");
  });

  describe("the statement period, wherever the line prints it", () => {
    /*
     * Only "Statement Period: … to …" at the start of a line was read. A CDSL
     * CAS prints its period mid-line between the same words in Hindi, and a
     * CAMS-generated AMC statement prints "Account Statement (From … To …)",
     * so every real statement imported with no period and its import event
     * was named "?:?".
     */
    const body = `
Folio No: 4444
Some Fund - Growth
ISIN: INF846K01131
01/05/2026  Purchase  1,000.00  20.000  50.0000  20.000
`;

    test("mid-line, between other text", () => {
      const cas = parseCasText(`  ०१-सितंबर-२०२६ से Statement for the period from 01-Sep-2026 to 30-Sep-2026 तक की अवधि के लिए\n${body}`);
      assert.deepEqual(cas.period, { from: "2026-09-01", to: "2026-09-30" });
      assert.equal(cas.schemes.length, 1);
    });

    test("in brackets, after \"Account Statement\"", () => {
      const cas = parseCasText(`        Account Statement (From 01-AUG-2026 To 31-AUG-2026)\n${body}`);
      assert.deepEqual(cas.period, { from: "2026-08-01", to: "2026-08-31" });
    });

    test("other dated lines are not taken for it", () => {
      const cas = parseCasText([
        "Statement Date : 15-Aug-26",
        "SIP registered from 01-Sep-2026 to 30-Sep-2030",
        "FOR THE PERIOD FROM 01-09-2026",
        body,
      ].join("\n"));
      assert.equal(cas.period, null);
    });
  });

  test("a reversed purchase is not read as a second purchase", () => {
    /*
     * A SIP whose payment bounced is printed, then reversed with bracketed
     * figures. "Purchase" in the reversal's description made it a purchase,
     * and a purchase's units were forced positive — so the plan offered two
     * lots for one bounced instalment, and the brackets meant nothing.
     */
    const cas = parseCasText(`
Folio No: 5555
Some Fund - Growth
ISIN: INF846K01131
05/05/2026  Systematic Investment Purchase  5,000.00  100.000  50.0000  100.000
08/05/2026  Purchase Reversal - Payment Rejected  (5,000.00)  (100.000)  50.0000  0.000
Closing Unit Balance: 0.000
`);
    const [scheme] = cas.schemes;
    assert.deepEqual(scheme!.rows.map((r) => [r.kind, r.units]), [["purchase", 100_000], ["other", -100_000]]);
    assert.equal(unitsDisagreement(scheme!), null, "the statement's own arithmetic still holds");

    const { db, account } = setup();
    const plan = planCasImport(db, cas, account.id);
    assert.deepEqual(plan.schemes[0]!.rows.map((r) => r.status), ["new", "skipped"]);
    db.close();
  });

  test("a missed row shows up as a disagreement rather than a wrong holding", () => {
    const cas = parseCasText(`
Folio No: 3333
Some Fund - Growth
ISIN: INF846K01131
01/05/2026  Purchase  10,000.00  200.000  50.0000  200.000
Closing Unit Balance: 350.000
`);
    // N9: the statement says 350, the rows say 200. Say so; do not average it.
    assert.equal(unitsDisagreement(cas.schemes[0]!), 150_000);
  });
});

describe("09 §6.2 · a CAS reconciles rather than duplicating", () => {
  test("the first import proposes every row as new", () => {
    const { db, account } = setup();
    const plan = statement(db, account.id);

    assert.equal(plan.totals.newLots, 5);
    assert.equal(plan.totals.alreadyHeld, 0);
    assert.ok(plan.schemes.every((s) => s.newInstrument), "nothing is held yet");
    db.close();
  });

  test("importing the same statement twice adds nothing the second time", () => {
    const { db, account } = setup();

    const first = applyCasPlan(db, actor, statement(db, account.id), [0, 1]);
    assert.equal(first.lots, 4);
    assert.equal(first.sales, 1);
    assert.equal(first.instruments, 2);

    // This is the failure the whole module exists to prevent: a CAS restates
    // months already imported, and the naive path doubles the portfolio.
    const again = statement(db, account.id);
    assert.equal(again.totals.newLots, 0, "every purchase is already held");
    assert.ok(again.schemes.every((s) => !s.newInstrument), "matched on ISIN");

    const second = applyCasPlan(db, actor, again, [0, 1]);
    assert.equal(second.lots, 0);
    assert.equal(second.instruments, 0);

    const holdings = listHoldings(db);
    assert.equal(holdings.length, 2);
    assert.equal(listInstruments(db).length, 2);
    db.close();
  });

  test("a redemption of units bought before the statement is refused by name, not a server error", () => {
    /*
     * A CAS for April–July of a fund held since last year redeems units its
     * own rows never bought. With a smaller purchase in the period, the sale
     * threw a RangeError from the FIFO engine — "Something went wrong", and
     * the plan was gone; with none, the redemption was dropped without a word
     * though the review screen had listed it as new.
     */
    const { db, account } = setup();
    const cas = parseCasText(`
Folio No: 6666
Some Fund - Growth
ISIN: INF846K01131
05/05/2026  Purchase  1,000.00  10.000  100.0000  110.000
20/06/2026  Redemption  5,000.00  50.000  100.0000  60.000
Closing Unit Balance: 60.000
`);
    assert.throws(
      () => applyCasPlan(db, actor, planCasImport(db, cas, account.id), [0]),
      (err: Error) => err.name === "Refusal" && /50\.000 units/.test(err.message) && /10\.000/.test(err.message),
    );
    assert.equal(listHoldings(db).length, 0, "nothing was half-written");

    const onlySale = parseCasText(`
Folio No: 6666
Some Fund - Growth
ISIN: INF846K01131
20/06/2026  Redemption  5,000.00  50.000  100.0000  60.000
`);
    assert.throws(
      () => applyCasPlan(db, actor, planCasImport(db, onlySale, account.id), [0]),
      (err: Error) => err.name === "Refusal" && /50\.000 units/.test(err.message),
    );
    db.close();
  });

  test("units land as the statement stated them", () => {
    const { db, account } = setup();
    applyCasPlan(db, actor, statement(db, account.id), [0, 1]);

    const instrument = listInstruments(db).find((i) => i.isin === "INF179K01XQ0")!;
    const holding = listHoldings(db).find((h) => h.instrument_id === instrument.id)!;
    const lots = lotsFor(db, holding.id);

    assert.equal(lots.length, 3, "R25.1 — one lot per purchase, never merged");
    assert.equal(lots.reduce((sum, l) => sum + l.units, 0), 936_043);
    db.close();
  });

  test("a later statement adds only its new rows", () => {
    const { db, account } = setup();
    applyCasPlan(db, actor, statement(db, account.id), [0, 1]);

    // Next month's CAS: the same three HDFC purchases, plus one more.
    const next = parseCasText(`
Statement Period: 01/04/2026 To 31/08/2026
HDFC Asset Management Company Limited
Folio No: 12345678 / 90
HDFC Liquid Fund - Direct Plan - Growth Option
ISIN: INF179K01XQ0    Registrar : CAMS
05-Apr-2026  Purchase  25,000.00  312.500  80.0000  312.500
12-May-2026  Purchase  25,000.00  303.030  82.5000  615.530
20-Jun-2026  Purchase  26,000.00  320.513  81.1200  936.043
14-Aug-2026  Purchase  25,000.00  289.352  86.4000  1225.395
Closing Unit Balance: 1225.395
`);

    const plan = planCasImport(db, next, account.id);
    assert.equal(plan.totals.newLots, 1);
    assert.equal(plan.totals.alreadyHeld, 3);
    assert.equal(plan.schemes[0]!.newInstrument, false);

    applyCasPlan(db, actor, plan, [0]);

    const instrument = listInstruments(db).find((i) => i.isin === "INF179K01XQ0")!;
    const holding = listHoldings(db).find((h) => h.instrument_id === instrument.id)!;
    assert.equal(lotsFor(db, holding.id).length, 4);
    db.close();
  });

  test("two identical instalments on the same date both survive", () => {
    // D2's instinct, applied to units: a lot may only be matched once, or the
    // second of two identical SIP rows would be swallowed as a duplicate.
    const { db, account } = setup();
    const twice = parseCasText(`
Folio No: 7777
Some Fund - Growth
ISIN: INF846K01131
01/05/2026  Purchase  5,000.00  100.000  50.0000  100.000
01/05/2026  Purchase  5,000.00  100.000  50.0000  200.000
Closing Unit Balance: 200.000
`);

    applyCasPlan(db, actor, planCasImport(db, twice, account.id), [0]);
    const holding = listHoldings(db)[0]!;
    assert.equal(lotsFor(db, holding.id).length, 2);

    // And re-importing that statement still adds neither of them.
    const replan = planCasImport(db, twice, account.id);
    assert.equal(replan.totals.newLots, 0);
    assert.equal(replan.totals.alreadyHeld, 2);
    db.close();
  });

  test("a scheme can be left out of the import", () => {
    const { db, account } = setup();
    applyCasPlan(db, actor, statement(db, account.id), [0]);

    assert.equal(listInstruments(db).length, 1, "only the confirmed scheme was written");
    db.close();
  });

  test("FW4 · importing a CAS creates no budget transaction", () => {
    const { db, account } = setup();
    applyCasPlan(db, actor, statement(db, account.id), [0, 1]);

    // The money left the bank months ago and is already in the ledger from the
    // statement import. Creating a transfer here would double-count it.
    const count = db
      .prepare(`SELECT COUNT(*) AS n FROM transactions`)
      .get() as { n: number };
    assert.equal(count.n, 0);
    db.close();
  });
});

describe("15 · a CAS lands in the importer's account, not another member's private one", () => {
  test("Priya's private holding of the same fund is not where Ravi's folio goes", () => {
    const { db, account } = setup();
    execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
      "m-priya", "priya@example.com", "Priya", nowIST());
    const priya: Actor = { memberId: "m-priya", source: "ui" };
    const hers = createAssetAccount(db, priya, {
      name: "Priya's funds", subtype: "investment", holderMemberId: "m-priya", visibility: "private",
    });
    const fund = (folio: string, row: string) => parseCasText(`
Axis Asset Management Company Limited
Folio No: ${folio}
Axis Bluechip Fund - Direct Plan - Growth
ISIN: INF846K01131    Registrar : KFINTECH
${row}
`);
    applyCasPlan(db, priya, planCasImport(db,
      fund("11112222", "01/05/2026  Purchase  10,000.00  200.000  50.0000  200.000"), hers.id), [0]);

    // Ravi's own folio of the same fund went into Priya's private account:
    // the plan took the first holding of the instrument anywhere in the house.
    const plan = planCasImport(db,
      fund("33334444", "03/05/2026  Purchase  5,000.00  100.000  50.0000  100.000"), account.id, RAVI);
    assert.equal(plan.schemes[0]!.accountId, account.id);
    applyCasPlan(db, actor, plan, [0]);
    assert.equal(lotsFor(db, listHoldings(db, hers.id)[0]!.id).length, 1, "Priya's holding is untouched");
    assert.equal(listHoldings(db, account.id).length, 1, "Ravi's lot is in Ravi's account");
    db.close();
  });
});

describe("weekly 02-12 · two reviews of one CAS, both confirmed", () => {
  test("the second confirmation records nothing the first already did", () => {
    /*
     * The statement uploaded twice (a second tab, or a re-upload when the
     * first seemed to hang) gives two review pages, each planned before
     * either was confirmed — so every row reads "new" on both. Confirming
     * both recorded every lot, sale and payout twice: the portfolio doubled.
     */
    const { db, account } = setup();
    const cas = parseCasText(`
Folio No: 8888
Some Fund - IDCW Option
ISIN: INF846K01131
01/05/2026  Purchase  10,000.00  200.000  50.0000  200.000
01/06/2026  Redemption  5,500.00  100.000  55.0000  100.000
15/06/2026  Dividend Payout  350.00  0.000  0.0000  100.000
Closing Unit Balance: 100.000
`);
    const first = planCasImport(db, cas, account.id);
    const second = planCasImport(db, cas, account.id);

    applyCasPlan(db, actor, first, [0]);
    const again = applyCasPlan(db, actor, second, [0]);
    assert.deepEqual([again.lots, again.sales, again.dividends], [0, 0, 0]);

    const holding = listHoldings(db, account.id)[0]!;
    assert.equal(lotsFor(db, holding.id).reduce((sum, l) => sum + l.units, 0), 100_000, "100 units, not 200");
    const events = db.prepare(`SELECT kind FROM holding_events WHERE holding_id = ? AND source_ref IS NOT NULL ORDER BY kind`)
      .all(holding.id) as { kind: string }[];
    assert.deepEqual(events.map((e) => e.kind), ["dividend", "sale"]);
    db.close();
  });

  test("the same SIP in two folios of one fund is still two lots", () => {
    // Two folios of one ISIN land in one holding and give identical rows the
    // same reference; the first folio's lot must not hide the second's.
    const { db, account } = setup();
    const cas = parseCasText(`
Folio No: 1001
Some Fund - Growth
ISIN: INF846K01131
05/05/2026  Purchase  5,000.00  100.000  50.0000  100.000
Closing Unit Balance: 100.000
Folio No: 1002
Some Fund - Growth
ISIN: INF846K01131
05/05/2026  Purchase  5,000.00  100.000  50.0000  100.000
Closing Unit Balance: 100.000
`);
    assert.equal(cas.schemes.length, 2);
    const first = planCasImport(db, cas, account.id);
    const second = planCasImport(db, cas, account.id);
    assert.equal(applyCasPlan(db, actor, first, [0, 1]).lots, 2);
    assert.equal(applyCasPlan(db, actor, second, [0, 1]).lots, 0);
    assert.equal(lotsFor(db, listHoldings(db, account.id)[0]!.id).length, 2);
    db.close();
  });
});
