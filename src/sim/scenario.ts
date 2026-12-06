/**
 * The standing scenario: thirty-six months of a household of four.
 *
 * Every top-down check of this app runs against *this* household, so that a
 * regression has one place to show up and one shape to show up in. The shape is
 * fixed:
 *
 * - **Four members**, not two. Two of them keep budgets of their own, which is
 *   the only way commitments, claims, squaring up and per-budget month closes
 *   have anything to act on.
 * - **Thirty-six months**, ending in the current one, so rollover has actually
 *   rolled, a loan is mid-tenure, and XIRR has something to chew on.
 * - **Two members leave at month 24**, settled two different ways — one released,
 *   one turned into a family loan — because those are different arithmetic and
 *   both have to hold.
 * - **One of them comes back at month 30**, which is the case that tells you
 *   whether removal was a state or a deletion (F1.6 says a state).
 *
 * And it exercises the whole surface: every mutating function the domain
 * exports is called at least once, which `scenario.test.ts` asserts rather than
 * hopes. That is what makes this a *top-down* test — not that it touches many
 * screens, but that nothing in the domain goes unexercised while the identity is
 * being checked after every single month.
 *
 * Deterministic: one seed, and every date derived from the day it runs. Two runs
 * on the same day produce the same household to the paisa.
 */

import type { DB } from "../db/db.ts";
import { queryOne, queryAll } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import {
  todayIST, monthOf, addMonths, addDays, firstDayOfMonth, lastDayOfMonth, fiscalYearOf,
  type IsoDate, type MonthKey,
} from "../core/dates.ts";
import { inviteMember, removeMember, listMembers } from "../auth/sessions.ts";
import {
  createAccount, updateAccount, closeAccount, reopenAccount, createCard, closeCard,
  recordCardStatement, paymentCategoryFor, setAccountCurrency, changeBillingCycle,
} from "../domain/accounts.ts";
import { revalueAccount } from "../domain/revalue.ts";
import type { CasNpsAccount } from "../import/cas-sections.ts";
import {
  listCategories, createGroup, renameGroup, deleteGroup, createCategory, renameCategory,
  mergeCategories,
  moveCategoryToGroup, reorderCategory, reorderGroup, setCategoryHidden, deleteCategory,
  setTarget, clearTarget, setAssigned, addAssigned, copyAssignmentsFromMonth, moveMoney,
  setHeld, startPersonalBudget,
} from "../domain/budget.ts";
import {
  createTransaction, updateTransaction, deleteTransaction, restoreTransaction,
  createTransfer, resolvePayee, mergePayees, setTags,
} from "../domain/transactions.ts";
import { applyStartingTemplate } from "../domain/starting-budget.ts";
import { reconcile } from "../domain/reconciliation.ts";
import { addAttachment, deleteAttachment } from "../domain/attachments.ts";
import {
  createLoan, setLoanVisibility, recordInstalment, recordDisbursement, recordLoanStatement, recordRateChange,
  recordPrepayment, closeLoan, listLoans, projectLoan, paymentCategoryForLoan, setLoanPropertyUse,
} from "../domain/loans.ts";
import { convertToEmi } from "../domain/card-emi.ts";
import {
  createSchedule, updateSchedule, deleteSchedule, markPaid, skipOccurrence,
  setScheduleSplits,
} from "../domain/schedules.ts";
import { createGoal, updateGoal, completeGoal, deleteGoal } from "../domain/goals.ts";
import {
  createFamilyLoan, recordAdvance, recordRepayment, writeOffFamilyLoan, closeFamilyLoan,
  reopenFamilyLoan, listFamilyLoans,
} from "../domain/family-loans.ts";
import {
  createAssetAccount, findOrCreateInstrument, classifyInstrument, setInstrumentIdentifier, recordPurchase, recordSale,
  recordDividend, recordSplit, recordMerger, recordReturnOfCapital, recordValuation,
  recordPrice, recordFxRate, listHoldings, setHoldingSgbOrigin,
} from "../domain/assets.ts";
import { setDepositTerms, removeDepositTerms } from "../domain/deposits.ts";
import { assertKnownYear, saveDeclaration, addTaxPayment, setFilingDate } from "../domain/tax.ts";
import { checkAis, replaceAis } from "../domain/ais.ts";
import type { AisLine, AisStatement } from "../import/ais.ts";
import { snapshotNetWorth } from "../domain/networth.ts";
import { closeMonth, reopenMonth } from "../domain/month-close.ts";
import { householdBudgetId, ensurePersonalBudget, listBudgets } from "../domain/budgets.ts";
import { ensureCommitmentEnvelope, prepareClaim } from "../domain/commitments.ts";
import { callItEven, ensureGivenUpCategory } from "../domain/squaring-up.ts";
import { describeDeparture, settleDeparture } from "../domain/departure.ts";
import { setMutedKinds } from "../domain/digest.ts";
import {
  parseDelimited, guessMapping, applyMapping, headerSignature, type RawRecord,
} from "../import/csv.ts";
import {
  ingest, listStaged, approveStaged, approveStagedAsTransfer, rejectStaged, mergeStaged, undoBatch,
} from "../import/pipeline.ts";
import { saveProfile, markProfileUsed, deleteProfile } from "../import/profiles.ts";
import {
  proposeCategoryRules, proposePayeeRule, suppress, setLearningEnabled,
  previewRetroactive, applyRetroactive, confirmRule, dismissRule,
} from "../import/learning.ts";
import type { RuleStage } from "../import/rules.ts";
import { planCasImport, applyCasPlan } from "../import/cas-plan.ts";
import { planSafeGoldImport, applySafeGoldPlan } from "../import/safegold-plan.ts";
import { setIdentity, clearIdentity } from "../import/identity.ts";
import { loadEngineInput } from "../engine/repository.ts";
import {
  createPolicy, updatePolicy, markPremiumPaid, setPolicyStatus, deletePolicy,
} from "../domain/insurance.ts";
import { setHandbookDetails, setHandbookNote } from "../domain/handbook.ts";
import { createGrant, recordVest, recordForeignDividend, vestSchedule } from "../domain/equity-comp.ts";
import { addEpfMemberId, setEpfMemberIdTransferred, setEpfSettings } from "../domain/epf.ts";
import { setResidenceTag } from "../domain/nri-accounts.ts";
import { saveResidencyProfile, addStay } from "../domain/residency.ts";
import { saveLossEntry } from "../domain/tax-losses-store.ts";
import {
  createScenario, updateScenario, addScenarioChange, removeScenarioChange,
} from "../domain/forecast.ts";
import { addJewellery, updateJewellery, setGoldRate } from "../domain/jewellery.ts";
import { createChit, recordChitMonth, recordChitWin, dividendFromDiscount } from "../domain/chits.ts";
import { createHelper, updateHelper, addHelperEntry } from "../domain/helpers.ts";
import { createGift, updateGift } from "../domain/gifts.ts";
import { computeBudget } from "../engine/engine.ts";
import { units as toUnits, price as toPrice } from "../portfolio/holdings.ts";

export const SCENARIO_MONTHS = 36;

/** What the household keeps unassigned, so the next month starts with something. */
const FLOAT = 60_000 * 100;

/**
 * The member a demo instance signs you in as, and therefore the one who must
 * still be here when the simulation finishes.
 *
 * `/demo/enter` takes the oldest member who has not been removed, so this is
 * Ravi by construction — but by construction is not the same as on purpose. He
 * is named here, kept out of every departure, and checked by the test, because
 * a scenario that removed him would leave the demo signing somebody in as a
 * person the household no longer has: their own budget on screen, their name in
 * the corner, and no row for them on the page that lists who is here.
 */
export const SIGNED_IN_AS = "ravi" as const;
/** Month index (0-based) at which two members leave. */
export const DEPARTURE_AT = 23;
/** Month index at which one of them comes back. */
export const RETURN_AT = 29;

export interface SimMember {
  id: string;
  name: string;
  email: string;
}

export interface SimResult {
  months: MonthKey[];
  members: Record<"ravi" | "priya" | "anil" | "meera", SimMember>;
  /** Whose budget is whose, for a test that wants to check one of them. */
  budgets: { household: string; ravi: string; anil: string };
  accounts: Record<string, string>;
  /** Every domain function the run actually called, and how often. */
  calls: Map<string, number>;
  /** A human-readable trace, for when an invariant breaks and you need why. */
  log: string[];
  /** Called after each month is built, before the next begins. */
  monthsBuilt: MonthKey[];
}

export interface SimOptions {
  months?: number;
  seed?: number;
  /** Run after each month, so a test can assert the identity as history grows. */
  afterMonth?: (month: MonthKey, index: number) => void;
}

/** An 8-byte PNG header plus the minimum chunks: enough to be a real receipt. */
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const PAYEES = {
  grocers: ["DMart", "Big Basket", "Zepto", "Blinkit", "Local kirana"],
  food: ["Swiggy", "Zomato", "Third Wave Coffee", "Toit", "Chai Point"],
  travel: ["Uber", "Ola", "Rapido", "Indian Oil", "Namma Metro"],
  shops: ["Amazon", "Myntra", "Nykaa", "Decathlon", "Croma"],
  utility: ["BESCOM", "ACT Fibernet", "Airtel", "Bangalore Water Supply"],
  health: ["Apollo Pharmacy", "Practo", "1mg"],
} as const;

