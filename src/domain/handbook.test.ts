/**
 * FAMILY-1 · The family handbook: who holds what, who is nominated, where the
 * papers are, and that a private thing is in its holder's handbook only.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees, type Paise } from "../core/money.ts";
import { undoEvent, queryEvents, type Actor } from "../core/events.ts";
import { todayIST } from "../core/dates.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import { createAccount, getAccount } from "./accounts.ts";
import { createAssetAccount, findOrCreateInstrument, recordPurchase, recordPrice, listHoldings } from "./assets.ts";
import { units, price } from "../portfolio/holdings.ts";
import { createPolicy, getPolicy, updatePolicy } from "./insurance.ts";
import {
  buildHandbook, setHandbookDetails, setHandbookNote, handbookNote, canSeeHandbookRow,
} from "./handbook.ts";
import { eventVisibility } from "./event-visibility.ts";
import { exportForMember } from "../ops/member-export.ts";
import { aiHandbook, maskPersonName } from "../ai/analysis.ts";
import { ensurePersonalBudget } from "./budgets.ts";
import { eraseMember } from "../privacy/erasure.ts";

const RAVI = "m-ravi";
const PRIYA = "m-priya";
const ravi: Actor = { memberId: RAVI, source: "ui" };
const priya: Actor = { memberId: PRIYA, source: "ui" };

function household() {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  seedMember(db, PRIYA, "Priya");
  return db;
}

const entries = (book: ReturnType<typeof buildHandbook>) => book.sections.flatMap((s) => s.entries);

describe("FAMILY-1 · the handbook lists what the reader can see", () => {
  test("accounts, deposits, investments and policies land in their sections with holder and nominee", () => {
    const db = household();
    const bank = createAccount(db, ravi, {
      name: "SBI Savings", kind: "budget", subtype: "savings", institution: "SBI", holderMemberId: RAVI,
    });
    createAccount(db, ravi, { name: "Bank FD", kind: "tracking", subtype: "fixed-deposit", openingBalance: rupees(50_000) as Paise });
    const demat = createAssetAccount(db, ravi, { name: "Zerodha", subtype: "investment", holderMemberId: PRIYA });
    const inst = findOrCreateInstrument(db, ravi, { name: "Nifty Fund", kind: "mutual-fund", provider: "manual" });
    recordPurchase(db, ravi, { accountId: demat.id, instrumentId: inst.id, tradeDate: "2026-08-01", price: price(100), units: units(10) });
    recordPrice(db, { instrumentId: inst.id, price: price(120), asOf: todayIST(), source: "test" });
    createPolicy(db, ravi, {
      insurer: "Fictional Life", kind: "term-life", premium: rupees(18_000) as Paise, frequency: "yearly",
      sumAssured: rupees(1_00_00_000) as Paise, holderMemberId: RAVI,
    });
    setHandbookDetails(db, ravi, "account", bank.id, { nominee: "Priya", papersKept: "Blue folder, study" });

    const book = buildHandbook(db, RAVI);
    const byName = new Map(entries(book).map((e) => [e.name, e]));
    assert.equal(byName.get("SBI Savings")!.section, "banks");
    assert.equal(byName.get("SBI Savings")!.holderName, "Ravi");
    assert.equal(byName.get("SBI Savings")!.nominee, "Priya");
    assert.equal(byName.get("SBI Savings")!.needsNominee, false);
    assert.equal(byName.get("Bank FD")!.section, "deposits");
    assert.equal(byName.get("Bank FD")!.holderName, "Joint (household)");
    assert.equal(byName.get("Bank FD")!.needsNominee, true, "a deposit with no nominee is flagged");
    const z = byName.get("Zerodha")!;
    assert.equal(z.section, "investments");
    assert.equal(z.holdings.length, 1);
    assert.equal(z.holdings[0]!.value, rupees(1_200));
    assert.equal(z.value, rupees(1_200));
    const policy = byName.get("Fictional Life")!;
    assert.equal(policy.section, "insurance");
    assert.equal(policy.needsNominee, true);
    assert.equal(policy.valueLabel, "cover");
    assert.equal(book.missingNominees, 3);
    db.close();
  });

  test("a holding nominated on its own clears the flag only when every holding has one", () => {
    const db = household();
    const demat = createAssetAccount(db, ravi, { name: "Folios", subtype: "investment" });
    for (const name of ["Fund A", "Fund B"]) {
      const inst = findOrCreateInstrument(db, ravi, { name, kind: "mutual-fund", provider: "manual" });
      recordPurchase(db, ravi, { accountId: demat.id, instrumentId: inst.id, tradeDate: "2026-08-01", price: price(10), units: units(1) });
    }
    const [a, b] = listHoldings(db, demat.id);
    setHandbookDetails(db, ravi, "holding", a!.id, { nominee: "Priya" });
    const flagged = () => entries(buildHandbook(db, RAVI)).find((e) => e.name === "Folios")!.needsNominee;
    assert.equal(flagged(), true);
    setHandbookDetails(db, ravi, "holding", b!.id, { nominee: "Anu" });
    assert.equal(flagged(), false);
    db.close();
  });

  test("a loan or a card is listed but never asks for a nominee", () => {
    const db = household();
    createAccount(db, ravi, { name: "Amex", kind: "credit", subtype: "credit-card" });
    const book = buildHandbook(db, RAVI);
    const card = entries(book).find((e) => e.name === "Amex")!;
    assert.equal(card.section, "owed");
    assert.equal(card.needsNominee, false);
    db.close();
  });

  test("a private account or policy is in its holder's handbook and nobody else's", () => {
    const db = household();
    const secret = createAccount(db, ravi, {
      name: "Ravi's own FD", kind: "tracking", subtype: "fixed-deposit", holderMemberId: RAVI,
      visibility: "private", openingBalance: rupees(9_00_000) as Paise,
    });
    const p = createPolicy(db, ravi, {
      insurer: "Hidden Life", kind: "life", premium: rupees(5_000) as Paise, frequency: "yearly",
      holderMemberId: RAVI, visibility: "private",
    });
    setHandbookDetails(db, ravi, "account", secret.id, { nominee: "Mother", papersKept: "Locker 12" });

    const mine = entries(buildHandbook(db, RAVI)).map((e) => e.name);
    assert.ok(mine.includes("Ravi's own FD"));
    assert.ok(mine.includes("Hidden Life"));
    const hers = buildHandbook(db, PRIYA);
    assert.deepEqual(entries(hers).map((e) => e.name), []);
    assert.equal(hers.missingNominees, 0, "her counts are over what she can see");
    assert.equal(JSON.stringify(hers).includes("Locker 12"), false);
    assert.equal(canSeeHandbookRow(db, "account", secret.id, PRIYA), false);
    assert.equal(canSeeHandbookRow(db, "insurance-policy", p.id, PRIYA), false);
    assert.equal(canSeeHandbookRow(db, "account", secret.id, RAVI), true);

    // Not in her export, her AI view or her Activity either.
    const exported = JSON.stringify(exportForMember(db, PRIYA));
    assert.equal(exported.includes("Locker 12"), false);
    assert.equal(exported.includes("Ravi's own FD"), false);
    assert.equal(JSON.stringify(aiHandbook(db, PRIYA)).includes("Ravi's own FD"), false);
    const canSee = eventVisibility(db, PRIYA);
    const handbookEvents = queryEvents(db, {}).filter((e) => e.action === "handbook");
    assert.equal(handbookEvents.length, 1);
    assert.equal(canSee(handbookEvents[0]!), false);
    assert.equal(eventVisibility(db, RAVI)(handbookEvents[0]!), true);
    db.close();
  });

  test("a private account in a personal budget is its holder's alone too", () => {
    const db = household();
    const budget = ensurePersonalBudget(db, PRIYA, "Priya");
    createAccount(db, priya, {
      name: "Priya salary", kind: "budget", subtype: "savings", holderMemberId: PRIYA,
      visibility: "private", budgetId: budget.id,
    });
    assert.ok(entries(buildHandbook(db, PRIYA)).some((e) => e.name === "Priya salary"));
    assert.ok(!entries(buildHandbook(db, RAVI)).some((e) => e.name === "Priya salary"));
    db.close();
  });
});

describe("FAMILY-1 · recording the details", () => {
  test("is logged without the nominee's name, and undo puts back what was there", () => {
    const db = household();
    const bank = createAccount(db, ravi, { name: "HDFC", kind: "budget", subtype: "savings" });
    setHandbookDetails(db, ravi, "account", bank.id, { nominee: "Priya", contact: "Branch 044 2345 6789" });
    setHandbookDetails(db, ravi, "account", bank.id, { nominee: "Anu Kumar" });
    const events = queryEvents(db, {}).filter((e) => e.action === "handbook");
    assert.equal(events.length, 2);
    for (const e of events) assert.ok(!e.summary?.includes("Priya") && !e.summary?.includes("Anu"));
    const latest = events.find((e) => (e.after as { nominee?: string }).nominee === "Anu Kumar")!;
    assert.ok(undoEvent(db, latest.id, ravi).ok);
    assert.equal(getAccount(db, bank.id)!.nominee, "Priya");
    assert.equal(getAccount(db, bank.id)!.contact, "Branch 044 2345 6789", "undo leaves what it did not change");
    db.close();
  });

  test("an unchanged save logs nothing; an empty field clears; too long is refused", () => {
    const db = household();
    const bank = createAccount(db, ravi, { name: "HDFC", kind: "budget", subtype: "savings" });
    setHandbookDetails(db, ravi, "account", bank.id, { nominee: "Priya" });
    setHandbookDetails(db, ravi, "account", bank.id, { nominee: "  Priya " });
    assert.equal(queryEvents(db, {}).filter((e) => e.action === "handbook").length, 1);
    setHandbookDetails(db, ravi, "account", bank.id, { nominee: "" });
    assert.equal(getAccount(db, bank.id)!.nominee, null);
    assert.throws(() => setHandbookDetails(db, ravi, "account", bank.id, { papersKept: "x".repeat(301) }), /at most 300/);
    assert.throws(() => setHandbookDetails(db, ravi, "account", "nope", { nominee: "A" }), /not in the household/);
    db.close();
  });

  test("a policy's papers and contact are kept by an edit that does not mention them, and undone with it", () => {
    const db = household();
    const input = {
      insurer: "Fictional Health", kind: "health", premium: rupees(20_000) as Paise, frequency: "yearly",
      papersKept: "Policy PDF in email", contact: "TPA helpline",
    };
    const p = createPolicy(db, ravi, input);
    assert.equal(getPolicy(db, p.id)!.papers_kept, "Policy PDF in email");
    updatePolicy(db, ravi, p.id, { ...input, papersKept: undefined, contact: undefined, nominee: "Priya" });
    assert.equal(getPolicy(db, p.id)!.papers_kept, "Policy PDF in email");
    assert.equal(getPolicy(db, p.id)!.nominee, "Priya");
    setHandbookDetails(db, ravi, "insurance-policy", p.id, { papersKept: "Drawer" });
    const e = queryEvents(db, {}).find((x) => x.action === "handbook")!;
    assert.ok(undoEvent(db, e.id, ravi).ok);
    assert.equal(getPolicy(db, p.id)!.papers_kept, "Policy PDF in email");
    db.close();
  });
});

describe("FAMILY-1 · notes and the masked AI view", () => {
  test("a member writes their own note; every member reads it", () => {
    const db = household();
    setHandbookNote(db, ravi, RAVI, "Call Mr. Menon, our CA.\nThe will is with the advocate.");
    assert.equal(handbookNote(db, RAVI), "Call Mr. Menon, our CA.\nThe will is with the advocate.");
    const notes = buildHandbook(db, PRIYA).notes;
    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.memberName, "Ravi");
    setHandbookNote(db, ravi, RAVI, "   ");
    assert.equal(buildHandbook(db, PRIYA).notes.length, 0);
    assert.throws(() => setHandbookNote(db, ravi, RAVI, "x".repeat(4001)), /at most 4000/);
    db.close();
  });

  test("an erased member's note goes with them", () => {
    const db = household();
    setHandbookNote(db, priya, PRIYA, "The will is with Mr. Iyer.");
    eraseMember(db, PRIYA, null);
    assert.equal(handbookNote(db, PRIYA), "");
    db.close();
  });

  test("the AI sees nominee initials and whether papers are recorded, never where", () => {
    const db = household();
    const bank = createAccount(db, ravi, { name: "HDFC", kind: "budget", subtype: "savings" });
    setHandbookDetails(db, ravi, "account", bank.id, {
      nominee: "Priya Kumar", papersKept: "Locker 7, key in the red box", contact: "98400 12345",
    });
    const view = aiHandbook(db, RAVI);
    const text = JSON.stringify(view);
    assert.ok(!text.includes("Priya Kumar"));
    assert.ok(!text.includes("Locker 7"));
    assert.ok(!text.includes("98400"));
    const entry = view.sections.flatMap((s) => s.entries).find((e) => e.name === "HDFC")!;
    assert.equal(entry.nominee_initials, "P••• K•••");
    assert.equal(entry.papers_location_recorded, true);
    assert.equal(entry.contact_recorded, true);
    assert.equal(maskPersonName(null), null);
    db.close();
  });

  test("the member export carries the handbook as the member reads it", () => {
    const db = household();
    const bank = createAccount(db, ravi, { name: "HDFC", kind: "budget", subtype: "savings" });
    setHandbookDetails(db, ravi, "account", bank.id, { nominee: "Priya" });
    const out = exportForMember(db, PRIYA) as { familyHandbook: ReturnType<typeof buildHandbook> };
    assert.equal(entries(out.familyHandbook).find((e) => e.name === "HDFC")!.nominee, "Priya");
    db.close();
  });
});