export function simulateHousehold(db: DB, opts: SimOptions = {}): SimResult {
  const MONTHS = opts.months ?? SCENARIO_MONTHS;
  const calls = new Map<string, number>();
  const log: string[] = [];
  const monthsBuilt: MonthKey[] = [];

  /** Every domain call goes through here, so coverage is a fact rather than a hope. */
  function did<T>(name: string, fn: () => T): T {
    calls.set(name, (calls.get(name) ?? 0) + 1);
    return fn();
  }
  const note = (month: MonthKey, what: string): void => { log.push(`${month}  ${what}`); };

  let seed = (opts.seed ?? 20260914) >>> 0;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x1_0000_0000;
  };
  const between = (lo: number, hi: number): number => Math.round(lo + rand() * (hi - lo));
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const tidy = (n: number): number => Math.round(n / 10) * 10;

  const today = todayIST();
  const thisMonth = monthOf(today);
  const start = addMonths(thisMonth, -(MONTHS - 1));
  const months: MonthKey[] = [];
  for (let i = 0; i < MONTHS; i++) months.push(addMonths(start, i));
  const opened = firstDayOfMonth(start);
  const day = (month: MonthKey, d: number): IsoDate =>
    `${month}-${String(Math.min(d, Number(lastDayOfMonth(month).slice(-2)))).padStart(2, "0")}`;

  // ------------------------------------------------------------------ people
  const ravi = did("inviteMember", () =>
    inviteMember(db, { memberId: null, source: "system" }, { email: "ravi@example.com", name: "Ravi" }));
  const actor: Actor = { memberId: ravi.id, source: "system" };
  const priya = did("inviteMember", () =>
    inviteMember(db, actor, { email: "priya@example.com", name: "Priya" }));
  const anil = did("inviteMember", () =>
    inviteMember(db, actor, { email: "anil@example.com", name: "Anil" }));
  const meera = did("inviteMember", () =>
    inviteMember(db, actor, { email: "meera@example.com", name: "Meera" }));

  // ---------------------------------------------------------------- accounts
  const acc = {
    savings: did("createAccount", () => createAccount(db, actor, {
      name: "HDFC Savings", kind: "budget", subtype: "savings", institution: "HDFC Bank",
      last4: "6604", openingBalance: rupees(96_000), openingDate: opened, holderMemberId: ravi.id,
    })).id,
    priyaSavings: did("createAccount", () => createAccount(db, actor, {
      name: "Kotak Savings", kind: "budget", subtype: "savings", institution: "Kotak Mahindra Bank",
      last4: "6631", openingBalance: rupees(58_000), openingDate: opened, holderMemberId: priya.id,
    })).id,
    current: did("createAccount", () => createAccount(db, actor, {
      name: "ICICI Current", kind: "budget", subtype: "current", institution: "ICICI Bank",
      last4: "6612", openingBalance: rupees(24_000), openingDate: opened, holderMemberId: ravi.id,
    })).id,
    cash: did("createAccount", () => createAccount(db, actor, {
      name: "Cash", kind: "budget", subtype: "cash",
      openingBalance: rupees(6_000), openingDate: opened,
    })).id,
    meeraSavings: did("createAccount", () => createAccount(db, actor, {
      name: "SBI Savings", kind: "budget", subtype: "savings", institution: "State Bank of India",
      last4: "2290", openingBalance: rupees(41_000), openingDate: opened, holderMemberId: meera.id,
    })).id,
    hdfcCard: did("createAccount", () => createAccount(db, actor, {
      name: "Swiggy HDFC", kind: "credit", subtype: "credit-card", institution: "HDFC Bank",
      last4: "4412", openingBalance: rupees(-6_200), openingDate: opened,
      statementDay: 18, dueDay: 5, holderMemberId: ravi.id, creditLimit: rupees(3_00_000),
    })).id,
    priyaCard: did("createAccount", () => createAccount(db, actor, {
      name: "Amazon Pay ICICI", kind: "credit", subtype: "credit-card", institution: "ICICI Bank",
      last4: "7731", openingDate: opened, statementDay: 14, dueDay: 2, holderMemberId: priya.id,
    })).id,
    axisCard: did("createAccount", () => createAccount(db, actor, {
      name: "Axis Atlas", kind: "credit", subtype: "credit-card", institution: "Axis Bank",
      last4: "3150", openingDate: opened, statementDay: 22, dueDay: 10, holderMemberId: ravi.id,
    })).id,
    ppf: did("createAccount", () => createAccount(db, actor, {
      name: "PPF", kind: "tracking", subtype: "asset",
      openingBalance: rupees(3_10_000), openingDate: opened,
    })).id,
    hisOwn: "",
    anilOwn: "",
    addOn: "",
    /** Priya's EPF, following the government's rate (RATES-1). */
    epf: "",
    /** Ravi's dollar account, in his own budget (FX). */
    usd: "",
    /** Anil's dirham account from his years in Dubai (FX). */
    aed: "",
    /** Priya's UPI Lite wallet (CARDS-REG-3). */
    upiLite: "",
    dbs: "",
  };
  // An add-on on Ravi's card, carried by Priya: R6.e's case, liable to the holder.
  acc.addOn = did("createCard", () => createCard(db, actor, {
    accountId: acc.axisCard, label: "Axis Atlas — Priya", last4: "3162", holderMemberId: priya.id,
  })).id;

  /*
   * RATES-1 · The PPF and Priya's EPF follow the government's published rate,
   * quarter by quarter and year by year, rather than one typed in. The PPF is
   * worth its opening balance plus what is paid in, at those rates; the EPF
   * the same, with her employer's and her own share each month.
   */
  did("setDepositTerms", () => setDepositTerms(db, actor, acc.ppf, {
    kind: "ppf", principal: rupees(3_10_000) as Paise, rateBp: 710, startDate: opened,
    rateSource: "government",
  }, opened));
  acc.epf = did("createAccount", () => createAccount(db, actor, {
    name: "EPF", kind: "tracking", subtype: "asset", institution: "EPFO",
    openingBalance: rupees(4_80_000), openingDate: opened, holderMemberId: priya.id,
  })).id;
  did("setDepositTerms", () => setDepositTerms(db, actor, acc.epf, {
    kind: "epf", principal: rupees(4_80_000) as Paise, rateBp: 825, startDate: opened,
    rateSource: "government",
  }, opened));

  did("applyStartingTemplate", () => applyStartingTemplate(db, actor, {
    monthlyIncome: rupees(1_45_000), hasEmis: true, hasSchoolFees: true, hasDomesticHelp: true,
  }));

  const catIds = new Map(listCategories(db).map((c) => [c.name, c.id]));
  /*
   * The starting template's own names, which are what a household actually
   * gets. Naming them here rather than inventing parallel ones keeps the
   * scenario spending into the envelopes the app itself created.
   */
  const cat = (name: string): string => {
    const found = catIds.get(name);
    if (!found) throw new Error(`scenario: no category named ${name}`);
    return found;
  };
  const cardCat = paymentCategoryFor(db, acc.hdfcCard)!;
  const axisCat = paymentCategoryFor(db, acc.axisCard)!;
  const priyaCardCat = paymentCategoryFor(db, acc.priyaCard)!;

  // -------------------------------------------------------- budget furniture
  const household = householdBudgetId(db);
  const extras = did("createGroup", () => createGroup(db, actor, "Now and then"));
  const gifts = did("createCategory", () =>
    createCategory(db, actor, { groupId: extras.id, name: "Gifts and treats" }));
  const repairs = did("createCategory", () =>
    createCategory(db, actor, { groupId: extras.id, name: "Repairs" }));
  const doomed = did("createCategory", () =>
    createCategory(db, actor, { groupId: extras.id, name: "Subscriptions we cancelled" }));

  did("renameGroup", () => renameGroup(db, actor, extras.id, "Now and again"));
  did("renameCategory", () => renameCategory(db, actor, repairs.id, "Repairs and upkeep"));
  did("reorderCategory", () => reorderCategory(db, actor, gifts.id, "down"));
  did("reorderGroup", () => reorderGroup(db, actor, extras.id, "up"));
  did("setTarget", () => setTarget(db, actor, gifts.id, { type: "monthly", amount: rupees(3_000) }));
  did("setTarget", () => setTarget(db, actor, cat("Groceries"), { type: "monthly", amount: rupees(22_000) }));
  did("setCategoryHidden", () => setCategoryHidden(db, actor, doomed.id, true));

  // ------------------------------------------------- two budgets of their own
  /*
   * Ravi consults and keeps his income in his own account; Anil is a brother who
   * lives with them and pays a fixed share. Two committing budgets rather than
   * one, because the claim arithmetic only gets interesting when the household
   * owes one member and is owed by another in the same month.
   */
  const hisBudget = did("ensurePersonalBudget", () => ensurePersonalBudget(db, ravi.id, "Ravi"));
  const hisEnvelope = did("ensureCommitmentEnvelope", () =>
    ensureCommitmentEnvelope(db, actor, hisBudget.id));
  const anilBudget = did("ensurePersonalBudget", () => ensurePersonalBudget(db, anil.id, "Anil"));
  const anilEnvelope = did("ensureCommitmentEnvelope", () =>
    ensureCommitmentEnvelope(db, actor, anilBudget.id));
  did("startPersonalBudget", () => startPersonalBudget(db, actor, anilBudget.id));

  acc.hisOwn = did("createAccount", () => createAccount(db, actor, {
    name: "IDFC Savings", kind: "budget", subtype: "savings", institution: "IDFC First Bank",
    last4: "9014", openingBalance: rupees(1_40_000), openingDate: opened,
    holderMemberId: ravi.id, budgetId: hisBudget.id, visibility: "private",
  })).id;
  acc.anilOwn = did("createAccount", () => createAccount(db, actor, {
    name: "Axis Savings", kind: "budget", subtype: "savings", institution: "Axis Bank",
    last4: "7788", openingBalance: rupees(62_000), openingDate: opened,
    holderMemberId: anil.id, budgetId: anilBudget.id,
  })).id;

  const hisGroup = did("createGroup", () => createGroup(db, actor, "Mine", "normal", hisBudget.id));
  const hisBooks = did("createCategory", () =>
    createCategory(db, actor, { groupId: hisGroup.id, name: "Books and courses" }));
  const anilGroup = did("createGroup", () => createGroup(db, actor, "Mine", "normal", anilBudget.id));
  const anilOut = did("createCategory", () =>
    createCategory(db, actor, { groupId: anilGroup.id, name: "Going out" }));
  /*
   * Somewhere for what is left to go. A personal budget whose income is larger
   * than its commitment leaves a pile in Ready to Assign otherwise — ₹31 lakh of
   * it by month thirty-six, which is not money management, it is money ignored.
   * Assigning the surplus to a savings envelope is what a person actually does,
   * and it is what makes the budget screen read as finished rather than
   * abandoned.
   */
  const hisSavings = did("createCategory", () =>
    createCategory(db, actor, { groupId: hisGroup.id, name: "Set aside" }));
  const anilSavings = did("createCategory", () =>
    createCategory(db, actor, { groupId: anilGroup.id, name: "Set aside" }));

  did("setTarget", () => setTarget(db, actor, hisEnvelope.id, { type: "monthly", amount: rupees(40_000) }));
  did("setTarget", () => setTarget(db, actor, anilEnvelope.id, { type: "monthly", amount: rupees(18_000) }));

  // ------------------------------------------------------------------- loans
  const eduLoan = did("createLoan", () => createLoan(db, actor, {
    lender: "Union Bank of India", nickname: "Education loan", loanType: "education",
    interestModel: "reducing", annualRatePct: 10.25,
    sanctioned: rupees(12_00_000), sanctionDate: `${addMonths(start, -30)}-01`,
    tenureMonths: 120, firstInstalmentDate: firstDayOfMonth(start),
    currentOutstanding: rupees(10_20_000), historyFrom: firstDayOfMonth(start),
    repaymentAccountId: acc.savings,
  }));
  const personalTakenIn = months[14]!;
  const personalLoan = did("createLoan", () => createLoan(db, actor, {
    lender: "Axis Bank", nickname: "Axis personal loan", loanType: "personal",
    interestModel: "flat", annualRatePct: 11.5,
    sanctioned: rupees(4_00_000), sanctionDate: `${personalTakenIn}-08`,
    tenureMonths: 36, firstInstalmentDate: `${addMonths(personalTakenIn, 1)}-05`,
    repaymentAccountId: acc.savings,
  }));
  did("recordDisbursement", () => recordDisbursement(db, actor, {
    loanId: personalLoan.id, date: `${personalTakenIn}-08`, amount: rupees(4_00_000),
    destination: "budget-account", destinationAccountId: acc.savings,
  }));
  // A tranche that never touches the budget: R15.3's builder payment.
  const homeLoan = did("createLoan", () => createLoan(db, actor, {
    lender: "SBI", nickname: "Home loan", loanType: "home-under-construction",
    interestModel: "reducing", annualRatePct: 8.6,
    sanctioned: rupees(45_00_000), sanctionDate: `${months[8]!}-12`,
    tenureMonths: 240, repaymentAccountId: acc.savings, holderMemberId: ravi.id,
  }));
  // H2.2 / UI-14 · Whose it is, said again on the loan page: Ravi's, shared.
  // Its envelope stays in the household budget (only a private loan's moves).
  did("setLoanVisibility", () => setLoanVisibility(db, actor, homeLoan.id, {
    holderMemberId: ravi.id, visibility: "household",
  }));
  did("recordDisbursement", () => recordDisbursement(db, actor, {
    loanId: homeLoan.id, date: `${months[9]!}-05`, amount: rupees(9_00_000),
    destination: "third-party", note: "Builder — slab 1",
  }));
  /*
   * UI-14 · A loan only Ravi sees: a two-wheeler loan paid to the dealer and
   * repaid from his own account. Marked private, its payment envelope moves
   * out of the household budget into his own, so nobody else meets its name,
   * its EMI target or its instalments on the budget, in Reports or in Activity.
   * Made shared first and then made private, the way the loan page does it.
   */
  const bikeTakenIn = months[22]!;
  const bikeLoan = did("createLoan", () => createLoan(db, actor, {
    lender: "IDFC First Bank", nickname: "Bike loan", loanType: "other",
    interestModel: "reducing", annualRatePct: 9.5,
    sanctioned: rupees(90_000), sanctionDate: `${bikeTakenIn}-18`,
    tenureMonths: 24, firstInstalmentDate: `${addMonths(bikeTakenIn, 1)}-05`,
    repaymentAccountId: acc.hisOwn, holderMemberId: ravi.id,
  }));
  did("setLoanVisibility", () => setLoanVisibility(db, actor, bikeLoan.id, {
    holderMemberId: ravi.id, visibility: "private",
  }));
  did("recordDisbursement", () => recordDisbursement(db, actor, {
    loanId: bikeLoan.id, date: `${bikeTakenIn}-18`, amount: rupees(90_000),
    destination: "third-party", note: "Paid to the dealer",
  }));

  // ------------------------------------------------------------- investments
  /*
   * HARVEST-1 · Ravi's, named. A demat account that names no holder in a
   * household of four is nobody's in particular, so its long-term gains used
   * nobody's s112A exemption and the tax page could only list them as left
   * out. Named, they count in his estimate and the tax-free gains card has
   * something to suggest.
   */
  const demat = did("createAssetAccount", () =>
    createAssetAccount(db, actor, { name: "Zerodha", subtype: "investment", holderMemberId: ravi.id }));
  const gold = did("createAssetAccount", () =>
    createAssetAccount(db, actor, { name: "Gold (SafeGold)", subtype: "commodity" }));
  const nps = did("createAssetAccount", () =>
    createAssetAccount(db, actor, { name: "NPS", subtype: "retirement", holderMemberId: ravi.id }));
  /*
   * N7 · An account held in another currency, which the feature flag allowed and
   * no scenario ever created. Priya worked in Singapore for two years before the
   * household moved back and the balance stayed where it was: an ordinary reason
   * for an Indian household to hold a foreign account, and the one case where a
   * hand-entered valuation is not in rupees.
   */
  /*
   * td 03-12 decision 10 · The savings account is a savings account: watched
   * here, in Singapore dollars, and money she could draw tomorrow. It was a
   * "retirement balance" so that it would count, and FIRE then listed ₹29 lakh
   * of it as locked until sixty. Her CPF is the part that really is locked,
   * and it stays a hand-valued retirement balance in SGD (N7's path).
   */
  const overseas = did("createAssetAccount", () => createAssetAccount(db, actor, {
    name: "CPF (Singapore)", subtype: "retirement", currency: "SGD", holderMemberId: priya.id,
  }));
  const dbsSavings = did("createAccount", () => createAccount(db, actor, {
    name: "DBS Singapore (savings)", kind: "tracking", subtype: "savings", currency: "SGD",
    institution: "DBS Bank", last4: "5521", holderMemberId: priya.id,
    openingBalance: rupees(42_000), openingDate: opened,
  })).id;
  acc.dbs = dbsSavings;

  const flexi = did("findOrCreateInstrument", () => findOrCreateInstrument(db, actor, {
    name: "Parag Parikh Flexi Cap Fund - Direct Plan - Growth",
    kind: "mutual-fund", symbol: "122639", isin: "INF879O01019", provider: "mfapi",
  }));
  const index = did("findOrCreateInstrument", () => findOrCreateInstrument(db, actor, {
    name: "UTI Nifty 50 Index Fund - Direct Plan - Growth",
    kind: "mutual-fund", symbol: "120716", isin: "INF789F01XA0", provider: "mfapi",
  }));
  const apple = did("findOrCreateInstrument", () => findOrCreateInstrument(db, actor, {
    name: "Apple Inc", kind: "equity", symbol: "AAPL", currency: "USD", provider: "alphavantage",
  }));
  did("classifyInstrument", () =>
    classifyInstrument(db, actor, flexi.id, { assetClass: "equity", region: "domestic" }));
  did("classifyInstrument", () =>
    classifyInstrument(db, actor, apple.id, { assetClass: "equity", region: "international" }));
  // PRICES-1 · Its ISIN beside its ticker. A dollar share is not priced from
  // the Indian exchanges' files, so this changes no price, only what it is known by.
  did("setInstrumentIdentifier", () =>
    setInstrumentIdentifier(db, actor, apple.id, { isin: "US0378331005", symbol: "AAPL" }));
  /*
   * The index fund is the one the household sells, and its gain is what the
   * tax screen has to place. Left unclassified it is correctly refused rather
   * than guessed — which is the right behaviour and a poor demonstration of
   * it, since the demo would show nothing but a warning.
   */
  did("classifyInstrument", () =>
    classifyInstrument(db, actor, index.id, { assetClass: "equity", region: "domestic" }));

  /*
   * PRICES-1 · A share and an ETF listed in India, known by their ISIN and NSE
   * symbol, so their holding pages show "Where its price comes from" with the
   * exchanges' end-of-day files. Here their prices are recorded like every
   * other price in this file (source "sim"); a running instance with
   * BHAVCOPY_PRICES on replaces them with the day's close, as it does the
   * funds' NAVs. The identifiers are the instruments' public ones; the units,
   * dates and prices bought at are invented.
   */
  const infosys = did("findOrCreateInstrument", () => findOrCreateInstrument(db, actor, {
    name: "Infosys Ltd", kind: "equity", currency: "INR", provider: "manual", listed: true,
  }));
  did("setInstrumentIdentifier", () =>
    setInstrumentIdentifier(db, actor, infosys.id, { isin: "INE009A01021", symbol: "INFY" }));
  const niftyBees = did("findOrCreateInstrument", () => findOrCreateInstrument(db, actor, {
    name: "Nippon India ETF Nifty 50 BeES", kind: "etf", currency: "INR", provider: "manual",
  }));
  did("setInstrumentIdentifier", () =>
    setInstrumentIdentifier(db, actor, niftyBees.id, { isin: "INF204KB14I2", symbol: "NIFTYBEES" }));
  did("classifyInstrument", () =>
    classifyInstrument(db, actor, infosys.id, { assetClass: "equity", region: "domestic" }));
  did("classifyInstrument", () =>
    classifyInstrument(db, actor, niftyBees.id, { assetClass: "equity", region: "domestic" }));
  /*
   * Their prices follow a fixed path rather than `rand()`: drawing from the
   * generator here would shift every figure drawn after it, and the rest of the
   * household would come out different from the one the suite was built on.
   */
  const infosysOn = (ix: number): number => 1_380 * (1 + 0.004 * ix) + 45 * Math.sin(ix / 2);
  /** A gram of gold, which is what one bond is priced as. */
  const sgbOn = (ix: number): number => Math.round(6_300 * (1 + 0.025 * ix) + 120 * Math.sin(ix / 4));
  const sgb = did("findOrCreateInstrument", () => findOrCreateInstrument(db, actor, {
    name: "SGB 2021-22 Series VIII", kind: "bond", currency: "INR", provider: "manual",
  }));
  did("classifyInstrument", () =>
    classifyInstrument(db, actor, sgb.id, { assetClass: "gold", region: "domestic" }));
  const niftyBeesOn = (ix: number): number => 218 * (1 + 0.011 * ix) + 6 * Math.sin(ix / 3);

  let flexiNav = 58, indexNav = 112, applePrice = 168, usdInr = 82.5, sgdInr = 61.2;
  let goldValue = 1_90_000, npsValue = 2_40_000;
  /** What the NPS was worth each month, for the CAS that reports it. */
  const npsAt: number[] = [];
  // In Singapore dollars, because that is what the account is in.
  let overseasValue = 42_000;
  /** CPF is about two fifths of what the savings account began with. */
  const CPF_SHARE = 0.45;

  // --------------------------------------------------------------- schedules
  const rentSchedule = did("createSchedule", () => createSchedule(db, actor, {
    /*
     * Paid from Ravi's own account against the household's envelope, which is
     * what a commitment is *for*: the money stays in his account until a shared
     * bill is actually paid out of it, and that is what draws the commitment
     * down. Pointed at the joint account instead, his envelope would only ever
     * grow, and the household page would show a number nobody could explain.
     */
    name: "Rent", accountId: acc.hisOwn, categoryId: cat("Rent"),
    amount: -rupees(38_000) as Paise, recurrence: "monthly", nextDue: day(months[0]!, 3),
  }));
  /*
   * Rent is not one thing. ₹38,000 leaves the account on one date and is rent,
   * maintenance and parking — which is why a schedule can split: otherwise this
   * is entered and split by hand twelve times a year.
   */
  did("setScheduleSplits", () => setScheduleSplits(db, actor, rentSchedule.id, [
    { categoryId: cat("Rent"), amount: -rupees(34_000) as Paise },
    { categoryId: cat("Household"), amount: -rupees(4_000) as Paise, memo: "Maintenance" },
  ]));

  const salarySchedule = did("createSchedule", () => createSchedule(db, actor, {
    // Money coming in: a positive amount and no envelope, which is the only
    // shape the guard lets through without one.
    name: "Rent from the Kochi flat", accountId: acc.savings, amount: rupees(12_000),
    recurrence: "monthly", nextDue: day(months[0]!, 20),
  }));
  const gymSchedule = did("createSchedule", () => createSchedule(db, actor, {
    name: "Cult.fit", accountId: acc.priyaCard, categoryId: cat("Medical"),
    amount: -rupees(1_499) as Paise, recurrence: "monthly", nextDue: day(months[0]!, 12),
    isSubscription: true,
  }));

  // ------------------------------------------------------------------- goals
  const tripGoal = did("createGoal", () => createGoal(db, actor, {
    name: "Kerala trip", targetAmount: rupees(1_20_000),
    targetDate: `${months[20]!}-01`, budgetId: household,
  }));
  const laptopGoal = did("createGoal", () => createGoal(db, actor, {
    name: "New laptop", targetAmount: rupees(1_40_000), budgetId: hisBudget.id,
  }));
  const abandonedGoal = did("createGoal", () => createGoal(db, actor, {
    name: "Standing desk", targetAmount: rupees(30_000), budgetId: household,
  }));
  /*
   * One goal that is never finished and never abandoned, because the other two
   * are: the trip is completed in the last month and the desk is deleted in the
   * first, and a household with no goal in progress has nothing to show on the
   * screen that exists to show progress.
   */
  const emergencyGoal = did("createGoal", () => createGoal(db, actor, {
    name: "Emergency fund", targetAmount: rupees(6_00_000),
    targetDate: `${addMonths(thisMonth, 20)}-01`, budgetId: household,
  }));
  did("updateGoal", () => updateGoal(db, actor, tripGoal.id, {
    name: "Kerala trip", targetAmount: rupees(1_35_000), targetDate: `${months[20]!}-01`,
  }));
  did("deleteGoal", () => deleteGoal(db, actor, abandonedGoal.id));

  // ------------------------------------------------------- lending to family
  const cousin = did("createFamilyLoan", () => createFamilyLoan(db, actor, {
    counterparty: "Cousin Arun", agreedTotal: rupees(60_000), holderMemberId: ravi.id,
  }));
  const neighbour = did("createFamilyLoan", () => createFamilyLoan(db, actor, {
    counterparty: "Neighbour Suresh", holderMemberId: priya.id, visibility: "private",
  }));

  // ------------------------------------------------------------ insurance
  // INSURANCE-1 · The register posts nothing, so none of this moves a figure.
  const familyHealth = did("createPolicy", () => createPolicy(db, actor, {
    insurer: "Star Health", kind: "health", premium: rupees(24_000) as Paise, frequency: "yearly",
    sumAssured: rupees(10_00_000) as Paise, nextDue: `${addMonths(thisMonth, 1)}-15`,
    covered: "Ravi, Priya, Anu", taxGroup: "80d-self", holderMemberId: ravi.id,
  }));
  const ravisTerm = did("createPolicy", () => createPolicy(db, actor, {
    insurer: "HDFC Life", kind: "term-life", premium: rupees(1_450) as Paise, frequency: "monthly",
    sumAssured: rupees(1_00_00_000) as Paise, nextDue: `${addMonths(thisMonth, 1)}-05`,
    policyNumber: "TL-00991234", nominee: "Priya", taxGroup: "80c",
    holderMemberId: ravi.id, visibility: "private",
  }));
  const car = did("createPolicy", () => createPolicy(db, actor, {
    insurer: "ICICI Lombard", kind: "vehicle", premium: rupees(11_200) as Paise, frequency: "yearly",
    nextDue: `${addMonths(thisMonth, -2)}-20`,
  }));
  const mistaken = did("createPolicy", () => createPolicy(db, actor, {
    insurer: "Duplicate entry", kind: "other", premium: rupees(100) as Paise, frequency: "single",
  }));
  did("updatePolicy", () => updatePolicy(db, actor, familyHealth.id, {
    insurer: "Star Health", kind: "health", premium: rupees(26_500) as Paise, frequency: "yearly",
    sumAssured: rupees(15_00_000) as Paise, nextDue: `${addMonths(thisMonth, 1)}-15`,
    covered: "Ravi, Priya, Anu", taxGroup: "80d-self", holderMemberId: ravi.id,
  }));
  did("markPremiumPaid", () => markPremiumPaid(db, actor, ravisTerm.id));
  // The renewal went unpaid and the cover lapsed a month later, a month ago.
  did("setPolicyStatus", () => setPolicyStatus(db, actor, car.id, "lapsed", `${addMonths(thisMonth, -1)}-20`));
  did("deletePolicy", () => deletePolicy(db, actor, mistaken.id));

  // ------------------------------------------------------- family handbook
  // FAMILY-1 · Details only: nothing here moves a figure either.
  did("setHandbookDetails", () => setHandbookDetails(db, actor, "account", acc.savings, {
    nominee: "Priya", papersKept: "Passbook in the steel almirah", contact: "HDFC branch, Anna Nagar",
  }));
  did("setHandbookDetails", () => setHandbookDetails(db, actor, "insurance-policy", ravisTerm.id, {
    papersKept: "Policy bond in locker 214",
  }));
  did("setHandbookNote", () => setHandbookNote(db, actor, ravi.id, "Call our CA, Mr. Menon, first."));

  did("setMutedKinds", () => setMutedKinds(db, actor, ["subscription-due"]));

  // =========================================================== the month loop
  let emiConverted = false;
  let ratesChanged = false;
  let prepaid = false;
  let reconciled = false;

  const spend = (
    account: string, category: string | null, amount: number, payee: string, date: IsoDate,
    extra: { cardId?: string; owner?: string; cleared?: boolean } = {},
  ) => did("createTransaction", () => createTransaction(db, actor, {
    accountId: account, amount: rupees(-Math.max(10, amount)) as Paise, date,
    categoryId: category, payeeName: payee,
    cleared: extra.cleared ?? date < addDays(today, -3),
    cardId: extra.cardId,
    ownerMemberId: extra.owner ?? (rand() < 0.4 ? priya.id : ravi.id),
  }));

  /** An account's balance at the end of a day, as its register would show it. */
  const balanceOn = (accountId: string, date: IsoDate): number =>
    (queryOne<{ opening_balance: number }>(
      db, `SELECT opening_balance FROM accounts WHERE id = ?`, accountId,
    )?.opening_balance ?? 0) +
    (queryOne<{ total: number }>(
      db,
      `SELECT COALESCE(SUM(amount),0) AS total FROM transactions
        WHERE account_id = ? AND deleted_at IS NULL AND date <= ?`,
      accountId, date,
    )?.total ?? 0);
  /** FX · A foreign account's balance in its own currency, as the bank shows it. */
  const nativeOn = (accountId: string, date: IsoDate): number =>
    queryOne<{ total: number }>(
      db,
      `SELECT COALESCE(a.opening_balance_native, 0) + COALESCE((
          SELECT SUM(COALESCE(t.native_amount, 0)) FROM transactions t
           WHERE t.account_id = a.id AND t.deleted_at IS NULL AND t.date <= ?), 0) AS total
         FROM accounts a WHERE a.id = ?`,
      date, accountId,
    )?.total ?? 0;
  /**
   * Whether the wallet can pay this without going below zero — on the day, and

   * on every later day already written, since the month is not written in date
   * order.
   */
  const cashCovers = (amount: number, date: IsoDate): boolean => {
    const lowest = queryOne<{ lowest: number | null }>(
      db,
      `WITH days AS (
         SELECT DISTINCT date FROM transactions
          WHERE account_id = ? AND deleted_at IS NULL AND date >= ?
         UNION SELECT ?
       )
       SELECT MIN((SELECT COALESCE(SUM(t.amount),0) FROM transactions t
                    WHERE t.account_id = ? AND t.deleted_at IS NULL AND t.date <= days.date)) AS lowest
         FROM days`,
      acc.cash, date, date, acc.cash,
    )?.lowest ?? 0;
    const opening = queryOne<{ opening_balance: number }>(
      db, `SELECT opening_balance FROM accounts WHERE id = ?`, acc.cash,
    )?.opening_balance ?? 0;
    return opening + lowest >= rupees(Math.max(10, amount));
  };
  /** A transfer a person would type: whole hundreds of rupees. */
  const roundedDown = (amount: number): Paise => (Math.floor(amount / rupees(100)) * rupees(100)) as Paise;

  months.forEach((month, ix) => {
    const isCurrent = month === thisMonth;
    const cap = isCurrent ? Number(today.slice(-2)) : 28;
    const live = (d: number): boolean => d <= cap;
    const departed = ix > DEPARTURE_AT;
    const anilHere = !departed || ix > RETURN_AT;

    // --------------------------------------------------------------- income
    if (live(28)) {
      const raise = 1 + Math.floor(ix / 12) * 0.08;
      const salary = tidy(78_000 * raise);
      did("createTransaction", () => createTransaction(db, actor, {
        accountId: acc.priyaSavings, amount: rupees(salary), date: day(month, 28),
        payeeName: "Salary — Nirvana Labs", cleared: true, ownerMemberId: priya.id,
      }));
      // RATES-1 · Her and her employer's 12% of basic, into the EPF the same day.
      did("createTransaction", () => createTransaction(db, actor, {
        accountId: acc.epf, amount: rupees(tidy(salary * 0.4 * 0.24)), date: day(month, 28),
        payeeName: "EPFO", memo: "Employee and employer share", cleared: true, ownerMemberId: priya.id,
      }));
      if (month.endsWith("-03")) {
        did("createTransaction", () => createTransaction(db, actor, {
          accountId: acc.priyaSavings, amount: rupees(tidy(salary * between(8, 16) / 10)),
          date: day(month, 28), payeeName: "Annual bonus", cleared: true, ownerMemberId: priya.id,
        }));
      }
    }

    // Ravi's consulting, into his own budget's account.
    const invoices = rand() < 0.1 ? 0 : between(1, 3);
    for (let c = 0; c < invoices; c++) {
      const d = between(2, 26);
      if (!live(d)) continue;
      did("createTransaction", () => createTransaction(db, actor, {
        accountId: acc.hisOwn, amount: rupees(tidy(between(34_000, 96_000) * (rand() < 0.14 ? 2.4 : 1))),
        date: day(month, d), cleared: true, ownerMemberId: ravi.id,
        payeeName: pick(["Consulting retainer", "Client invoice", "Project milestone"]),
      }));
    }

    /*
     * Anil's salary, into his own account — while he is here.
     *
     * On the 26th, not the 30th. A past month is only simulated to the 28th, so
     * a payday on the 30th never happened at all: his budget ran for three years
     * on its opening balance, Ready to Assign went further into the red every
     * month, and every figure downstream of it was wrong in a way that looked
     * like an engine bug rather than a missing transaction.
     */
    if (anilHere && live(26)) {
      did("createTransaction", () => createTransaction(db, actor, {
        accountId: acc.anilOwn, amount: rupees(tidy(between(52_000, 58_000))),
        date: day(month, 26), payeeName: "Salary — Fern Systems",
        cleared: true, ownerMemberId: anil.id,
      }));
    }

    /*
     * FX · Ravi takes on a client in the United States a year in, paid in
     * dollars into an EEFC account in his own budget. Each invoice is income
     * there at the day's rate; most of it is converted into his rupee account
     * a few days later, at a rate a little under the reference one, which is
     * the bank's spread the transfer shows. Amounts follow a fixed path, not
     * rand(), so the rest of the household is drawn as it always was.
     */
    if (ix === 12 && live(1)) {
      acc.usd = did("createAccount", () => createAccount(db, actor, {
        name: "ICICI EEFC (USD)", kind: "budget", subtype: "current", institution: "ICICI Bank",
        last4: "4120", currency: "USD", openingBalance: 0 as Paise, openingDate: day(month, 1),
        holderMemberId: ravi.id, budgetId: hisBudget.id, visibility: "private",
      })).id;
    }
    if (acc.usd && ix >= 12) {
      if (live(15)) {
        did("createTransaction", () => createTransaction(db, actor, {
          accountId: acc.usd, amount: rupees(600 + (ix % 4) * 100) as Paise, date: day(month, 15),
          payeeName: "Lumen Analytics Inc", memo: "Invoice, in dollars", cleared: true, ownerMemberId: ravi.id,
        }));
      }
      if (live(20)) {
        const held = nativeOn(acc.usd, day(month, 20));
        const send = Math.floor((held * 0.8) / rupees(100)) * rupees(100);
        if (send >= rupees(100)) {
          did("createTransfer", () => createTransfer(db, actor, {
            fromAccountId: acc.usd, toAccountId: acc.hisOwn, fromAmount: send as Paise,
            amount: Math.round(send * usdInr * 0.992) as Paise, date: day(month, 20),
            memo: "Dollars to rupees",
          }));
        }
      }
    }
    /*
     * FX · Anil comes back from two years in Dubai (he left at month 24) with
     * his dirham account still open: opened in rupees by mistake and switched
     * to AED while it was empty, then credited with his end-of-service
     * gratuity, which he brings home in lumps.
     */
    if (ix === RETURN_AT + 1 && live(3)) {
      acc.aed = did("createAccount", () => createAccount(db, actor, {
        name: "Emirates NBD (AED)", kind: "budget", subtype: "savings", institution: "Emirates NBD",
        last4: "3307", openingBalance: 0 as Paise, openingDate: day(month, 1),
        holderMemberId: anil.id, budgetId: anilBudget.id,
      })).id;
      did("setAccountCurrency", () => setAccountCurrency(db, actor, acc.aed, "AED"));
      did("createTransaction", () => createTransaction(db, actor, {
        accountId: acc.aed, amount: rupees(24_000) as Paise, date: day(month, 3),
        payeeName: "Al Noor Trading LLC", memo: "End-of-service gratuity", cleared: true,
        ownerMemberId: anil.id,
      }));
    }
    if (acc.aed && ix > RETURN_AT + 1) {
      if (live(12)) {
        did("createTransaction", () => createTransaction(db, actor, {
          accountId: acc.aed, amount: -rupees(89) as Paise, date: day(month, 12),
          categoryId: anilOut.id, payeeName: "du", memo: "Dubai number, kept", cleared: true,
          ownerMemberId: anil.id,
        }));
      }
      if (live(8) && nativeOn(acc.aed, day(month, 8)) >= rupees(4_500)) {
        const aedInr = usdInr / 3.6725;
        did("createTransfer", () => createTransfer(db, actor, {
          fromAccountId: acc.aed, toAccountId: acc.anilOwn, fromAmount: rupees(4_000) as Paise,
          amount: Math.round(rupees(4_000) * aedInr * 0.99) as Paise, date: day(month, 8),
          memo: "Dirhams home",
        }));
      }
    }

    // Meera's pension, into the household, while she is here.
    if (!departed && live(5)) {
      did("createTransaction", () => createTransaction(db, actor, {
        accountId: acc.meeraSavings, amount: rupees(24_000), date: day(month, 5),
        payeeName: "Pension", cleared: true, ownerMemberId: meera.id,
      }));
    }

    /*
     * ----------------------------------------------------------- assignment
     *
     * Zero-based means you can only assign money you actually have, so this
     * reads Ready to Assign and stops when it runs out — the same discipline
     * the app asks of a person, and the only way a simulated household stays a
     * plausible one. Copying last month's numbers blind, which is what this did
     * first, drifted into Ready to Assign at minus sixty-two lakh by month
     * thirty-six: arithmetically consistent, and not a household anybody would
     * recognise.
     *
     * Order is the priority: the roof first, then food and the bills, then the
     * cards, then whatever is left goes to the goals.
     */
    const available = (): number => {
      const state = computeBudget(loadEngineInput(db, { through: month, budgetId: household })).get(month);
      return state?.readyToAssign ?? 0;
    };
    const fund = (categoryId: string, wanted: number): void => {
      const room = available();
      if (room <= 0) return;
      const amount = Math.min(rupees(wanted), room);
      if (amount <= 0) return;
      did("addAssigned", () => addAssigned(db, actor, month, categoryId, amount as Paise));
    };

    if (ix === 0) {
      did("setAssigned", () => setAssigned(db, actor, month, cat("Rent"), rupees(1) as Paise));
      did("copyAssignmentsFromMonth", () => copyAssignmentsFromMonth(db, actor, month, month));
    } else if (ix % 9 === 4) {
      // Once in a while they start from last month rather than from zero, which
      // is what the button is for — and then top up below like any other month.
      did("copyAssignmentsFromMonth", () => copyAssignmentsFromMonth(db, actor, months[ix]!, months[ix - 1]!));
    }

    /*
     * The loans get their EMIs, because that is what their envelopes are for:
     * the instalment is paid out of the envelope, the way a card's bill is.
     */
    /*
     * A settled or paid-off loan's envelope keeps what was set aside for instalments that
     * will never come; a person gives it back to Ready to Assign the month
     * after, which is what funds the rest of this month.
     */
    for (const loan of listLoans(db, { includeClosed: true })) {
      if (!loan.closed_at && (projectLoan(db, loan.id)?.outstanding ?? 1) > 0) continue;
      const envelope = paymentCategoryForLoan(db, loan.id);
      if (!envelope) continue;
      const state = computeBudget(loadEngineInput(db, { through: month, budgetId: household })).get(month);
      const left = state?.categories.get(envelope.id)?.balance ?? 0;
      if (left > 0) did("addAssigned", () => addAssigned(db, actor, month, envelope.id, -left as Paise));
    }
    for (const loan of listLoans(db)) {
      const envelope = paymentCategoryForLoan(db, loan.id);
      const p = projectLoan(db, loan.id);
      if (!envelope || !p) continue;
      const due = p.preEmi ?? p.emi;
      if (due > 0) fund(envelope.id, due / 100);
    }

    // The cards get what they are actually carrying, as far as there is money.
    for (const c of [cardCat, axisCat, priyaCardCat]) {
      if (!c) continue;
      const owed = -(queryOne<{ total: number }>(
        db,
        `SELECT COALESCE(SUM(t.amount),0) AS total FROM transactions t
          WHERE t.account_id = (SELECT payment_account_id FROM categories WHERE id = ?)
            AND t.deleted_at IS NULL AND substr(t.date,1,7) = ?`,
        c.id, month,
      )?.total ?? 0);
      if (owed > 0) fund(c.id, owed / 100);
    }

    /*
     * Each envelope is topped up to what the month needs, counting what it
     * already holds. Topping up to the month's figure whatever was left over
     * stranded lakhs in Rent, Eating out and Cab / auto by month 36, while
     * Ready to Assign started each month below zero and the demo opened with
     * every envelope "Not funded". The SIPs and the utilities each have their
     * own envelope now, so they are funded too.
     */
    const monthlyNeeds: [string, number][] = [
      ["Rent", 34_000], ["Groceries", 22_000 + between(-800, 1_400)], ["Eating out", 9_000],
      ["Cab / auto", 7_000], ["Electricity", 3_000], ["Domestic help", 5_000],
      ["Medical", 4_000], ["Personal", 10_000], ["Household", 5_000], ["Broadband", 3_000],
      ["Mobile recharge", 3_000], ["Water", 3_000], ["Investments", 25_000],
    ];
    for (const [name, amount] of monthlyNeeds) {
      if (!catIds.has(name)) continue;
      const state = computeBudget(loadEngineInput(db, { through: month, budgetId: household })).get(month);
      const have = state?.categories.get(cat(name))?.balance ?? 0;
      if (have < rupees(amount)) fund(cat(name), amount - have / 100);
    }
    fund(gifts.id, 3_000);

    if (ix % 7 === 3) {
      did("moveMoney", () => moveMoney(db, actor, {
        month, fromCategoryId: cat("Personal"), toCategoryId: cat("Groceries"),
        amount: rupees(1_500) as Paise,
      }));
    }
    // Holding income back for next month, but only what there is to hold.
    // Early in the run: once BUDGET-18 stopped paid-off card overspends from
    // being offered again, this household has nothing spare by its first year's
    // end, and a hold of nothing exercises nothing.
    if (ix === 2) {
      const spare = Math.min(rupees(1_50_000), Math.max(0, available()));
      if (spare > 0) did("setHeld", () => setHeld(db, actor, month, spare as Paise));
    }

    // --------------------------------------------------------- the spending
    const shops: [string, keyof typeof PAYEES, number, number][] = [
      ["Groceries", "grocers", 6, 4_200],
      ["Eating out", "food", 5, 1_100],
      ["Cab / auto", "travel", 5, 700],
      ["Personal", "shops", 3, 2_400],
      ["Medical", "health", 1, 1_800],
    ];
    for (const [category, list, count, typical] of shops) {
      if (!catIds.has(category)) continue;
      for (let i = 0; i < count; i++) {
        const d = between(1, 28);
        if (!live(d)) continue;
        const onCard = rand() < 0.55;
        // Drawn in the same order as always, so the rest of the run is unchanged.
        const account = onCard ? pick([acc.hdfcCard, acc.priyaCard, acc.axisCard]) : pick([acc.savings, acc.cash]);
        const amount = tidy(typical * (0.5 + rand()));
        const payee = pick(PAYEES[list]);
        // WEBUX-5 · Not enough in the wallet, so it goes on the bank card.
        const from = account === acc.cash && !cashCovers(amount, day(month, d)) ? acc.savings : account;
        spend(from, cat(category), amount, payee, day(month, d));
      }
    }
    // Utilities, always on a bank account, always the same week.
    // Each to its own envelope: filed all to Electricity, the broadband and
    // mobile envelopes piled up money nothing ever spent (₹31,500 by month 36)
    // while Electricity was overspent every month.
    const UTILITY_ENVELOPE: Record<string, string> = {
      "BESCOM": "Electricity", "ACT Fibernet": "Broadband", "Airtel": "Mobile recharge",
      "Bangalore Water Supply": "Water",
    };
    for (const name of PAYEES.utility) {
      const d = between(6, 12);
      if (!live(d)) continue;
      const envelope = catIds.has(UTILITY_ENVELOPE[name] ?? "") ? UTILITY_ENVELOPE[name]! : "Electricity";
      spend(acc.savings, cat(envelope), tidy(between(900, 3_400)), name, day(month, d));
    }
    // An add-on card charge: liable to Ravi, spent by Priya (R6.e/R6.k).
    if (live(19)) {
      spend(acc.axisCard, cat("Personal"), tidy(between(1_200, 6_000)), pick(PAYEES.shops),
        day(month, 19), { cardId: acc.addOn, owner: priya.id });
    }
    // A refund: money coming back into a spending category.
    if (ix % 6 === 2 && live(21)) {
      did("createTransaction", () => createTransaction(db, actor, {
        accountId: acc.priyaCard, amount: rupees(tidy(between(400, 2_200))), date: day(month, 21),
        categoryId: cat("Personal"), payeeName: "Myntra refund", cleared: true,
        ownerMemberId: priya.id,
      }));
    }

    /*
     * ------------------------------------------------------- the statement
     *
     * Money does not only arrive by being typed. Once a quarter the bank's CSV
     * is imported the way a household actually does it: parse, guess the
     * columns, ingest, and then work the review queue — approve most, file one
     * by hand, merge a duplicate that was already entered, and dismiss a row
     * that was somebody else's.
     *
     * `04` §1's whole pipeline lives here and nothing else in this scenario
     * touched it: the parser, the mapping guess, the duplicate tiers, the rules
     * and the queue were exercised by unit tests alone, against fixtures, never
     * against three years of a household's own ledger.
     */
    if (ix % 3 === 2 && ix > 3) {
      const rows: string[][] = [["Date", "Narration", "Debit", "Credit", "Ref"]];
      /*
       * WEBUX-4 · A statement lists what has happened. This block was the one
       * place without the `live` guard every other one has, and the current
       * month is always a statement month, so any re-seed before the 21st filed
       * cleared rows on days still to come — 21-11-2026 at the top of the HDFC
       * register on 01-11-2026, and future spending in this month's Activity.
       * The amounts are still drawn, so the months after keep their figures.
       */
      const line = (d: number, narration: string, debit: number, ref: string) => {
        if (!live(d)) return;
        rows.push([day(month, d).split("-").reverse().join("-"), narration,
                   debit > 0 ? debit.toFixed(2) : "", debit < 0 ? (-debit).toFixed(2) : "", ref]);
      };

      /*
       * The shape a bank actually prints: rail, reference, merchant. The first
       * cut here was "UPI/DMART/4471920/GROCERY", with a trailing purpose field
       * that no statement in a corpus of seventy-seven real ones carries — and
       * because the merchant is taken as the longest segment, "GROCERY" won.
       * Every learned rule was therefore about a payee called "Grocery", matched
       * nothing, and three years of imports applied no rules at all.
       */
      line(4, "UPI/447192012345/DMART", tidy(between(1_800, 4_200)), `R${ix}01`);
      // CARDS-REG-3 · The month's UPI Lite top-up, which Review offers as a
      // move to the wallet rather than spending.
      if (acc.upiLite) line(3, "UPI LITE/TOPUP/556600112233", 2_000, `R${ix}L1`);
      // RATES-4 · Once, a partial EPF withdrawal for the flat's repairs: a
      // transfer out of Priya's EPF, not income.
      if (ix === 26) line(16, "NEFT/EPFO/PF ADVANCE/KR0011223344", -60_000, `R${ix}E1`);
      line(7, "UPI/883012345678/BESCOM", tidy(between(900, 2_600)), `R${ix}02`);
      line(12, "NEFT/LANDLORD/RENT", 0.01, `R${ix}03`);
      /*
       * `04` §4's own example: the same order arrives twice, once because
       * somebody typed it and once because the bank put it on the statement.
       * Without one of these the review queue never has a duplicate in it, and
       * the tiers, the merge and the "two people at the same restaurant" case
       * are exercised by fixtures alone.
       */
      const alsoTyped = tidy(between(300, 900));
      if (live(17)) spend(acc.savings, cat("Eating out"), alsoTyped, "Swiggy", day(month, 17));
      line(17, "UPI/992130045511/SWIGGY", alsoTyped, `R${ix}04`);
      line(21, "IMPS/CREDIT/REFUND", -tidy(between(200, 1_400)), `R${ix}05`);

      // Nothing has cleared yet this month: no statement to import.
      const mapping = rows.length > 1 ? did("guessMapping", () => guessMapping(rows)) : null;
      if (mapping) {
        const parsed = did("applyMapping", () => applyMapping(rows, mapping));
        // The household teaches the app this layout once, and it is recognised
        // every quarter after (F6.4).
        if (ix === 5) {
          const profile = did("saveProfile", () => saveProfile(db, actor, {
            name: "HDFC statement", accountId: acc.savings,
            headers: rows[0]!, mapping,
          }));
          did("markProfileUsed", () => markProfileUsed(db, profile.id));
        }

        const result = did("ingest", () => ingest(db, actor, {
          accountId: acc.savings, source: "csv", adapter: "hdfc",
          fileName: `hdfc-${month}.csv`, records: parsed.records,
          errors: parsed.errors, rowsRead: rows.length - 1,
        }));
        void result;

        // Work the queue the way a person does.
        // "pending" is what the column actually says; "staged" is the table's name.
        const queue = listStaged(db).filter((r) => r.status === "pending");
        queue.forEach((row, n) => {
          if (row.transfer_account_id) {
            did("approveStagedAsTransfer", () => approveStagedAsTransfer(db, actor, row.id, row.transfer_account_id!));
          } else if (row.duplicate_of_id) {

            did("mergeStaged", () => mergeStaged(db, actor, row.id));
          } else if (n === queue.length - 1) {
            did("rejectStaged", () => rejectStaged(db, actor, row.id, "not ours"));
          } else {
            did("approveStaged", () => approveStaged(db, actor, row.id, {
              categoryId: row.amount < 0 ? cat("Groceries") : null,
            }));
          }
        });
      }
    }

    /*
     * L2 · A year in, the household starts believing the app's suggestions.
     *
     * This used to happen only in the last few lines of the run, which meant the
     * middle of the feature was never exercised: forty-three rules proposed,
     * none confirmed, and therefore none ever applied to anything. The
     * `rule_applications` table came out of a three-year simulation with zero
     * rows in it. Confirming here leaves two dozen months of imports for the
     * rules to actually file.
     */
    if (ix === 12) {
      const proposed = did("proposeCategoryRules", () => proposeCategoryRules(db, actor));
      const waiting = queryAll<{ id: string; conditions_json: string; actions_json: string }>(
        db,
        `SELECT id, conditions_json, actions_json FROM rules
          WHERE proposed = 1 AND dismissed_at IS NULL
          ORDER BY strength IS NULL, strength DESC LIMIT 8`,
      );
      // The strongest are taken; the last is told to stop asking.
      for (const [n, rule] of waiting.entries()) {
        if (n < waiting.length - 1) {
          did("confirmRule", () => confirmRule(db, actor, rule.id));
        } else {
          did("dismissRule", () => dismissRule(db, actor, rule.id, {
            conditions: JSON.parse(rule.conditions_json),
            actions: JSON.parse(rule.actions_json),
          }));
        }
      }
      void proposed;
    }

    /*
     * F4.3 · One receipt, three envelopes.
     *
     * A ₹4,000 trip to a big shop is groceries and household and a birthday
     * present, and splitting it is the feature that stops all three from being
     * filed as "Groceries". Three years of simulation had never created one —
     * `transaction_splits` came out of the whole run empty — so the arithmetic
     * that has to hold across a split envelope was tested by unit tests alone.
     */
    if (live(9) && ix % 6 === 3) {
      const parts = [
        { categoryId: cat("Groceries"), amount: -rupees(2_400) as Paise },
        { categoryId: cat("Household"), amount: -rupees(1_100) as Paise },
        { categoryId: cat("Personal"), amount: -rupees(500) as Paise },
      ].filter((p): p is { categoryId: string; amount: Paise } => Boolean(p.categoryId));
      if (parts.length > 1) {
        const total = parts.reduce((sum, p) => sum + p.amount, 0) as Paise;
        did("createTransaction", () => createTransaction(db, actor, {
          accountId: acc.savings, amount: total, date: day(month, 9),
          payeeName: "Big Basket", cleared: true, ownerMemberId: ravi.id,
          memo: "Monthly stock-up", splits: parts,
          tags: ["household"],
        }));
      }
    }

    // Once, the whole batch was a mistake and went back out again.
    if (ix === 14) {
      const batch = queryOne<{ id: string }>(
        db, `SELECT id FROM import_batches ORDER BY created_at DESC LIMIT 1`,
      );
      if (batch) did("undoBatch", () => undoBatch(db, actor, batch.id));
    }

    // ------------------------------------------------------------ transfers
    /*
     * WEBUX-5 · The joint account is where the household's bills are paid
     * from — the EMIs, the SIPs, the card bills, the utilities, the weekly
     * cash — about ₹1.1 lakh a month, against ₹12,000 of sub-let rent coming
     * in. A flat ₹30,000 from Priya was a third of that, so HDFC Savings went
     * below zero in the third month and ended the run some ₹20 lakh
     * overdrawn, while her own account piled up the salary that never moved.
     * A savings account cannot do that, and a public demo that shows it looks
     * broken rather than lived in. So she tops the joint account up at the
     * start of each month to what a month of bills needs, from what her own
     * account can spare, the way a household with one bill-paying account
     * actually runs it.
     */
    if (live(2)) {
      const monthStart = addDays(day(month, 1), -1);
      const joint = balanceOn(acc.savings, monthStart);
      const spare = balanceOn(acc.priyaSavings, day(month, 2)) - rupees(20_000);
      const topUp = Math.min(Math.max(rupees(30_000), rupees(2_00_000) - joint), spare);
      if (topUp >= rupees(1_000)) {
        did("createTransfer", () => createTransfer(db, actor, {
          fromAccountId: acc.priyaSavings, toAccountId: acc.savings,
          amount: roundedDown(topUp), date: day(month, 2), memo: "To the joint account",
        }));
      }
    }
    // Meera's pension pays her share of the bills while she lives here: it is
    // household money, and left where it landed it only piled up in SBI.
    if (!departed && live(6)) {
      did("createTransfer", () => createTransfer(db, actor, {
        fromAccountId: acc.meeraSavings, toAccountId: acc.savings,
        amount: rupees(15_000) as Paise, date: day(month, 6), memo: "Meera's share",
      }));
    }
    // The wallet is refilled to a float twice a month rather than by a fixed
    // sum once, for the same reason: a fixed ₹6,000 against about ₹8,500 of
    // cash spending a month left Cash a lakh or two below zero, which no
    // wallet can be.
    for (const d of [10, 24]) {
      if (!live(d)) continue;
      const float = rupees(12_000) - balanceOn(acc.cash, day(month, d));
      if (float >= rupees(500)) {
        did("createTransfer", () => createTransfer(db, actor, {
          fromAccountId: acc.savings, toAccountId: acc.cash,
          amount: roundedDown(float), date: day(month, d), memo: "Cash for the week",
        }));
      }
    }

    /*
     * RATES-1 · ₹5,000 a month into the PPF, before the 5th so the month's
     * interest counts it.
     */
    // From Priya's own account, where her salary leaves something over, and
    // only when it does: the joint account runs close in the early months.
    if (live(4) && balanceOn(acc.priyaSavings, day(month, 1)) >= rupees(1_50_000)) {
      did("createTransfer", () => createTransfer(db, actor, {
        fromAccountId: acc.priyaSavings, toAccountId: acc.ppf, amount: rupees(5_000) as Paise,
        date: day(month, 4), memo: "PPF deposit",
      }));
    }
    /*
     * CARDS-REG-3 · Priya starts using UPI Lite for small payments: ₹2,000 on
     * the 3rd (from the bank statement in a statement month, typed otherwise),
     * and the chai, the metro and the kirana from it through the month.
     */
    if (ix === 20) {
      acc.upiLite = did("createAccount", () => createAccount(db, actor, {
        name: "UPI Lite", kind: "budget", subtype: "wallet", openingBalance: 0 as Paise,
        openingDate: day(month, 1), holderMemberId: priya.id,
      })).id;
    }
    if (acc.upiLite) {
      const imported = ix % 3 === 2 && ix > 3;
      if (live(3) && !imported) {
        did("createTransfer", () => createTransfer(db, actor, {
          fromAccountId: acc.savings, toAccountId: acc.upiLite, amount: rupees(2_000) as Paise,
          date: day(month, 3), memo: "UPI Lite top-up",
        }));
      }
      for (const [d, payee, category, amount] of [
        [5, "Chai Point", "Eating out", 60], [9, "Namma Metro", "Cab / auto", 45],
        [13, "Third Wave Coffee", "Eating out", 180 + (ix % 3) * 20], [18, "Namma Metro", "Cab / auto", 45],
        [22, "Local kirana", "Groceries", 120 + (ix % 5) * 30], [25, "Chai Point", "Eating out", 80],
      ] as const) {
        if (!live(d) || balanceOn(acc.upiLite, day(month, 28)) < rupees(amount)) continue;
        spend(acc.upiLite, cat(category), amount, payee, day(month, d), { owner: priya.id });
      }
    }

    // --------------------------------------------------------------- cards
    /*
     * CARDS-REG-1 · ICICI moved Priya's statement from the 14th to the 20th
     * at her request (RBI lets every cardholder do it once), from month 28.
     */
    if (ix === 27) {
      did("changeBillingCycle", () => changeBillingCycle(db, actor, {
        accountId: acc.priyaCard, statementDay: 20, dueDay: 8, from: day(month, 15),
      }));
    }
    for (const card of [
      { id: acc.hdfcCard, statement: 18, due: 5 },
      ix >= 27 ? { id: acc.priyaCard, statement: 20, due: 8 } : { id: acc.priyaCard, statement: 14, due: 2 },
      { id: acc.axisCard, statement: 22, due: 10 },
    ]) {
      if (!live(card.statement)) continue;
      const owed = -(queryOne<{ total: number }>(
        db,
        `SELECT COALESCE(SUM(amount),0) AS total FROM transactions
          WHERE account_id = ? AND deleted_at IS NULL AND date <= ?`,
        card.id, day(month, card.statement),
      )?.total ?? 0);
      if (owed <= 0) continue;
      did("recordCardStatement", () => recordCardStatement(db, actor, {
        accountId: card.id, statementDate: day(month, card.statement),
        dueDate: day(addMonths(month, 1), card.due), amount: owed as Paise,
        minimumDue: Math.round(owed * 0.05) as Paise,
      }));
      // Paid in full the following month, which is what the envelope is for.
      const payOn = day(addMonths(month, 1), card.due);
      if (payOn <= today) {
        did("createTransfer", () => createTransfer(db, actor, {
          fromAccountId: acc.savings, toAccountId: card.id, amount: owed as Paise,
          date: payOn, memo: "Card payment",
        }));
      }
    }

    // --------------------------------------------------------------- loans
    /*
     * A car loan taken seventeen months before it was added here: the app
     * needs what was owed on the day it was added, counts the instalments
     * already gone, and records them from then on.
     */
    if (ix === 20 && live(3)) {
      did("createLoan", () => createLoan(db, actor, {
        lender: "HDFC Bank", nickname: "Car loan", loanType: "car",
        interestModel: "reducing", annualRatePct: 9.2,
        sanctioned: rupees(7_50_000), sanctionDate: day(addMonths(month, -17), 10),
        tenureMonths: 60, firstInstalmentDate: day(addMonths(month, -16), 5),
        currentOutstanding: rupees(5_48_200), historyFrom: day(month, 1),
        // Ravi's car, paid from his own account.
        repaymentAccountId: acc.hisOwn, holderMemberId: ravi.id,
      }));
    }
    const emiDay = 5;
    if (live(emiDay)) {
      for (const loan of listLoans(db)) {
        const p = projectLoan(db, loan.id);
        if (!p || p.outstanding <= 0 || p.emi <= 0) continue;
        if (loan.first_instalment_date && day(month, emiDay) < loan.first_instalment_date) continue;
        /*
         * A card EMI's instalment is charged to the card it was converted on
         * (§7.4), not paid from the bank: it had fallen back to the joint
         * account, which paid each instalment and the card's bill besides.
         */
        const card = loan.loan_type === "credit-card-emi"
          ? queryOne<{ account_id: string }>(
              db,
              `SELECT t.account_id FROM loans l JOIN transactions t ON t.id = l.converted_from_transaction_id WHERE l.id = ?`,
              loan.id,
            )?.account_id
          : undefined;
        did("recordInstalment", () => recordInstalment(db, actor, {
          loanId: loan.id, date: day(month, emiDay), amount: p.emi,
          fromAccountId: card ?? loan.repayment_account_id ?? acc.savings,
        }));

      }
    }
    if (ix === 6) {
      did("recordLoanStatement", () => recordLoanStatement(db, actor, {
        loanId: eduLoan.id, lenderOutstanding: rupees(9_60_000) as Paise,
        asOf: day(month, 20),
      }));
      // TAX-1 · The family lives in the house the home loan bought.
      did("setLoanPropertyUse", () => setLoanPropertyUse(db, actor, homeLoan.id, "self-occupied"));
    }
    if (ix === 18 && !ratesChanged) {
      ratesChanged = true;
      did("recordRateChange", () => recordRateChange(db, actor, {
        loanId: eduLoan.id, effectiveFrom: day(month, 1), annualRatePct: 9.75, keep: "tenure",
        note: "Repo cut",
      }));
      did("recordRateChange", () => recordRateChange(db, actor, {
        loanId: homeLoan.id, effectiveFrom: day(month, 1), annualRatePct: 9.1, keep: "emi",
        note: "Repo rise",
      }));
    }
    if (ix === 26 && !prepaid) {
      prepaid = true;
      did("recordPrepayment", () => recordPrepayment(db, actor, {
        loanId: personalLoan.id, date: day(month, 14), amount: rupees(50_000) as Paise,
        mode: "tenure", fromAccountId: acc.savings,
      }));
    }

    // A second, recent one, so a plan is always running: a phone on the Axis card.
    if (ix === MONTHS - 5 && live(16)) {
      const charge = did("createTransaction", () => createTransaction(db, actor, {
        accountId: acc.axisCard, amount: rupees(-72_000) as Paise, date: day(month, 16),
        categoryId: cat("Personal"), payeeName: "Reliance Digital", cleared: true, ownerMemberId: priya.id,
      }));
      did("convertToEmi", () => convertToEmi(db, actor, {
        transactionId: charge.id, tenureMonths: 9, annualRatePct: 15,
        processingFee: rupees(299) as Paise, feeCategoryId: cat("Household"),
        nameSuffix: "Phone",
      }));
    }
    /*
     * A loan settled early, with the lender's charge (R19.5), five months ago
     * rather than on the day the demo is made: on that day it posted ₹1.3 lakh
     * of "instalment" into this month's spending.
     */
    if (ix === MONTHS - 5 && live(14)) {
      const p = projectLoan(db, personalLoan.id);

      if (p && p.outstanding > 0) {
        // A lump sum a month's top-up was never meant to cover: the money is
        // moved over from Priya's account first, as it would be (WEBUX-5).
        const needed = p.outstanding + rupees(4_000);
        const spare = balanceOn(acc.priyaSavings, day(month, 14)) - rupees(20_000);
        const move = Math.min(needed, spare);
        if (move > 0) {
          did("createTransfer", () => createTransfer(db, actor, {
            fromAccountId: acc.priyaSavings, toAccountId: acc.savings,
            amount: move as Paise, date: day(month, 14), memo: "For the loan settlement",
          }));
        }
        did("closeLoan", () => closeLoan(db, actor, {
          loanId: personalLoan.id, date: day(month, 14), settlement: p.outstanding,
          foreclosureCharge: rupees(4_000) as Paise,
          chargeAccountId: acc.savings, chargeCategoryId: cat("Household"),
        }));
      }
    }

    // A card purchase converted to an instalment plan (§7.4).

    if (ix === 20 && !emiConverted && live(16)) {
      emiConverted = true;
      const charge = did("createTransaction", () => createTransaction(db, actor, {
        accountId: acc.hdfcCard, amount: rupees(-84_000) as Paise, date: day(month, 16),
        categoryId: cat("Personal"), payeeName: "Croma", cleared: true, ownerMemberId: ravi.id,
      }));
      did("convertToEmi", () => convertToEmi(db, actor, {
        transactionId: charge.id, tenureMonths: 12, annualRatePct: 16,
        processingFee: rupees(499) as Paise, feeCategoryId: cat("Household"),
        nameSuffix: "Croma TV",
      }));
    }

    // ------------------------------------------------------------ schedules
    // The rent and the sub-let both post themselves, which is what a schedule is.
    if (live(3)) did("markPaid", () => markPaid(db, actor, rentSchedule.id, day(month, 3)));
    if (live(20)) did("markPaid", () => markPaid(db, actor, salarySchedule.id, day(month, 20)));
    if (ix === 9) did("skipOccurrence", () => skipOccurrence(db, actor, gymSchedule.id));
    if (ix === 15) {
      did("updateSchedule", () => updateSchedule(db, actor, gymSchedule.id, { amount: -rupees(1_799) as Paise }));
    }
    if (ix === 31) did("deleteSchedule", () => deleteSchedule(db, actor, gymSchedule.id));

    // ---------------------------------------------------------- investments
    flexiNav *= 1 + (rand() - 0.42) * 0.05;
    indexNav *= 1 + (rand() - 0.44) * 0.04;
    applePrice *= 1 + (rand() - 0.45) * 0.06;
    usdInr *= 1 + (rand() - 0.5) * 0.01;
    sgdInr *= 1 + (rand() - 0.5) * 0.008;
    if (live(7)) {
      did("recordPrice", () => recordPrice(db, { instrumentId: flexi.id, price: toPrice(flexiNav), asOf: day(month, 7), source: "sim" }));
      did("recordPrice", () => recordPrice(db, { instrumentId: index.id, price: toPrice(indexNav), asOf: day(month, 7), source: "sim" }));
      did("recordPrice", () => recordPrice(db, { instrumentId: apple.id, price: toPrice(applePrice), asOf: day(month, 7), source: "sim" }));
      did("recordPrice", () => recordPrice(db, { instrumentId: infosys.id, price: toPrice(infosysOn(ix)), asOf: day(month, 7), source: "sim" }));
      did("recordPrice", () => recordPrice(db, { instrumentId: niftyBees.id, price: toPrice(niftyBeesOn(ix)), asOf: day(month, 7), source: "sim" }));
      did("recordFxRate", () => recordFxRate(db, { base: "USD", quote: "INR", rate: usdInr, asOf: day(month, 7), source: "sim" }));
      did("recordFxRate", () => recordFxRate(db, { base: "SGD", quote: "INR", rate: sgdInr, asOf: day(month, 7), source: "sim" }));
      // The dirham is pegged to the dollar, as the morning job works it out.
      did("recordFxRate", () => recordFxRate(db, { base: "AED", quote: "INR", rate: usdInr / 3.6725, asOf: day(month, 7), source: "sim" }));
      did("recordPrice", () => recordPrice(db, { instrumentId: sgb.id, price: toPrice(sgbOn(ix)), asOf: day(month, 7), source: "sim" }));
    }
    /*
     * HARVEST-1 · The rupee prices again on the last weekday before today, at
     * the same figures, so the tax-free gains card is not marked as working
     * from stale prices on the day the demo is seeded. Values do not move.
     */
    if (ix === MONTHS - 1) {
      let recent = addDays(today, -1);
      while ([0, 6].includes(new Date(`${recent}T00:00:00Z`).getUTCDay())) recent = addDays(recent, -1);
      /*
       * And early in a month too, before the 7th: seeded on the 4th the
       * newest price and rate were a month old, and the Overview marked every
       * currency stale. The exchange rates are recorded the same way.
       */
      if (recent !== day(month, 7) && recent > day(addMonths(month, -1), 7)) {
        for (const [instrumentId, px] of [
          [flexi.id, flexiNav], [index.id, indexNav], [infosys.id, infosysOn(ix)], [niftyBees.id, niftyBeesOn(ix)],
          [sgb.id, sgbOn(ix)], [apple.id, applePrice],
        ] as const) {
          did("recordPrice", () => recordPrice(db, { instrumentId, price: toPrice(px), asOf: recent, source: "sim" }));
        }
        for (const [base, rate] of [["USD", usdInr], ["SGD", sgdInr], ["AED", usdInr / 3.6725]] as const) {
          did("recordFxRate", () => recordFxRate(db, { base, quote: "INR", rate, asOf: recent, source: "sim" }));
        }
      }

    }
    // A monthly SIP into each fund.
    if (live(6)) {
      for (const [instrument, nav, amount] of [[flexi.id, flexiNav, 15_000], [index.id, indexNav, 10_000]] as const) {
        did("recordPurchase", () => recordPurchase(db, actor, {
          accountId: demat.id, instrumentId: instrument, tradeDate: day(month, 6),
          price: toPrice(nav), amount: rupees(amount) as Paise, fromAccountId: acc.savings,
          categoryId: cat("Investments") ?? null,
        }));
      }
    }
    if (ix === 4 && live(9)) {
      did("recordPurchase", () => recordPurchase(db, actor, {
        accountId: demat.id, instrumentId: apple.id, tradeDate: day(month, 9),
        price: toPrice(applePrice), units: toUnits(12), fxRate: usdInr,
      }));
    }
    /*
     * HARVEST-1 · Bought in lumps over the three years, so the tax-free gains
     * card has long-term lots to suggest from and one lot still short-term,
     * which it says turns long-term on a date and never suggests. No
     * fromAccountId, like the Apple shares: bought before the budget began.
     */
    const lumps: [number, string, number, number][] = [
      [1, infosys.id, 25, infosysOn(ix)], [12, infosys.id, 15, infosysOn(ix)],
      [2, niftyBees.id, 1_200, niftyBeesOn(ix)], [15, niftyBees.id, 300, niftyBeesOn(ix)],
      [30, niftyBees.id, 200, niftyBeesOn(ix)],
    ];
    for (const [at, instrumentId, n, px] of lumps) {
      if (ix !== at || !live(10)) continue;
      did("recordPurchase", () => recordPurchase(db, actor, {
        accountId: demat.id, instrumentId, tradeDate: day(month, 10),
        price: toPrice(px), units: toUnits(n),
      }));
    }
    /*
     * BUDGET26-1 · Sovereign Gold Bonds Ravi bought at issue, before the
     * household started here. Held to maturity they are exempt; the holding
     * page says so because it is marked as bought at issue.
     */
    if (ix === 0 && live(7)) {
      did("recordPurchase", () => recordPurchase(db, actor, {
        accountId: demat.id, instrumentId: sgb.id, tradeDate: `${addMonths(start, -26)}-10`,
        price: toPrice(4_791), units: toUnits(40),
      }));
      const holding = listHoldings(db, demat.id).find((h) => h.instrument_id === sgb.id);
      if (holding) did("setHoldingSgbOrigin", () => setHoldingSgbOrigin(db, actor, holding.id, "issue"));
    }
    // A buyback: Infosys bought back some of its shares, taxed by its date.
    if (ix === MONTHS - 4 && live(12)) {
      const holding = listHoldings(db, demat.id).find((h) => h.instrument_id === infosys.id);
      if (holding) {
        did("recordSale", () => recordSale(db, actor, {
          holdingId: holding.id, units: toUnits(8), price: toPrice(Math.round(infosysOn(ix) * 1.18)),
          date: day(month, 12), toAccountId: acc.savings, buyback: true,
        }));
      }
    }
    // FX · The dollar account's exchange-rate difference, brought in once.
    if (ix === MONTHS - 2 && acc.usd && live(27)) {
      did("revalueAccount", () => revalueAccount(db, actor, acc.usd, { date: day(month, 27) }));
    }
    if (ix === 22 && live(11)) {
      const holding = listHoldings(db, demat.id).find((h) => h.instrument_id === index.id);
      if (holding) {
        did("recordSale", () => recordSale(db, actor, {
          holdingId: holding.id, units: toUnits(20), price: toPrice(indexNav),
          date: day(month, 11), toAccountId: acc.savings,
        }));
      }
    }
    if (ix === 13 && live(17)) {
      const holding = listHoldings(db, demat.id).find((h) => h.instrument_id === apple.id);
      if (holding) {
        did("recordDividend", () => recordDividend(db, actor, {
          holdingId: holding.id, date: day(month, 17), amount: rupees(1_800) as Paise,
          toAccountId: acc.savings,
        }));
      }
    }
    if (ix === 16 && live(20)) {
      const holding = listHoldings(db, demat.id).find((h) => h.instrument_id === apple.id);
      if (holding) did("recordSplit", () => recordSplit(db, actor, { holdingId: holding.id, date: day(month, 20), ratio: 4 }));
    }
    if (ix === 27 && live(20)) {
      const holding = listHoldings(db, demat.id).find((h) => h.instrument_id === index.id);
      if (holding) did("recordMerger", () => recordMerger(db, actor, { holdingId: holding.id, date: day(month, 20), ratio: 0.9 }));
    }
    if (ix === 28 && live(23)) {
      const holding = listHoldings(db, demat.id).find((h) => h.instrument_id === flexi.id);
      if (holding) {
        did("recordReturnOfCapital", () => recordReturnOfCapital(db, actor, {
          holdingId: holding.id, date: day(month, 23), amount: rupees(2_400) as Paise,
        }));
      }
    }
    goldValue *= 1 + (rand() - 0.4) * 0.03;
    npsValue *= 1.008;
    npsAt[ix] = npsValue;
    if (live(26)) {
      did("recordValuation", () => recordValuation(db, actor, { accountId: gold.id, value: rupees(Math.round(goldValue)) as Paise, asOf: day(month, 26) }));
      did("recordValuation", () => recordValuation(db, actor, { accountId: nps.id, value: rupees(Math.round(npsValue)) as Paise, asOf: day(month, 26) }));
      // N7 · In SGD. Net worth converts it at the dated rate; it used to be
      // summed into a rupee total as though S$42,000 were ₹42,000.
      overseasValue *= 1 + (rand() - 0.45) * 0.01;
      did("recordValuation", () => recordValuation(db, actor, {
        accountId: overseas.id, value: rupees(Math.round(overseasValue * CPF_SHARE)) as Paise,
        asOf: day(month, 26),
      }));
      // The DBS account earns its interest each month, in dollars.
      const sgdHeld = balanceOn(dbsSavings, day(month, 25));
      const interest = Math.round(sgdHeld * 0.0004);
      if (interest > 0) {
        did("createTransaction", () => createTransaction(db, actor, {
          accountId: dbsSavings, amount: interest as Paise, date: day(month, 26),
          payeeName: "DBS Bank", memo: "Interest", cleared: true, ownerMemberId: priya.id,
        }));
      }
    }

    // ------------------------------------------------- a deposit that values itself
    // DEPOSITS · A one-year FD opened with its terms, the terms entered wrong
    // and taken off, then entered again. Its value is computed from then on,
    // and its maturity reaches the calendar and the overview a year later.
    if (ix === 5 && live(6)) {
      const fd = did("createAccount", () => createAccount(db, actor, {
        name: "SBI FD", kind: "tracking", subtype: "fixed-deposit", institution: "SBI",
        openingBalance: rupees(2_00_000), openingDate: day(month, 6),
      })).id;
      const terms = {
        kind: "fd", principal: rupees(2_00_000) as Paise, rateBp: 690,
        startDate: day(month, 6), maturityDate: day(addMonths(month, 12), 6),
      };
      did("setDepositTerms", () => setDepositTerms(db, actor, fd, { ...terms, rateBp: 960 }, day(month, 6)));
      did("removeDepositTerms", () => removeDepositTerms(db, actor, fd));
      did("setDepositTerms", () => setDepositTerms(db, actor, fd, terms, day(month, 6)));
    }

    // A second FD, opened seven months ago for two years, so there is always
    // one still running: valued from its terms, its maturity still ahead.
    if (ix === MONTHS - 7 && live(10)) {
      const fd = did("createAccount", () => createAccount(db, actor, {
        name: "HDFC FD", kind: "tracking", subtype: "fixed-deposit", institution: "HDFC Bank", last4: "3390",
        openingBalance: rupees(3_00_000), openingDate: day(month, 10),
      })).id;
      did("setDepositTerms", () => setDepositTerms(db, actor, fd, {
        kind: "fd", principal: rupees(3_00_000) as Paise, rateBp: 710,
        startDate: day(month, 10), maturityDate: day(addMonths(month, 24), 10),
      }, day(month, 10)));
    }

    // ------------------------------------------------------ lending in the family
    if (ix === 3 && live(12)) {
      did("recordAdvance", () => recordAdvance(db, actor, {
        loanId: cousin.id, amount: rupees(60_000) as Paise, date: day(month, 12),
        fromAccountId: acc.savings, memo: "Cousin Arun — hospital",
      }));
    }
    if (ix === 10 && live(14)) {
      did("recordRepayment", () => recordRepayment(db, actor, {
        loanId: cousin.id, amount: rupees(25_000) as Paise, date: day(month, 14),
        accountId: acc.savings,
      }));
    }
    if (ix === 17 && live(9)) {
      did("recordAdvance", () => recordAdvance(db, actor, {
        loanId: neighbour.id, amount: rupees(8_000) as Paise, date: day(month, 9),
        fromAccountId: acc.priyaSavings,
      }));
    }
    if (ix === 25) {
      did("writeOffFamilyLoan", () => writeOffFamilyLoan(db, actor, {
        loanId: neighbour.id, categoryId: gifts.id, date: day(month, 20),
      }));
    }
    if (ix === 32) {
      did("recordRepayment", () => recordRepayment(db, actor, {
        loanId: cousin.id, amount: rupees(35_000) as Paise, date: day(month, 6),
        accountId: acc.savings,
      }));
      did("closeFamilyLoan", () => closeFamilyLoan(db, actor, cousin.id));
    }
    if (ix === 33) {
      did("reopenFamilyLoan", () => reopenFamilyLoan(db, actor, cousin.id));
      did("closeFamilyLoan", () => closeFamilyLoan(db, actor, cousin.id));
    }

    // ------------------------------------------------- commitments and claims
    for (const [budgetId, envelope, amount, present] of [
      [hisBudget.id, hisEnvelope.id, 40_000, true],
      [anilBudget.id, anilEnvelope.id, 18_000, anilHere],
    ] as [string, string, number, boolean][]) {
      if (!present) continue;
      /*
       * Committed out of what they have, not out of thin air. A commitment is an
       * assignment like any other, so a month where the invoices were thin funds
       * less of it — which is the state the household screen exists to show.
       */
      const state = computeBudget(loadEngineInput(db, { through: month, budgetId })).get(month);
      const already = state?.categories.get(envelope)?.assigned ?? 0;
      const room = Math.max(0, state?.readyToAssign ?? 0);
      const wanted = Math.max(0, rupees(amount) - already);
      const give = Math.min(wanted, room);
      if (give > 0) {
        did("addAssigned", () => addAssigned(db, actor, month, envelope, give as Paise));
      }

      /*
       * And if this month's income did not cover it, it comes out of savings —
       * which is what savings are for, and what a person actually does. Without
       * this a thin month simply skipped the commitment, the shortfall carried
       * for ever, and the household page reported somebody nearly two lakh
       * behind on a ₹40,000 agreement they had kept every month they could.
       */
      const short = wanted - give;
      const savings = budgetId === hisBudget.id ? hisSavings.id : anilSavings.id;
      if (short > 0) {
        const held = state?.categories.get(savings)?.balance ?? 0;
        const take = Math.min(short, Math.max(0, held));
        if (take > 0) {
          did("moveMoney", () => moveMoney(db, actor, {
            month, fromCategoryId: savings, toCategoryId: envelope, amount: take as Paise,
          }));
        }
      }
    }
    /*
     * Anil's share, paid out of his own account against household envelopes —
     * near enough what he commits, so his standing wanders either side of even
     * rather than climbing for three years.
     */
    if (anilHere) {
      if (live(15)) {
        spend(acc.anilOwn, cat("Groceries"), tidy(between(6_000, 11_000)), pick(PAYEES.grocers),
          day(month, 15), { owner: anil.id });
      }
      if (live(9)) {
        spend(acc.anilOwn, cat("Electricity"), tidy(between(2_400, 4_200)), "BESCOM",
          day(month, 9), { owner: anil.id });
      }
      if (live(11)) {
        spend(acc.anilOwn, cat("Domestic help"), tidy(between(3_800, 5_200)), "Lakshmi",
          day(month, 11), { owner: anil.id });
      }
    }
    // And spends on his own envelope, so his budget is not only a commitment.
    if (anilHere && live(22)) {
      spend(acc.anilOwn, anilOut.id, tidy(between(900, 3_200)), pick(PAYEES.food),
        day(month, 22), { owner: anil.id });
    }
    if (live(10)) {
      spend(acc.hisOwn, hisBooks.id, tidy(between(600, 2_600)), "Blinkist", day(month, 10),
        { owner: ravi.id });
    }

    // A month they agreed to leave alone.
    if (ix === 19) {
      const state = computeBudget(loadEngineInput(db, { through: month, budgetId: hisBudget.id })).get(month);
      const balance = state?.categories.get(hisEnvelope.id)?.balance ?? 0;
      if (balance !== 0) {
        did("ensureGivenUpCategory", () => ensureGivenUpCategory(db, actor, balance < 0 ? hisBudget.id : household));
        did("callItEven", () => callItEven(db, actor, {
          envelopeId: hisEnvelope.id, amount: Math.abs(balance) as Paise, month,
          note: "Left it there",
        }));
      }
    }

    // ------------------------------------------------------------- departure
    if (ix === DEPARTURE_AT) {
      // Never the member the demo signs in as (SIGNED_IN_AS).
      assertNotSignedIn(["anil", "meera"]);
      /*
       * Two members leave in the same month, settled two different ways,
       * because `15` §6A offers both and they are different arithmetic: one
       * envelope is released back to its own budget, the other becomes money
       * the household owes and therefore a family loan.
       */
      const anilStanding = describeDeparture(db, anil.id);
      did("settleDeparture", () => settleDeparture(db, actor, anil.id,
        anilStanding.options.includes("family-loan") ? "family-loan" : "release", month));
      did("removeMember", () => removeMember(db, actor, anil.id));
      note(month, `Anil left (${anilStanding.standing})`);

      did("settleDeparture", () => settleDeparture(db, actor, meera.id, "release", month));
      did("removeMember", () => removeMember(db, actor, meera.id));
      note(month, "Meera left (released)");
    }

    // --------------------------------------------------------------- return
    if (ix === RETURN_AT) {
      did("inviteMember", () => inviteMember(db, actor, { email: "anil@example.com", name: "Anil" }));
      note(month, "Anil came back");
    }

    // ----------------------------------------------------- the odds and ends
    if (ix === 5) {
      const t = did("createTransaction", () => createTransaction(db, actor, {
        accountId: acc.savings, amount: rupees(-2_400) as Paise, date: day(month, 8),
        categoryId: cat("Household"), payeeName: "Urban Company", cleared: true,
        ownerMemberId: priya.id,
      }));
      did("updateTransaction", () => updateTransaction(db, actor, t.id, { memo: "Deep clean" }));
      did("setTags", () => setTags(db, t.id, ["reimbursable", "work"]));
      did("addAttachment", () => addAttachment(db, actor, {
        // A receipt has to be an image or a PDF, so this is the smallest real PNG.
        transactionId: t.id, filename: "receipt.png", mime: "image/png",
        bytes: ONE_PIXEL_PNG,
      }));
    }
    if (ix === 7) {
      const doomedTxn = did("createTransaction", () => createTransaction(db, actor, {
        accountId: acc.cash, amount: rupees(-350) as Paise, date: day(month, 11),
        categoryId: cat("Eating out"), payeeName: "Mistake", cleared: false,
      }));
      did("deleteTransaction", () => deleteTransaction(db, actor, doomedTxn.id));
      did("restoreTransaction", () => restoreTransaction(db, actor, doomedTxn.id));
      did("deleteTransaction", () => deleteTransaction(db, actor, doomedTxn.id));
    }
    if (ix === 8) {
      const a = did("resolvePayee", () => resolvePayee(db, actor, "Big Bazaar"));
      const b = did("resolvePayee", () => resolvePayee(db, actor, "BigBazaar"));
      did("mergePayees", () => mergePayees(db, actor, b.id, a.id));

      /*
       * The household decides "Eating out" and "Restaurants" were always the
       * same envelope. Both have been assigned to and spent from by now, which
       * is the case that matters: the merge has to add the two assignments
       * rather than keep one, and the identity assertion that runs after every
       * simulated month is what proves it did.
       */
      const duplicate = did("createCategory", () => createCategory(db, actor, {
        groupId: queryOne<{ group_id: string }>(
          db, `SELECT group_id FROM categories WHERE id = ?`, cat("Eating out"),
        )!.group_id,
        name: "Restaurants",
      }));
      did("setAssigned", () => setAssigned(db, actor, month, duplicate.id, rupees(800) as Paise));
      did("createTransaction", () => createTransaction(db, actor, {
        accountId: acc.cash, amount: rupees(-300) as Paise, date: day(month, 14),
        categoryId: duplicate.id, payeeName: "Paragon",
      }));
      did("mergeCategories", () => mergeCategories(db, actor, duplicate.id, cat("Eating out")));
    }
    if (ix === 12 && !reconciled) {
      reconciled = true;
      const balance = queryOne<{ total: number }>(
        db,
        `SELECT COALESCE(SUM(amount),0) AS total FROM transactions
          WHERE account_id = ? AND deleted_at IS NULL AND date <= ? AND cleared = 1`,
        acc.cash, day(month, 25),
      )?.total ?? 0;
      const opening = queryOne<{ opening_balance: number }>(
        db, `SELECT opening_balance FROM accounts WHERE id = ?`, acc.cash,
      )?.opening_balance ?? 0;
      did("reconcile", () => reconcile(db, actor, {
        accountId: acc.cash, bankBalance: (balance + opening) as Paise,
        asOf: day(month, 25),
      }));
    }
    if (ix === 14) {
      did("updateAccount", () => updateAccount(db, actor, acc.current, { nickname: "Business current" }));
    }
    if (ix === 21) {
      // An account with money in it does not close (net worth would lose it),
      // so the lifecycle is exercised on one at nil: Meera's old wallet.
      const wallet = did("createAccount", () => createAccount(db, actor, {
        name: "Old wallet", kind: "budget", subtype: "cash",
        openingBalance: 0 as Paise, openingDate: day(month, 1), holderMemberId: meera.id,
      })).id;
      did("closeAccount", () => closeAccount(db, actor, wallet));
      did("reopenAccount", () => reopenAccount(db, actor, wallet));
      did("closeAccount", () => closeAccount(db, actor, wallet));
    }
    if (ix === 24) {
      did("closeCard", () => closeCard(db, actor, acc.addOn));
    }
    if (ix === 30) {
      did("clearTarget", () => clearTarget(db, actor, gifts.id));
      did("setTarget", () => setTarget(db, actor, gifts.id, {
        type: "by-date", amount: rupees(24_000) as Paise, targetDate: `${months[35]!}-01`,
      }));
      did("moveCategoryToGroup", () => moveCategoryToGroup(db, actor, gifts.id, extras.id));
    }
    if (ix === 34) {
      const state = computeBudget(loadEngineInput(db, { through: month })).get(month);
      const balance = (state?.categories.get(doomed.id)?.balance ?? 0) as Paise;
      did("deleteCategory", () => deleteCategory(db, actor, doomed.id, {
        remapTo: gifts.id, currentBalance: balance,
      }));
    }
    if (ix === 35) {
      // The goal reached, and the envelope spent down.
      did("completeGoal", () => completeGoal(db, actor, tripGoal.id, "spend"));
    }

    /*
     * The cards again, now the month's spending on them is written: the pass
     * above runs before it, so it only ever saw last month's, and the demo
     * opened with every card "Not funded" the day before its bill was due.
     */
    for (const c of [cardCat, axisCat, priyaCardCat]) {
      if (!c) continue;
      const state = computeBudget(loadEngineInput(db, { through: month, budgetId: household })).get(month);
      const short = -(state?.categories.get(c.id)?.balance ?? 0);
      // What the card owes, counting the balance it was opened with.
      const owing = -(queryOne<{ total: number }>(
        db,
        `SELECT COALESCE((SELECT opening_balance FROM accounts a WHERE a.id = c.payment_account_id), 0)
              + COALESCE((SELECT SUM(amount) FROM transactions t
                   WHERE t.account_id = c.payment_account_id AND t.deleted_at IS NULL AND t.date <= ?), 0) AS total
           FROM categories c WHERE c.id = ?`,
        day(month, 28), c.id,
      )?.total ?? 0);
      const held = state?.categories.get(c.id)?.balance ?? 0;
      const want = Math.max(short, owing - held);
      if (want > 0) fund(c.id, want / 100);
    }

    /*
     * The goals get what is left, which is the honest order: a savings goal is

     * funded out of what the month did not need, not ahead of the rent.
     */
    for (const goal of [tripGoal, emergencyGoal]) {
      const envelope = queryOne<{ category_id: string }>(
        db, `SELECT category_id FROM goal_categories WHERE goal_id = ? LIMIT 1`, goal.id,
      )?.category_id;
      /*
       * Never the last rupee. A household that assigns every paisa the day the
       * salary lands has nothing to fund the first fortnight of the next month
       * with, and every envelope reads "not funded" until payday — which is how
       * the demo came to show four loans unfunded while every instalment had
       * been paid on time. A float is what a buffer actually is.
       */
      const spare = available() - FLOAT;
      if (envelope && spare > 0) fund(envelope, Math.min(rupees(between(2_000, 5_000)), spare) / 100);
    }
    // Ravi's own goal is funded out of his own budget, not the household's.
    {
      const envelope = queryOne<{ category_id: string }>(
        db, `SELECT category_id FROM goal_categories WHERE goal_id = ? LIMIT 1`, laptopGoal.id,
      )?.category_id;
      const his = computeBudget(
        loadEngineInput(db, { through: month, budgetId: hisBudget.id }),
      ).get(month);
      const room = his?.readyToAssign ?? 0;
      if (envelope && room > 0) {
        did("addAssigned", () => addAssigned(
          db, actor, month, envelope, Math.min(rupees(between(2_000, 6_000)), room) as Paise,
        ));
      }
    }

    /*
     * Whatever a personal budget has left at the end of the month goes to its
     * own savings envelope. Zero-based means the month is not finished until
     * Ready to Assign is nothing.
     */
    for (const [budgetId, envelope, present] of [
      [hisBudget.id, hisSavings.id, true],
      [anilBudget.id, anilSavings.id, anilHere],
    ] as [string, string, boolean][]) {
      if (!present) continue;
      const state = computeBudget(loadEngineInput(db, { through: month, budgetId })).get(month);
      const room = state?.readyToAssign ?? 0;
      if (room > 0) {
        did("addAssigned", () => addAssigned(db, actor, month, envelope, room as Paise));
      } else if (room < 0) {
        /*
         * And the other direction, which is the half that matters. A month where
         * the invoices were thin leaves Ready to Assign below zero, and a sweep
         * that only ever adds cannot put that right — it just leaves the budget
         * screen saying "you have assigned more than you have" for ever. Taking
         * it back out of the savings envelope is what a person does, and what
         * the app's own move-money is for.
         */
        const held = state?.categories.get(envelope)?.balance ?? 0;
        const claw = Math.min(-room, Math.max(0, held));
        if (claw > 0) {
          did("addAssigned", () => addAssigned(db, actor, month, envelope, -claw as Paise));
        }
      }
    }

    // ---------------------------------------------------------- month close
    if (!isCurrent) {
      for (const budget of listBudgets(db)) {
        did("closeMonth", () => closeMonth(db, actor, month, null, budget.id));
      }
      if (ix === 2) {
        did("reopenMonth", () => reopenMonth(db, actor, month, household));
        did("closeMonth", () => closeMonth(db, actor, month, "Reopened and closed again", household));
      }
    }
    if (ix % 6 === 5) {
      // Never after the day the demo is made: seeded on 04-12, the 28th is still to come.
      const on = day(month, 28) > today ? today : day(month, 28);
      did("snapshotNetWorth", () => snapshotNetWorth(db, actor, on));
    }

    monthsBuilt.push(month);
    opts.afterMonth?.(month, ix);
  });

  /*
   * The registrar's consolidated statement, once.
   *
   * `07` R24: a CAS is how an Indian household's fund history actually arrives —
   * every scheme, every purchase, from the registrar rather than typed. The
   * planner matches by ISIN, skips what is already recorded, and reports what it
   * would add before anything is written.
   */
  {
    const casMonth = months[Math.min(31, MONTHS - 2)]!;
    const plan = did("planCasImport", () => planCasImport(db, {
      period: { from: `${months[28]!}-01`, to: `${casMonth}-28` },
      unparsed: [],
      schemes: [{
        amc: "PPFAS Mutual Fund", folio: "9911223/44",
        name: "Parag Parikh Flexi Cap Fund - Direct Plan - Growth",
        isin: "INF879O01019", registrar: "CAMS",
        closingUnits: null, closingValue: null, closingNav: null,
        rows: [
          {
            date: `${casMonth}-06`, kind: "purchase", description: "Systematic Investment",
            amount: rupees(5_000) as Paise, units: 62_000, nav: toPrice(80.6),
            raw: "SIP 5,000.00 62.000 80.60",
          },
        ],
      }],
      /*
       * CAS-NPS · Ravi's NPS, by PRAN, in both tiers: it links to the NPS
       * balance typed in by hand (named so), and FIRE counts Tier II now and
       * only Tier I's lump-sum share at sixty. Units and NAVs are invented.
       */
      nps: [casNps(npsAt[Math.min(31, MONTHS - 2)] ?? npsValue, `${casMonth}-28`)],
      /*
       * CAS-DEP · Bank deposits, as the CAS is to carry them: the HDFC FD is
       * already here (same bank, same last four) and is not added twice; the
       * Kotak RD is not, and is added.
       */
      deposits: [
        {
          bank: "HDFC Bank", type: "fd", last4: "3390", balance: rupees(3_08_400) as Paise,
          principal: rupees(3_00_000) as Paise, rateBp: 710, maturity: null, asOn: `${casMonth}-28`,
        },
        {
          bank: "Kotak Mahindra Bank", type: "rd", last4: "8812", balance: rupees(51_480) as Paise,
          principal: null, rateBp: 650, maturity: `${addMonths(casMonth, 14)}-10`, asOn: `${casMonth}-28`,
        },
      ],
    }, demat.id));
    if (plan.schemes.length > 0 || (plan.nps?.length ?? 0) > 0) {
      did("applyCasPlan", () => applyCasPlan(db, actor, plan, plan.schemes.length > 0 ? [0] : [], {
        nps: (plan.nps ?? []).map((_, i) => i),
        deposits: (plan.deposits ?? []).map((_, i) => i),
      }));
    }
    // CAS-DEP · The RD the statement brought in, given its terms so it values itself.
    const rd = queryOne<{ id: string }>(
      db, `SELECT id FROM accounts WHERE subtype = 'recurring-deposit' AND last4 = '8812'`,
    );
    if (rd) {
      did("setDepositTerms", () => setDepositTerms(db, actor, rd.id, {
        kind: "rd", instalment: rupees(5_000) as Paise, rateBp: 650,
        startDate: `${addMonths(casMonth, -10)}-10`, maturityDate: `${addMonths(casMonth, 14)}-10`,
      }, `${casMonth}-28`));
    }
  }

  /*
   * IMP-31 · A SafeGold statement, once: a ₹1,000 purchase of digital gold,
   * GST included, into the household's gold account.
   */
  {
    const goldMonth = months[Math.min(31, MONTHS - 2)]!;
    const plan = did("planSafeGoldImport", () => planSafeGoldImport(db, [{
      period: { from: `${goldMonth}-01`, to: `${goldMonth}-28` },
      openingUnits: null, closingUnits: null, unparsed: [],
      rows: [{
        date: `${goldMonth}-10`, time: "10:15", kind: "buy", description: "Gold Purchased",
        units: 80_000, price: 12_136_000, amount: rupees(1_000) as Paise, gst: 2_913 as Paise,
        raw: "Gold Purchased 0.0800 g",
      }],
    }]));
    if (plan.totals.newEntries > 0) did("applySafeGoldPlan", () => applySafeGoldPlan(db, actor, plan));
  }

  /*
   * The statement identity, which is what a bank's PDF password is built from
   * (`04` §3.5). Invented, like everything else in this file: no real PAN, date
   * of birth or number appears anywhere in this repository.
   */
  did("setIdentity", () => setIdentity(db, actor, {
    // DDMMYYYY, which is what a bank asks for and what the password is built from.
    name: "Ravi Menon", pan: "ABCDE1234F", dob: "01011990", mobile: "9000000000",
  }));
  /*
   * TAX-AIS · Ravi's Annual Information Statement for the year so far, as the
   * reader would have taken it from the PDF: TDS on his salary, interest the
   * bank reported, a dividend, a deposit opened (a kind the estimate does not
   * use), and the advance-tax challans below counted as a part not read.
   * Imported while his PAN is saved, so the ownership check runs as it would
   * for him. Every name and figure is invented; the demo itself refuses an
   * upload, since its visitors share one household.
   */
  {
    const fy = fiscalYearOf(today);
    let knownYear = true;
    try { assertKnownYear(fy); } catch { knownYear = false; }
    if (knownYear) {
      const statement = demoAis(fy, today, "ABCDE1234F");
      const check = did("checkAis", () => checkAis(db, ravi.id, fy, statement));
      did("replaceAis", () => replaceAis(db, ravi.id, fy, statement, check));
    }
  }
  did("clearIdentity", () => clearIdentity(db, actor));

  /*
   * What the app learned from three years of filing.
   *
   * `04` §6: rules are proposed from what the household actually did, never
   * invented. By month thirty-six the same payees have been filed the same way
   * often enough for the proposals to mean something — which is the only state
   * this code is ever really in, and the one no fixture had it in.
   */
  did("setLearningEnabled", () => setLearningEnabled(db, actor, true));
  const proposals = did("proposeCategoryRules", () => proposeCategoryRules(db, actor));
  did("proposePayeeRule", () => proposePayeeRule(db, actor, {
    rawNarration: "UPI/DMART/4471920/GROCERY", cleanName: "DMart",
  }));
  if (proposals.length > 0) {
    // One is taken and applied backwards; one is told to stop asking.
    const rule = queryOne<{
      id: string; name: string; stage: string; conditions_json: string; actions_json: string;
    }>(db, `SELECT * FROM rules WHERE proposed = 1 ORDER BY created_at LIMIT 1`);
    if (rule) {
      const shaped = {
        id: rule.id, name: rule.name, stage: rule.stage as RuleStage,
        match: "all" as const,
        conditions: JSON.parse(rule.conditions_json),
        actions: JSON.parse(rule.actions_json),
        enabled: true, timesApplied: 0,
      };
      did("previewRetroactive", () => previewRetroactive(db, shaped, actor.memberId));
      did("applyRetroactive", () => applyRetroactive(db, actor, shaped));
    }
    did("suppress", () => suppress(db, "rule", proposals.at(-1)!.name, ravi.id));
  }
  did("deleteProfile", () => {
    const profile = queryOne<{ id: string }>(db, `SELECT id FROM import_profiles LIMIT 1`);
    if (profile) deleteProfile(db, actor, profile.id);
  });


  did("deleteGroup", () => {
    const empty = createGroup(db, actor, "Nothing in here");
    deleteGroup(db, actor, empty.id);
  });
  /*
   * Exercising deleteAttachment used to take the only receipt in the
   * household with it, so the demo — and every screenshot taken from it —
   * ended with the feature invisible. Delete one that exists to be deleted,
   * and leave the deep-clean receipt where a reader will find it.
   */
  did("deleteAttachment", () => {
    const doomed = addAttachment(db, actor, {
      transactionId: queryAll<{ id: string }>(
        db, `SELECT id FROM transactions WHERE deleted_at IS NULL ORDER BY date DESC LIMIT 1`,
      )[0]!.id,
      filename: "wrong-photo.png", mime: "image/png", bytes: ONE_PIXEL_PNG,
    });
    deleteAttachment(db, actor, doomed.id);
  });
  did("prepareClaim", () => prepareClaim(db, actor, acc.anilOwn, anilBudget.id, household));

  // TAX-2 · Ravi's declaration for this year, with TDS from his Form 16 and the
  // advance-tax challans paid so far. Neither posts anything to the ledger.
  // A year whose slabs the app does not know yet is left alone.
  const fy = fiscalYearOf(today);
  let knownYear = true;
  try { assertKnownYear(fy); } catch { knownYear = false; }
  if (knownYear) {
    did("saveDeclaration", () => saveDeclaration(db, ravi.id, fy, {
      gross: rupees(21_00_000) as Paise, s80c: rupees(1_50_000) as Paise,
      s80d: rupees(26_500) as Paise, s80dSenior: false,
      s80dParents: 0 as Paise, s80dParentsSenior: false,
      s80dCheckup: 0 as Paise, s80dParentsCheckup: 0 as Paise,
      other: 0 as Paise, s24bOverride: null, tds: rupees(1_60_000) as Paise,
      // The rent he pays in Bengaluru, which takes the 50% share from TY 2026-27.
      hra: { received: rupees(3_60_000) as Paise, rentPaid: rupees(4_08_000) as Paise, basic: rupees(8_40_000) as Paise, metro: fy >= 2026 },
      // His employer's NPS contribution, 80CCD(2).
      s80ccd2: rupees(84_000) as Paise, s80ccd2Government: false,
    }));

    const challans: [IsoDate, number][] = [
      [`${fy}-06-14`, 8_500], [`${fy}-09-13`, 16_500],
      [`${fy}-12-13`, 16_500], [`${fy + 1}-03-13`, 13_500],
    ];
    for (const [date, amount] of challans) {
      if (date > today) break;
      did("addTaxPayment", () => addTaxPayment(db, ravi.id, {
        fy, kind: "advance", date, amount: rupees(amount) as Paise, note: "Challan 280",
      }));
    }
  }

  // The full three years only: every date below leans on the departure and the return.
  if (MONTHS > RETURN_AT + 1) {
    // ================================================== the household's papers and side ledgers
    /*
     * PR #44's features, seeded once the three years are written, so the demo
     * opens with something on each of their screens. None of them draws from
     * `rand()`: every figure follows a fixed path, so the household above comes
     * out exactly as it always did. All names, numbers and IDs are invented.
     */
    const recentWeekday = (): IsoDate => {
      let d = today;
      while ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay())) d = addDays(d, -1);
      return d;
    };
    const notAfterToday = (d: IsoDate): IsoDate => (d > today ? today : d);

    // ---------------------------------------------- FAMILY-1/2 · the handbook
    /*
     * Priya's brother Arjun is who the family would ring first, so he is in the
     * household view only: he can read the handbook and every shared figure,
     * and change nothing.
     */
    did("inviteMember", () => inviteMember(db, actor, {
      email: "arjun@example.com", name: "Arjun", role: "viewer",
    }));
    did("setHandbookDetails", () => setHandbookDetails(db, actor, "account", acc.priyaSavings, {
      nominee: "Ravi", papersKept: "Cheque book in the study drawer", contact: "Kotak branch, Indiranagar · 080 0000 1111",
    }));
    did("setHandbookDetails", () => setHandbookDetails(db, actor, "account", acc.ppf, {
      nominee: "Priya and Anu, half each", papersKept: "PPF passbook with the property papers",
      contact: "SBI branch, Koramangala",
    }));
    did("setHandbookDetails", () => setHandbookDetails(db, actor, "account", acc.epf, {
      nominee: "Ravi", papersKept: "UAN card in the blue file", contact: "Nirvana Labs HR, payroll desk",
    }));
    did("setHandbookDetails", () => setHandbookDetails(db, actor, "insurance-policy", familyHealth.id, {
      nominee: "Priya", papersKept: "Health cards in the wallet; policy PDF in the family email",
      contact: "Star Health claims desk · 1800 000 0000",
    }));
    did("setHandbookDetails", () => setHandbookDetails(db, actor, "insurance-policy", ravisTerm.id, {
      nominee: "Priya", contact: "HDFC Life agent, Mr. Joseph · 98000 00000",
    }));
    {
      const flexiHolding = queryOne<{ id: string }>(
        db, `SELECT id FROM holdings WHERE account_id = ? AND instrument_id = ?`, demat.id, flexi.id,
      );
      if (flexiHolding) {
        did("setHandbookDetails", () => setHandbookDetails(db, actor, "holding", flexiHolding.id, {
          nominee: "Priya", papersKept: "CAS statements in the family email",
        }));
      }
    }
    did("setHandbookNote", () => setHandbookNote(db, actor, priya.id,
      "The locker key is with Arjun. The will is with the advocate, Ms. Rao."));

    // -------------------------------------------- RSU-1 · Priya's employer shares
    /*
     * Nirvana Labs is the Indian arm of a company listed in the United States,
     * and grants its staff restricted units of the parent: one grant two years
     * ago, a year's cliff, then quarterly. Each vest sells some units to cover
     * the tax, at the rate the employer converted at; the parent pays a small
     * dividend, with American tax withheld.
     */
    {
      const broker = did("createAssetAccount", () => createAssetAccount(db, actor, {
        name: "Employer share plan (Nirvana Labs Inc)", subtype: "investment", holderMemberId: priya.id,
      }));
      const nvlb = did("findOrCreateInstrument", () => findOrCreateInstrument(db, actor, {
        name: "Nirvana Labs Inc", kind: "equity", symbol: "NVLB", currency: "USD", provider: "manual",
      }));
      did("classifyInstrument", () =>
        classifyInstrument(db, actor, nvlb.id, { assetClass: "equity", region: "international" }));
      const grantDate = `${addMonths(thisMonth, -26)}-15` as IsoDate;
      const grant = did("createGrant", () => createGrant(db, actor, {
        accountId: broker.id, instrumentId: nvlb.id, kind: "rsu", employer: "Nirvana Labs Inc",
        grantDate, units: toUnits(120), cliffMonths: 12, everyMonths: 3, totalMonths: 48,
        note: "Joining grant",
      }));
      const tranches = vestSchedule({
        units: grant.units, vest_start: grant.vest_start, cliff_months: 12, every_months: 3, total_months: 48,
      }).filter((t) => t.date <= today);
      tranches.forEach((t, k) => {
        const fmv = 42 + 2.5 * k;
        const shares = t.units / 1000;
        const cover = Math.round(shares * 0.32);
        did("recordVest", () => recordVest(db, actor, {
          grantId: grant.id, date: t.date, units: t.units, fmv: toPrice(fmv), rate: 83.4 + 0.35 * k,
          coverUnits: toUnits(cover), coverPrice: toPrice(fmv - 0.4),
        }));
      });
      const holding = queryOne<{ id: string }>(
        db, `SELECT id FROM holdings WHERE account_id = ? AND instrument_id = ?`, broker.id, nvlb.id,
      );
      if (holding && tranches.length > 0) {
        const after = tranches[0]!.date;
        const paid = notAfterToday(day(addMonths(monthOf(after), 2), 20));
        did("recordForeignDividend", () => recordForeignDividend(db, actor, {
          holdingId: holding.id, date: paid, grossMinor: 1_224, withheldMinor: 306, rate: 84.1,
        }));
      }
      did("recordPrice", () => recordPrice(db, {
        instrumentId: nvlb.id, price: toPrice(42 + 2.5 * tranches.length), asOf: recentWeekday(), source: "sim",
      }));
    }

    // ----------------------------------------- EPF-2 · Priya's member IDs
    {
      const uan = "100987654321";
      const before = did("addEpfMemberId", () => addEpfMemberId(db, actor, acc.epf, {
        uan, memberId: "KABLR00456780000011111", employer: "Orbit Softworks",
        joinedOn: `${addMonths(start, -40)}-01`, leftOn: `${addMonths(start, -2)}-28`,
      }));
      did("setEpfMemberIdTransferred", () => setEpfMemberIdTransferred(db, actor, before.id, true));
      did("addEpfMemberId", () => addEpfMemberId(db, actor, acc.epf, {
        uan, memberId: "KABLR00987650000022222", employer: "Nirvana Labs",
        joinedOn: `${addMonths(start, -1)}-01`,
      }));
      // The register holds both shares, as the monthly entry says.
      did("setEpfSettings", () => setEpfSettings(db, actor, acc.epf, {
        registerOwnShare: false, noEmployerContribution: false,
      }));
    }

    // --------------------------- NRI-1 · Anil's two years in Dubai, and since
    {
      did("saveResidencyProfile", () => saveResidencyProfile(db, anil.id, {
        citizenOrPio: true, citizen: true, employmentAbroad: true, visiting: false,
        leftForJobFy: fiscalYearOf(day(months[DEPARTURE_AT]!, 8)),
        incomeOver15l: false, taxedElsewhere: false, femaOutsideIndia: false, beforeLog: "india",
      }));
      did("addStay", () => addStay(db, anil.id, opened, day(months[DEPARTURE_AT]!, 8), today));
      did("addStay", () => addStay(db, anil.id, day(months[DEPARTURE_AT + 3]!, 18), day(months[DEPARTURE_AT + 3]!, 30), today));
      did("addStay", () => addStay(db, anil.id, day(months[RETURN_AT]!, 2), null, today));
      /*
       * An NRE deposit opened from Dubai with his savings, left to run to
       * maturity now he is back. Resident again, its interest is taxable and
       * crosses the line at which SBI deducts tax, while his salary alone
       * leaves him no tax to pay: his tax page suggests Form 121 (FORM121-1).
       */
      const nreOpened = day(months[DEPARTURE_AT + 2]!, 10);
      const nreFd = did("createAccount", () => createAccount(db, actor, {
        name: "SBI NRE FD", kind: "tracking", subtype: "fixed-deposit", institution: "SBI",
        last4: "4471", openingBalance: rupees(12_00_000), openingDate: nreOpened, holderMemberId: anil.id,
      })).id;
      did("setDepositTerms", () => setDepositTerms(db, actor, nreFd, {
        kind: "fd", principal: rupees(12_00_000) as Paise, rateBp: 730,
        startDate: nreOpened, maturityDate: day(addMonths(monthOf(nreOpened), 24), 10),
      }, nreOpened));
      did("setResidenceTag", () => setResidenceTag(db, actor, nreFd, "nre"));
      if (knownYear) {
        did("saveDeclaration", () => saveDeclaration(db, anil.id, fy, {
          gross: rupees(6_72_000) as Paise, s80c: rupees(45_000) as Paise,
          s80d: 0 as Paise, s80dSenior: false, s80dParents: 0 as Paise, s80dParentsSenior: false,
          s80dCheckup: 0 as Paise, s80dParentsCheckup: 0 as Paise, other: 0 as Paise,
          s24bOverride: null, tds: 0 as Paise, hra: null, s80ccd2: 0 as Paise, s80ccd2Government: false,
        }));
      }
    }

    // ---------------- LOSSES-1 / TAX-5 · last year's return, and what it carried
    {
      let lastKnown = true;
      try { assertKnownYear(fy - 1); } catch { lastKnown = false; }
      if (lastKnown && knownYear) {
        did("saveDeclaration", () => saveDeclaration(db, ravi.id, fy - 1, {
          gross: rupees(19_40_000) as Paise, s80c: rupees(1_50_000) as Paise,
          s80d: rupees(24_000) as Paise, s80dSenior: false, s80dParents: 0 as Paise, s80dParentsSenior: false,
          s80dCheckup: 0 as Paise, s80dParentsCheckup: 0 as Paise, other: 0 as Paise,
          s24bOverride: null, tds: rupees(1_48_000) as Paise,
          hra: { received: rupees(3_36_000) as Paise, rentPaid: rupees(3_96_000) as Paise, basic: rupees(7_80_000) as Paise, metro: false },
          s80ccd2: rupees(78_000) as Paise, s80ccd2Government: false,
        }));
        // Filed in July, before the due date, so the losses on it carry.
        did("setFilingDate", () => setFilingDate(db, ravi.id, fy - 1, `${fy}-07-24`));
        // Schedule CFL on that return: a short-term loss from two years back.
        did("saveLossEntry", () => saveLossEntry(
          db, ravi.id, fy, fy - 2, rupees(38_400) as Paise, rupees(12_600) as Paise,
        ));
      }
    }

    // ------------------------------------------ FORECAST-2 · a saved what-if
    {
      const whatIf = did("createScenario", () => createScenario(db, actor, {
        name: "New car next year", visibility: "household",
      }));
      const carMonth = addMonths(thisMonth, 5);
      did("addScenarioChange", () => addScenarioChange(db, actor, whatIf.id, {
        kind: "one-off", label: "Car down payment", date: `${carMonth}-10`, amount: rupees(2_50_000),
        direction: "out", accountId: acc.savings,
      }));
      did("addScenarioChange", () => addScenarioChange(db, actor, whatIf.id, {
        kind: "new-loan", label: "Car loan", amount: rupees(6_00_000), ratePct: 9.2, months: 60,
        firstInstalment: `${addMonths(carMonth, 1)}-05`, disbursedOn: `${carMonth}-10`, accountId: acc.savings,
      }));
      did("addScenarioChange", () => addScenarioChange(db, actor, whatIf.id, {
        kind: "change-amount", scheduleId: salarySchedule.id, date: `${addMonths(thisMonth, 4)}-20`,
        amount: rupees(13_000), direction: "in", label: "Kochi rent goes up",
      }));
      const slip = did("addScenarioChange", () => addScenarioChange(db, actor, whatIf.id, {
        kind: "one-off", label: "Typed twice", date: `${carMonth}-10`, amount: rupees(2_50_000),
        direction: "out", accountId: acc.savings,
      }));
      did("removeScenarioChange", () => removeScenarioChange(db, actor, whatIf.id, slip.changes.at(-1)!.id));
      did("updateScenario", () => updateScenario(db, actor, whatIf.id, { name: "New car in the spring" }));
    }

    // ---------------------------- LEDGERS-1 · jewellery, a chit, help, gifts
    did("setGoldRate", () => setGoldRate(db, actor, { rate: rupees(12_950) as Paise, asOf: recentWeekday() }));
    /*
     * Each keeps their own: Priya's bangles are hers alone, and Ravi's chain
     * and kada his, so the signed-in member opens the register on two pieces
     * valued at the day's rate, and nobody else's appear in his totals.
     */
    did("addJewellery", () => addJewellery(db, actor, {
      name: "Wedding bangles (pair)", karat: 22, grossMg: 32_400, netMg: 31_800, kept: "locker",
      ownerMemberId: priya.id, visibility: "private", purchaseDate: `${addMonths(start, -60)}-14`,
      cost: rupees(98_000) as Paise, makingCharges: rupees(9_500) as Paise, note: "Locker 214",
    }));
    did("addJewellery", () => addJewellery(db, actor, {
      name: "Gold chain", karat: 18, grossMg: 12_000, netMg: 12_000, kept: "home",
      ownerMemberId: ravi.id, visibility: "private", purchaseDate: `${addMonths(start, -30)}-03`,
      cost: rupees(41_000) as Paise,
    }));
    const kada = did("addJewellery", () => addJewellery(db, actor, {
      name: "Kada", karat: 22, grossMg: 26_500, netMg: 25_900, kept: "home",
      ownerMemberId: ravi.id, visibility: "private", purchaseDate: `${months[18]!}-21`,
      cost: rupees(1_71_000) as Paise, makingCharges: rupees(14_000) as Paise,
    }));
    // Moved to the locker after the festival.
    did("updateJewellery", () => updateJewellery(db, actor, kada.id, {
      name: "Kada", karat: 22, grossMg: 26_500, netMg: 25_900, kept: "locker",
    }));

    {
      const chitStart = addMonths(thisMonth, -13);
      const chit = did("createChit", () => createChit(db, actor, {
        name: "Sree Valli Chits, group 14", foreman: "Sree Valli Chit Funds", chitValue: rupees(5_00_000) as Paise,
        membersCount: 25, startMonth: chitStart, commissionBp: 500, holderMemberId: ravi.id,
        note: "Monthly auction on the 5th",
      }));
      const won = 9;
      for (let n = 1; n <= 14; n++) {
        const month = addMonths(chitStart, n - 1);
        const paidOn = day(month, 5);
        // The auction discount falls as the chit runs on; the dividend is everyone's share of it.
        const discount = rupees(Math.max(30_000, 1_10_000 - 6_000 * n)) as Paise;
        const dividend = dividendFromDiscount(chit, discount);
        did("recordChitMonth", () => recordChitMonth(db, actor, chit.id, {
          monthNo: n, dividend,
          paid: paidOn <= today ? (chit.instalment - dividend) as Paise : null,
          paidOn: paidOn <= today ? paidOn : null,
        }));
        if (n === won) {
          did("recordChitWin", () => recordChitWin(db, actor, chit.id, {
            monthNo: won, bidDiscount: discount, prizeDate: day(month, 7),
          }));
        }
      }
    }

    {
      const payee = queryOne<{ id: string }>(db, `SELECT id FROM payees WHERE name = 'Lakshmi' LIMIT 1`);
      const lakshmi = did("createHelper", () => createHelper(db, actor, {
        name: "Lakshmi", role: "Cleaning", payeeId: payee?.id ?? null, payDay: 11,
        startedOn: day(months[RETURN_AT]!, 11), monthlyPay: rupees(4_500) as Paise,
      }));
      did("updateHelper", () => updateHelper(db, actor, lakshmi.id, {
        name: "Lakshmi", role: "Cleaning and cooking", payeeId: payee?.id ?? null, payDay: 11,
        startedOn: day(months[RETURN_AT]!, 11), note: "Sundays off",
      }));
      // Her pay as the ledger has it, brought into the register.
      const payments = queryAll<{ id: string; date: IsoDate; amount: number }>(
        db,
        `SELECT t.id, t.date, t.amount FROM transactions t JOIN payees p ON p.id = t.payee_id
          WHERE p.name = 'Lakshmi' AND t.deleted_at IS NULL AND t.date > ? ORDER BY t.date`,
        day(months[RETURN_AT]!, 11),
      );
      for (const p of payments) {
        did("addHelperEntry", () => addHelperEntry(db, actor, lakshmi.id, {
          date: p.date, kind: "paid", amount: -p.amount as Paise, transactionId: p.id,
        }));
      }
      did("addHelperEntry", () => addHelperEntry(db, actor, lakshmi.id, {
        date: day(months[MONTHS - 4]!, 25), kind: "bonus", amount: rupees(4_500) as Paise, note: "Festival bonus",
      }));
      did("addHelperEntry", () => addHelperEntry(db, actor, lakshmi.id, {
        date: day(months[MONTHS - 3]!, 18), kind: "advance", amount: rupees(3_000) as Paise, note: "For her son's school fees",
      }));
      did("addHelperEntry", () => addHelperEntry(db, actor, lakshmi.id, {
        date: notAfterToday(day(months[MONTHS - 2]!, 11)), kind: "recovery", amount: rupees(1_500) as Paise,
        note: "Half the advance, kept back",
      }));
    }

    did("createGift", () => createGift(db, actor, {
      direction: "given", person: "Cousin Arun", family: "Arun and Deepa", occasion: "Wedding",
      date: `${months[MONTHS - 10]!}-14`, amount: rupees(10_001) as Paise, holderMemberId: ravi.id,
    }));
    did("createGift", () => createGift(db, actor, {
      direction: "received", person: "Leela aunty", family: "Priya's mother's side", occasion: "Housewarming",
      date: `${months[MONTHS - 7]!}-02`, item: "Silver lamp", holderMemberId: priya.id,
    }));
    const naming = did("createGift", () => createGift(db, actor, {
      direction: "given", person: "Suresh and Kavya", family: "Neighbours", occasion: "Naming ceremony",
      date: `${months[MONTHS - 3]!}-09`, amount: rupees(2_001) as Paise,
    }));
    did("updateGift", () => updateGift(db, actor, naming.id, {
      direction: "given", person: "Suresh and Kavya", family: "Neighbours", occasion: "Naming ceremony",
      date: `${months[MONTHS - 3]!}-09`, amount: rupees(2_001) as Paise, item: "Silver anklets for the baby",
    }));
    did("createGift", () => createGift(db, actor, {
      direction: "received", person: "Cousin Arun", family: "Arun and Deepa", occasion: "Anu's birthday",
      date: `${months[MONTHS - 2]!}-20`, amount: rupees(5_001) as Paise, holderMemberId: priya.id,
    }));
  }

  /*
   * REPORTS-2 · The newest net-worth snapshot, taken again now that everything
   * is in. It was written inside the month loop, before the steps above added
   * jewellery, the pension accounts, the employer share plan and the chit, so
   * the Net worth headline and the last "Over time" row disagreed for the
   * same date. The same date is written over, never a later one.
   */
  const lastSnapshot = queryAll<{ as_of: string }>(
    db, `SELECT MAX(as_of) AS as_of FROM net_worth_snapshots`,
  )[0]?.as_of;
  if (lastSnapshot) did("snapshotNetWorth", () => snapshotNetWorth(db, actor, lastSnapshot));

  /*
   * Seal the closed months once more, the way the first page view would: a
   * back-dated write late in the run drops the rollup, and the demo's first
   * page then wrote it back mid-request and built its budget twice.
   */
  loadEngineInput(db, { through: months.at(-1)! });

  return {
    months,
    members: {
      ravi: { id: ravi.id, name: "Ravi", email: ravi.email },
      priya: { id: priya.id, name: "Priya", email: priya.email },
      anil: { id: anil.id, name: "Anil", email: anil.email },
      meera: { id: meera.id, name: "Meera", email: meera.email },
    },
    budgets: { household, ravi: hisBudget.id, anil: anilBudget.id },
    accounts: acc,
    calls,
    log,
    monthsBuilt,
  };
}

/**
 * TAX-AIS · An invented AIS for the demo's signed-in member, scaled to the
 * months of the financial year already past, so a demo seeded in May shows a
 * thin statement and one seeded in February a full one. Nothing in it comes
 * from a real statement: "Example" names, round figures.
 */
export function demoAis(fy: number, today: IsoDate, pan: string): AisStatement {
  const [y, m] = today.split("-").map(Number) as [number, number];
  // Whole months since 1 April, which is how far the employer's TDS returns reach.
  const past = Math.max(0, Math.min(12, (y - fy) * 12 + m - 4));
  const quarters = Math.floor(past / 3);
  const lines: AisLine[] = [];
  const line = (l: Omit<AisLine, "amount" | "tds"> & { amount: number; tds?: number }): void => {
    if (l.amount > 0) lines.push({ ...l, amount: rupees(l.amount), tds: rupees(l.tds ?? 0) });
  };
  line({
    section: "tds", category: "salary", code: fy >= 2026 ? "TDS-392" : "TDS-192",
    label: fy >= 2026 ? "Salary received (Section 392)" : "Salary received (Section 192)",
    source: "EXAMPLE TECHNOLOGIES PVT LTD (BLRE00000X)",
    amount: 1_75_000 * past, tds: 13_500 * past,
  });
  line({
    section: "sft", category: "interest-savings", code: "SFT-016(SB)",
    label: "Interest income (SFT-016) - Savings", source: "EXAMPLE BANK (AAAAA0000A.AB000)",
    amount: 960 * past,
  });
  line({
    section: "sft", category: "interest-deposit", code: "SFT-016(TD)",
    label: "Interest income (SFT-016) - Term Deposit", source: "EXAMPLE BANK (AAAAA0000A.AB000)",
    amount: 4_350 * quarters,
  });
  line({
    section: "sft", category: "dividend", code: "SFT-015",
    label: "Dividend income (SFT-015)", source: "EXAMPLE INDUSTRIES LTD (AAAAA0000B.AB001)",
    amount: past >= 3 ? 2_400 : 0,
  });
  line({
    section: "sft", category: "unread", code: "SFT-005",
    label: "Time deposits (SFT-005)", source: "EXAMPLE BANK (AAAAA0000A.AB000)",
    amount: past >= 2 ? 2_00_000 : 0,
  });
  // The challans the scenario pays (15 June, 15 September...) sit in Part B3.
  const challans = [`${fy}-06-14`, `${fy}-09-13`, `${fy}-12-13`, `${fy + 1}-03-13`]
    .filter((d) => d <= today).length;
  return {
    fy, pan, lines,
    notRead: challans > 0 ? [{ part: "Payment of taxes", lines: challans }] : [],
  };
}

/**
 * CAS-NPS · An NPS holding as a CAS would print it, worth about `rupeesWorth`:
 * three Tier I schemes and one Tier II, units to four places, NAVs invented.
 */
function casNps(rupeesWorth: number, asOn: IsoDate): CasNpsAccount {
  const parts: [CasNpsAccount["schemes"][number]["schemeClass"], "I" | "II", number, number][] = [
    ["E", "I", 0.5, 58.4127], ["C", "I", 0.22, 41.2093], ["G", "I", 0.16, 33.8761], ["E", "II", 0.12, 49.1052],
  ];
  const schemes = parts.map(([schemeClass, tier, share, navRupees]) => {
    const nav = Math.round(navRupees * 1_000_000);
    const units = Math.round((rupeesWorth * share) / navRupees * 10_000);
    return {
      name: `NPS TRUST- A/C EXAMPLE PENSION FUND MANAGEMENT LIMITED SCHEME ${schemeClass} - TIER ${tier}`,
      pfm: "EXAMPLE PENSION FUND MANAGEMENT LIMITED", schemeClass, tier,
      units, nav, value: Math.round((units * nav) / 100_000_000) as Paise,
    };
  });
  return {
    pranLast4: "4417", cra: "PROT", asOn,
    reportedValue: schemes.reduce((t, x) => t + x.value, 0) as Paise, schemes,
  };
}

/**
 * A guard rather than a comment:
 if somebody ever edits the departure to take
 * out the member the demo signs in as, this stops them at the moment they run
 * it rather than at the moment somebody opens the demo.
 */
function assertNotSignedIn(leaving: readonly string[]): void {
  if (leaving.includes(SIGNED_IN_AS)) {
    throw new Error(
      `The scenario removes ${SIGNED_IN_AS}, who is the member a demo instance ` +
      "signs in as. Pick somebody else to leave, or change SIGNED_IN_AS and the " +
      "order the members are created in.",
    );
  }
}

/** Who is still here, for a test that wants to check the departure took. */
export function presentMembers(db: DB): string[] {
  return listMembers(db).map((m) => m.name).sort();
}
