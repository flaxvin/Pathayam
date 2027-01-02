/**
 * FORECAST-1 · Where each account's balance is heading, 3, 6 or 12 months out.
 *
 * The cashflow calendar (schedules.ts, F7.7) answers "will I make it to the
 * 30th" for one budget's cash as one figure. This answers the longer question
 * per account: which account runs dry, on which day, and how low it gets. It
 * is built on the calendar's own items (`cashflowItems`), so the two never
 * disagree about what is due, and adds what a longer look needs:
 *
 *   · insurance premiums, unless a schedule already pays the policy's
 *     envelope (then the schedule is the premium, and counting both would
 *     take it twice);
 *   · advance-tax instalments still to pay, from the viewer's own tax
 *     estimate, handed in by the caller (the estimate lives with the Tax page).
 *
 * An item tied to a Budget account moves that account. One the app cannot
 * place (a card's bill, an interest payout, a premium, advance tax) moves the
 * total only, and is listed as such, rather than guessed onto an account.
 *
 * ## What-if scenarios
 *
 * A scenario is a named list of changes laid over that baseline: a one-off or
 * recurring amount in or out, an item taken out from a date, a schedule's
 * amount changed from a date (a salary rise), a loan prepayment, a new loan.
 * Applying one computes a second forecast; nothing is posted, ever. The only
 * write in this module is the scenario row itself.
 *
 * Privacy: the baseline is already only what the viewer may see. A scenario
 * is its maker's unless shared with the household, and a shared one may not
 * name anything private to anybody. A change naming something the viewer
 * cannot see is dropped when the scenario is applied, whoever saved it.
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import {
  todayIST, nowIST, addDays, daysBetween, formatDate, isIsoDate, type IsoDate,
} from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { addMonthsToDate } from "../deposits/accrual.ts";
import { buildSchedule } from "../loans/amortisation.ts";
import { checkAnnualRate, listLoans, projectLoan, MAX_TENURE_MONTHS } from "./loans.ts";
import { loanFlowsAhead, type LoanPrepaymentPlan } from "./forecast-loans.ts";
import { cashflowItems, listSchedules, type CashflowItem } from "./schedules.ts";
import { listPolicies, isCurrent, premiumDatesBetween, policiesDueBy, KIND_LABELS } from "./insurance.ts";
import { memberScope } from "./member-scope.ts";

export const FORECAST_MONTHS = [3, 6, 12] as const;
export type ForecastMonths = (typeof FORECAST_MONTHS)[number];

export type ItemKind = CashflowItem["source"]["kind"] | "premium" | "advance-tax" | "what-if";

export interface ForecastItem {
  date: IsoDate;
  amount: Paise;
  label: string;
  confirmed: boolean;
  accountId: string | null;
  source: { kind: ItemKind; id: string };
}

export interface AccountForecast {
  accountId: string;
  name: string;
  opening: Paise;
  closing: Paise;
  lowest: Paise;
  /** The day the lowest point is reached; today when nothing takes it lower. */
  lowestOn: IsoDate;
  firstBelowZero: IsoDate | null;
  firstBelowFloor: IsoDate | null;
  /** The balance at the end of each day, from today to the last day, in order. */
  daily: Paise[];
}

export interface Forecast {
  from: IsoDate;
  to: IsoDate;
  months: ForecastMonths;
  floor: Paise;
  accounts: AccountForecast[];
  /** Every account together, with the items the app could not place on one. */
  total: AccountForecast;
  /** Items moving the total only, summed in and out over the window. */
  unplaced: { inflow: Paise; outflow: Paise };
  items: ForecastItem[];
  maturing: { date: IsoDate; label: string; amount: Paise; accountId: string }[];
  /** One sentence per account that goes below zero or below the floor. */
  warnings: string[];
}

export interface AdvanceTaxDue { date: IsoDate; amount: Paise }

export interface ForecastOptions {
  months?: number;
  floor?: Paise;
  budgetId?: string;
  viewerMemberId: string | null;
  today?: IsoDate;
  /** The viewer's own advance-tax instalments still to pay (see `advanceTaxStillDue`). */
  advanceTax?: readonly AdvanceTaxDue[];
  changes?: readonly ScenarioChange[];
}

export function parseMonths(value: unknown): ForecastMonths {
  const n = typeof value === "string" ? Number(value) : value;
  return (FORECAST_MONTHS as readonly unknown[]).includes(n) ? n as ForecastMonths : 3;
}

/**
 * Advance tax still to pay, from the Tax page's instalments. Each instalment
 * asks for its cumulative share less what has been paid so far and what the
 * earlier instalments ahead already ask for; one already covered asks nothing.
 */
export function advanceTaxStillDue(
  instalments: readonly { date: string; cumulativeAmount: Paise; paidByThen: Paise }[], today: IsoDate,
): AdvanceTaxDue[] {
  let covered = instalments.reduce((max, i) => Math.max(max, i.paidByThen), 0);
  const out: AdvanceTaxDue[] = [];
  for (const i of instalments) {
    if (i.date < today) continue;
    const amount = Math.max(0, i.cumulativeAmount - covered);
    covered += amount;
    if (amount > 0) out.push({ date: i.date, amount: amount as Paise });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The baseline
// ---------------------------------------------------------------------------

function baseline(db: DB, opts: ForecastOptions, today: IsoDate, days: number) {
  const inputs = cashflowItems(db, {
    today, days, viewerMemberId: opts.viewerMemberId, ...(opts.budgetId ? { budgetId: opts.budgetId } : {}),
  });
  const items: ForecastItem[] = inputs.items.map((i) => ({ ...i }));

  /*
   * Premiums. A policy already paid by a schedule on its envelope is that
   * schedule; without an envelope there is nothing to match on, and the
   * premium is counted.
   */
  const scheduledEnvelopes = new Set(
    listSchedules(db, { viewerMemberId: opts.viewerMemberId })
      .filter((s) => s.enabled === 1 && s.category_id).map((s) => s.category_id!),
  );
  const inBudget = opts.budgetId
    ? new Set(policiesDueBy(db, { viewerMemberId: opts.viewerMemberId, until: "9999-12-31", budgetId: opts.budgetId, today })
      .map((p) => p.id))
    : null;
  for (const p of listPolicies(db, { viewerMemberId: opts.viewerMemberId })) {
    if (!isCurrent(p, today)) continue;
    if (inBudget && !inBudget.has(p.id)) continue;
    if (p.category_id && scheduledEnvelopes.has(p.category_id)) continue;
    for (const date of premiumDatesBetween(p, today, inputs.end)) {
      items.push({
        date, amount: -p.premium as Paise, confirmed: true, accountId: null,
        label: `${p.insurer} ${KIND_LABELS[p.kind].toLowerCase()} premium`,
        source: { kind: "premium", id: p.id },
      });
    }
  }

  for (const due of opts.advanceTax ?? []) {
    if (due.date < today || due.date > inputs.end || due.amount <= 0) continue;
    items.push({
      date: due.date, amount: -due.amount as Paise, confirmed: true, accountId: null,
      label: "Advance tax instalment", source: { kind: "advance-tax", id: due.date },
    });
  }
  return { inputs, items };
}

// ---------------------------------------------------------------------------
// The forecast
// ---------------------------------------------------------------------------

export function projectForecast(db: DB, opts: ForecastOptions): Forecast {
  const today = opts.today ?? todayIST();
  const months = parseMonths(opts.months);
  const to = addMonthsToDate(today, months);
  const days = daysBetween(today, to);
  const floor = (opts.floor ?? 0) as Paise;

  const { inputs, items: base } = baseline(db, opts, today, days);
  const accountIds = new Set(inputs.accounts.map((a) => a.id));
  const items = opts.changes?.length
    ? applyChanges(db, base, opts.changes, { today, end: to, accountIds, viewerMemberId: opts.viewerMemberId, budgetId: opts.budgetId })
    : base;
  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  // An item on an account the forecast does not hold moves the total only.
  for (const item of items) if (item.accountId && !accountIds.has(item.accountId)) item.accountId = null;

  const dates: IsoDate[] = [];
  for (let i = 0; i <= days; i++) dates.push(addDays(today, i));
  const byDate = new Map<IsoDate, ForecastItem[]>();
  for (const item of items) (byDate.get(item.date) ?? byDate.set(item.date, []).get(item.date)!).push(item);

  const walk = (accountId: string | null, name: string, opening: Paise, keep: (i: ForecastItem) => boolean): AccountForecast => {
    let balance: number = opening;
    let lowest: number = opening;
    let lowestOn = today;
    let firstBelowZero: IsoDate | null = opening < 0 ? today : null;
    let firstBelowFloor: IsoDate | null = opening < floor ? today : null;
    const daily: Paise[] = [];
    for (const date of dates) {
      for (const item of byDate.get(date) ?? []) if (keep(item)) balance += item.amount;
      daily.push(balance as Paise);
      if (balance < lowest) { lowest = balance; lowestOn = date; }
      if (balance < 0 && !firstBelowZero) firstBelowZero = date;
      if (balance < floor && !firstBelowFloor) firstBelowFloor = date;
    }
    return {
      accountId: accountId ?? "total", name, opening, closing: balance as Paise, lowest: lowest as Paise, lowestOn,
      firstBelowZero, firstBelowFloor, daily,
    };
  };

  const accounts = inputs.accounts.map((a) => walk(a.id, a.name, a.balance, (i) => i.accountId === a.id));
  const total = walk(null, "All accounts", inputs.accounts.reduce((s, a) => s + a.balance, 0) as Paise, () => true);

  const unplacedItems = items.filter((i) => i.accountId === null);
  const unplaced = {
    inflow: unplacedItems.filter((i) => i.amount > 0).reduce((s, i) => s + i.amount, 0) as Paise,
    outflow: unplacedItems.filter((i) => i.amount < 0).reduce((s, i) => s - i.amount, 0) as Paise,
  };

  const warnings: string[] = [];
  for (const a of [...accounts, total]) {
    const subject = a === total ? "All accounts together" : a.name;
    if (a.firstBelowZero) {
      warnings.push(
        `${subject} ${a.firstBelowZero === today ? "is already below zero" : `goes below zero on ${formatDate(a.firstBelowZero)}`}. ` +
        `The lowest point is ${formatPaise(a.lowest)} on ${formatDate(a.lowestOn)}.`,
      );
    } else if (floor > 0 && a.firstBelowFloor) {
      warnings.push(
        `${subject} ${a.firstBelowFloor === today ? "is already below" : `goes below`} your floor of ${formatPaise(floor)}` +
        `${a.firstBelowFloor === today ? "" : ` on ${formatDate(a.firstBelowFloor)}`}. ` +
        `The lowest point is ${formatPaise(a.lowest)} on ${formatDate(a.lowestOn)}.`,
      );
    }
  }

  return {
    from: today, to, months, floor, accounts, total, unplaced, items, warnings,
    maturing: inputs.maturing,
  };
}

/** How a scenario moves each account against the baseline, at its lowest and at the end. */
export interface ForecastComparison {
  rows: {
    accountId: string; name: string;
    baseLowest: Paise; scenarioLowest: Paise;
    baseClosing: Paise; scenarioClosing: Paise;
    closingChange: Paise; lowestChange: Paise;
    /** Newly below zero under the scenario, or no longer. */
    becomesNegative: boolean; stopsBeingNegative: boolean;
  }[];
}

export function compareForecasts(base: Forecast, scenario: Forecast): ForecastComparison {
  const pair = (a: AccountForecast, b: AccountForecast) => ({
    accountId: a.accountId, name: a.name,
    baseLowest: a.lowest, scenarioLowest: b.lowest,
    baseClosing: a.closing, scenarioClosing: b.closing,
    closingChange: (b.closing - a.closing) as Paise,
    lowestChange: (b.lowest - a.lowest) as Paise,
    becomesNegative: !a.firstBelowZero && !!b.firstBelowZero,
    stopsBeingNegative: !!a.firstBelowZero && !b.firstBelowZero,
  });
  const byId = new Map(scenario.accounts.map((a) => [a.accountId, a]));
  return {
    rows: [
      ...base.accounts.filter((a) => byId.has(a.accountId)).map((a) => pair(a, byId.get(a.accountId)!)),
      pair(base.total, scenario.total),
    ],
  };
}

// ---------------------------------------------------------------------------
// Scenario changes
// ---------------------------------------------------------------------------

export const SCENARIO_EVERY = ["weekly", "fortnightly", "monthly", "quarterly", "yearly"] as const;
export type ScenarioEvery = (typeof SCENARIO_EVERY)[number];

export type ScenarioChange =
  | { id: string; kind: "one-off"; label: string; date: IsoDate; amount: Paise; accountId: string | null }
  | {
      id: string; kind: "recurring"; label: string; from: IsoDate; until: IsoDate | null;
      every: ScenarioEvery; amount: Paise; accountId: string | null;
    }
  /** Take a baseline item out, from a date or altogether. */
  | { id: string; kind: "remove"; source: ItemKind; sourceId: string; from: IsoDate | null; label: string }
  /** A schedule's amount from a date: a salary rise, a rent increase. Signed like the schedule. */
  | { id: string; kind: "change-amount"; scheduleId: string; from: IsoDate; amount: Paise; label: string }
  | { id: string; kind: "prepayment"; loanId: string; date: IsoDate; amount: Paise; mode: "tenure" | "emi"; label: string }
  | {
      id: string; kind: "new-loan"; label: string; principal: Paise; ratePct: number; months: number;
      firstInstalment: IsoDate; disbursedOn: IsoDate | null; accountId: string | null;
    };

export const SCENARIO_KINDS = ["one-off", "recurring", "remove", "change-amount", "prepayment", "new-loan"] as const;

function stepFrom(date: IsoDate, every: ScenarioEvery, k: number, anchor: IsoDate): IsoDate {
  switch (every) {
    case "weekly": return addDays(anchor, 7 * k);
    case "fortnightly": return addDays(anchor, 14 * k);
    case "monthly": return addMonthsToDate(anchor, k);
    case "quarterly": return addMonthsToDate(anchor, 3 * k);
    case "yearly": return addMonthsToDate(anchor, 12 * k);
  }
  return date;
}

/** Whether `change` names something `hides` hides. */
function namesHidden(change: ScenarioChange, hides: (id: string | null | undefined) => boolean): boolean {
  switch (change.kind) {
    case "one-off": case "recurring": case "new-loan": return hides(change.accountId);
    case "remove": return hides(change.sourceId);
    case "change-amount": return hides(change.scheduleId);
    case "prepayment": return hides(change.loanId);
  }
}

function applyChanges(
  db: DB, base: ForecastItem[], changes: readonly ScenarioChange[],
  ctx: { today: IsoDate; end: IsoDate; accountIds: Set<string>; viewerMemberId: string | null; budgetId?: string },
): ForecastItem[] {
  const scope = memberScope(db, ctx.viewerMemberId);
  const usable = changes.filter((c) => !namesHidden(c, (id) => scope.hides(id)));
  let items = base.map((i) => ({ ...i }));
  const inWindow = (d: IsoDate) => d >= ctx.today && d <= ctx.end;
  const whatIf = (c: ScenarioChange) => ({ kind: "what-if" as const, id: c.id });

  for (const c of usable) {
    if (c.kind === "remove") {
      items = items.filter((i) => !(i.source.kind === c.source && i.source.id === c.sourceId && (!c.from || i.date >= c.from)));
    } else if (c.kind === "change-amount") {
      for (const i of items) {
        if (i.source.kind === "schedule" && i.source.id === c.scheduleId && i.date >= c.from) {
          i.amount = c.amount;
          i.label = `${i.label} (what if)`;
        }
      }
    }
  }

  // Prepayments re-run the loan's instalments with the lumps in them.
  const prepaid = new Map<string, LoanPrepaymentPlan[]>();
  for (const c of usable) {
    if (c.kind === "prepayment") (prepaid.get(c.loanId) ?? prepaid.set(c.loanId, []).get(c.loanId)!).push(c);
  }
  if (prepaid.size > 0) {
    for (const loan of listLoans(db, { viewerMemberId: ctx.viewerMemberId })) {
      const lumps = prepaid.get(loan.id);
      if (!lumps) continue;
      const old = items.filter((i) => i.source.kind === "loan" && i.source.id === loan.id);
      const projection = projectLoan(db, loan.id);
      if (!projection) continue;
      // DEC-W23-1 · A card-EMI plan's instalments are dated by its card's cycle
      // (cashflowItems); a what-if lump on one is not re-priced here.
      if (loan.loan_type === "credit-card-emi") continue;
      // Out of this budget's view altogether: the lump has nowhere to come from.
      if (old.length === 0 && ctx.budgetId && loan.repayment_account_id && !ctx.accountIds.has(loan.repayment_account_id)) continue;
      const accountId = old[0]?.accountId
        ?? (loan.repayment_account_id && ctx.accountIds.has(loan.repayment_account_id) ? loan.repayment_account_id : null);
      const label = `${loan.nickname || loan.lender}`;
      items = items.filter((i) => !(i.source.kind === "loan" && i.source.id === loan.id));
      for (const flow of loanFlowsAhead(db, loan, projection, ctx.today, ctx.end, { prepayments: lumps })) {
        items.push({
          date: flow.date, amount: -flow.amount as Paise, confirmed: true, accountId,
          label: flow.kind === "prepayment" ? `${label} prepayment (what if)` : `${label} instalment`,
          source: flow.kind === "prepayment"
            ? whatIf(lumps.find((l) => l.date === flow.date) as ScenarioChange)
            : { kind: "loan", id: loan.id },
        });
      }
    }
  }

  for (const c of usable) {
    if (c.kind === "one-off") {
      if (inWindow(c.date)) {
        items.push({ date: c.date, amount: c.amount, label: c.label, confirmed: false, accountId: c.accountId, source: whatIf(c) });
      }
    } else if (c.kind === "recurring") {
      for (let k = 0; k < 2_000; k++) {
        const date = stepFrom(c.from, c.every, k, c.from);
        if (date > ctx.end || (c.until && date > c.until)) break;
        if (date >= ctx.today) {
          items.push({ date, amount: c.amount, label: c.label, confirmed: false, accountId: c.accountId, source: whatIf(c) });
        }
      }
    } else if (c.kind === "new-loan") {
      if (c.disbursedOn && inWindow(c.disbursedOn)) {
        items.push({
          date: c.disbursedOn, amount: c.principal, label: `${c.label} paid out (what if)`, confirmed: false,
          accountId: c.accountId, source: whatIf(c),
        });
      }
      const schedule = buildSchedule({
        principal: c.principal, annualRatePct: c.ratePct, months: c.months, firstInstalmentDate: c.firstInstalment,
      });
      for (const row of schedule.instalments) {
        if (!row.dueDate || !inWindow(row.dueDate)) continue;
        items.push({
          date: row.dueDate, amount: -row.payment as Paise, label: `${c.label} instalment (what if)`, confirmed: false,
          accountId: c.accountId, source: whatIf(c),
        });
      }
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// Saved scenarios
// ---------------------------------------------------------------------------

export interface Scenario {
  id: string;
  name: string;
  memberId: string;
  visibility: "private" | "household";
  changes: ScenarioChange[];
  createdAt: string;
  updatedAt: string;
}

interface ScenarioRow {
  id: string; name: string; member_id: string; visibility: string; changes_json: string;
  created_at: string; updated_at: string; deleted_at: string | null;
}

function hydrate(row: ScenarioRow): Scenario {
  let changes: ScenarioChange[] = [];
  try { changes = JSON.parse(row.changes_json) as ScenarioChange[]; } catch { changes = []; }
  return {
    id: row.id, name: row.name, memberId: row.member_id,
    visibility: row.visibility === "household" ? "household" : "private",
    changes: Array.isArray(changes) ? changes : [], createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

/** The scenarios a viewer may see: their own, and the household's shared ones. */
export function listScenarios(db: DB, viewerMemberId: string | null): Scenario[] {
  return queryAll<ScenarioRow>(
    db,
    `SELECT * FROM forecast_scenarios
      WHERE deleted_at IS NULL AND (visibility = 'household' OR member_id IS ?)
      ORDER BY name COLLATE NOCASE, created_at`,
    viewerMemberId,
  ).map(hydrate);
}

export function getScenario(db: DB, id: string, viewerMemberId: string | null): Scenario | null {
  const row = queryOne<ScenarioRow>(db, `SELECT * FROM forecast_scenarios WHERE id = ? AND deleted_at IS NULL`, id);
  if (!row) return null;
  if (row.visibility !== "household" && row.member_id !== viewerMemberId) return null;
  return hydrate(row);
}

function requireOwn(db: DB, id: string, actor: Actor): ScenarioRow {
  const row = queryOne<ScenarioRow>(db, `SELECT * FROM forecast_scenarios WHERE id = ? AND deleted_at IS NULL`, id);
  if (!row || (row.visibility !== "household" && row.member_id !== actor.memberId)) {
    throw new Missing("That scenario does not exist.");
  }
  return row;
}

function cleanName(name: unknown): string {
  const text = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
  if (!text) throw new Refusal("Give the scenario a name.");
  if (text.length > 80) throw new Refusal("Keep the name to 80 characters.");
  return text;
}

/**
 * A shared scenario may name nothing private to anybody: the other members
 * would read the account, the loan or the schedule in it.
 */
function refusePrivateInShared(db: DB, visibility: string, changes: readonly ScenarioChange[]): void {
  if (visibility !== "household" || changes.length === 0) return;
  const members = queryAll<{ id: string }>(db, `SELECT id FROM members`);
  for (const m of members) {
    const scope = memberScope(db, m.id);
    if (changes.some((c) => namesHidden(c, (id) => scope.hides(id)))) {
      throw new Refusal(
        "This scenario names something private, so it cannot be shared with the household. Keep it to yourself, or take that change out first.",
      );
    }
  }
}

export function createScenario(
  db: DB, actor: Actor, input: { name: string; visibility?: string },
): Scenario {
  if (!actor.memberId) throw new Refusal("Sign in to save a scenario.");
  const name = cleanName(input.name);
  const visibility = input.visibility === "household" ? "household" : "private";
  return transact(db, () => {
    const id = newId();
    const at = nowIST();
    execute(
      db,
      `INSERT INTO forecast_scenarios (id, name, member_id, visibility, changes_json, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?)`,
      id, name, actor.memberId, visibility, "[]", at, at,
    );
    const row = queryOne<ScenarioRow>(db, `SELECT * FROM forecast_scenarios WHERE id = ?`, id)!;
    appendEvent(db, actor, {
      entity: "forecast-scenario", entityId: id, action: "create", after: row,
      summary: `Started the what-if "${name}"`,
    });
    return hydrate(row);
  });
}

function save(db: DB, actor: Actor, before: ScenarioRow, patch: Partial<ScenarioRow>, summary: string): Scenario {
  const next = { ...before, ...patch, updated_at: nowIST() };
  execute(
    db,
    `UPDATE forecast_scenarios SET name = ?, visibility = ?, changes_json = ?, updated_at = ?, deleted_at = ? WHERE id = ?`,
    next.name, next.visibility, next.changes_json, next.updated_at, next.deleted_at, before.id,
  );
  appendEvent(db, actor, {
    entity: "forecast-scenario", entityId: before.id, action: next.deleted_at ? "delete" : "update",
    before, after: next, summary,
  });
  return hydrate(next);
}

export function updateScenario(
  db: DB, actor: Actor, id: string, input: { name?: string; visibility?: string },
): Scenario {
  return transact(db, () => {
    const row = requireOwn(db, id, actor);
    const name = input.name !== undefined ? cleanName(input.name) : row.name;
    const visibility = input.visibility === undefined ? row.visibility
      : input.visibility === "household" ? "household" : "private";
    if (visibility === "private" && row.visibility === "household" && row.member_id !== actor.memberId) {
      throw new Refusal("Only the member who made a shared scenario can make it private again.");
    }
    refusePrivateInShared(db, visibility, hydrate(row).changes);
    return save(db, actor, row, { name, visibility }, `Updated the what-if "${name}"`);
  });
}

export function deleteScenario(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const row = requireOwn(db, id, actor);
    save(db, actor, row, { deleted_at: nowIST() }, `Removed the what-if "${row.name}"`);
  });
}

export function removeScenarioChange(db: DB, actor: Actor, id: string, changeId: string): Scenario {
  return transact(db, () => {
    const row = requireOwn(db, id, actor);
    const changes = hydrate(row).changes;
    const kept = changes.filter((c) => c.id !== changeId);
    if (kept.length === changes.length) throw new Missing("That change is not in this scenario.");
    return save(db, actor, row, { changes_json: JSON.stringify(kept) }, `Took a change out of the what-if "${row.name}"`);
  });
}

/** What a form sends for one change, before it is checked. Amounts are paise, signed by `direction`. */
export interface ChangeInput {
  kind: string;
  label?: string;
  date?: string;
  until?: string;
  every?: string;
  amount?: number | null;
  direction?: string;
  accountId?: string | null;
  /** "remove": `kind:id` of the baseline item. */
  item?: string;
  scheduleId?: string;
  loanId?: string;
  mode?: string;
  ratePct?: number;
  months?: number;
  firstInstalment?: string;
  disbursedOn?: string;
}

/**
 * Adds one change, checked. Refuses what cannot be projected, with a sentence,
 * and anything naming what the member cannot see.
 */
export function addScenarioChange(db: DB, actor: Actor, id: string, input: ChangeInput): Scenario {
  return transact(db, () => {
    const row = requireOwn(db, id, actor);
    const change = checkChange(db, actor.memberId, input);
    const changes = [...hydrate(row).changes, change];
    refusePrivateInShared(db, row.visibility, changes);
    return save(db, actor, row, { changes_json: JSON.stringify(changes) }, `Added "${change.label}" to the what-if "${row.name}"`);
  });
}

function date(value: unknown, what: string): IsoDate {
  if (typeof value !== "string" || !isIsoDate(value)) throw new Refusal(`${what} is not a date.`);
  return value;
}

function positive(value: unknown, what: string): Paise {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Refusal(`Enter ${what}, greater than zero.`);
  }
  return value as Paise;
}

function checkChange(db: DB, memberId: string | null, input: ChangeInput): ScenarioChange {
  const scope = memberScope(db, memberId);
  const id = newId().slice(0, 12);
  const label = (input.label ?? "").trim().slice(0, 80);
  const signed = (amount: Paise) => (input.direction === "in" ? amount : -amount) as Paise;
  const account = (): string | null => {
    const a = input.accountId || null;
    if (!a) return null;
    if (scope.hides(a)) throw new Missing("That account does not exist.");
    const found = queryOne<{ kind: string }>(db, `SELECT kind FROM accounts WHERE id = ? AND closed_at IS NULL`, a);
    if (!found) throw new Missing("That account does not exist.");
    if (found.kind !== "budget") throw new Refusal("Pick a Budget account: the forecast follows cash on hand.");
    return a;
  };

  switch (input.kind) {
    case "one-off": {
      return {
        id, kind: "one-off", label: label || "One-off", date: date(input.date, "The date"),
        amount: signed(positive(input.amount, "the amount")), accountId: account(),
      };
    }
    case "recurring": {
      const every = (SCENARIO_EVERY as readonly string[]).includes(input.every ?? "") ? input.every as ScenarioEvery : null;
      if (!every) throw new Refusal("Pick how often it repeats.");
      const from = date(input.date, "The first date");
      const until = input.until ? date(input.until, "The last date") : null;
      if (until && until < from) throw new Refusal("The last date cannot come before the first.");
      return {
        id, kind: "recurring", label: label || "Recurring", from, until, every,
        amount: signed(positive(input.amount, "the amount")), accountId: account(),
      };
    }
    case "remove": {
      const [source, ...rest] = (input.item ?? "").split(":");
      const sourceId = rest.join(":");
      if (!source || !sourceId || scope.hides(sourceId)) throw new Refusal("Pick something from the forecast to take out.");
      return {
        id, kind: "remove", source: source as ItemKind, sourceId,
        from: input.date ? date(input.date, "The date") : null, label: label || "Taken out",
      };
    }
    case "change-amount": {
      const scheduleId = input.scheduleId ?? "";
      const schedule = listSchedules(db, { viewerMemberId: memberId }).find((s) => s.id === scheduleId);
      if (!schedule || scope.hides(scheduleId)) throw new Missing("That schedule does not exist.");
      return {
        id, kind: "change-amount", scheduleId, from: date(input.date, "The date"),
        amount: signed(positive(input.amount, "the new amount")),
        label: label || `${schedule.name} becomes ${formatPaise(positive(input.amount, "the new amount"))}`,
      };
    }
    case "prepayment": {
      const loanId = input.loanId ?? "";
      const loan = listLoans(db, { viewerMemberId: memberId }).find((l) => l.id === loanId);
      if (!loan || scope.hides(loanId)) throw new Missing("That loan does not exist.");
      return {
        id, kind: "prepayment", loanId, date: date(input.date, "The date"),
        amount: positive(input.amount, "the prepayment"), mode: input.mode === "emi" ? "emi" : "tenure",
        label: label || `Prepay ${loan.nickname || loan.lender}`,
      };
    }
    case "new-loan": {
      const principal = positive(input.amount, "how much is borrowed");
      const ratePct = Number(input.ratePct);
      if (!Number.isFinite(ratePct)) throw new Refusal("Enter the interest rate.");
      checkAnnualRate(ratePct);
      const months = Number(input.months);
      if (!Number.isInteger(months) || months < 1 || months > MAX_TENURE_MONTHS) {
        throw new Refusal(`The tenure is a whole number of months, 1 to ${MAX_TENURE_MONTHS}.`);
      }
      return {
        id, kind: "new-loan", label: label || "New loan", principal, ratePct, months,
        firstInstalment: date(input.firstInstalment, "The first instalment date"),
        disbursedOn: input.disbursedOn ? date(input.disbursedOn, "The date the money arrives") : null,
        accountId: account(),
      };
    }
  }
  throw new Refusal("Pick what kind of change this is.");
}

registerUndoHandler("forecast-scenario", (db, event) => {
  const before = event.before as ScenarioRow | undefined;
  if (!before) {
    execute(db, `UPDATE forecast_scenarios SET deleted_at = ?, updated_at = ? WHERE id = ?`, nowIST(), nowIST(), event.entityId!);
    return "Removed the what-if that was started";
  }
  execute(
    db,
    `UPDATE forecast_scenarios SET name = ?, visibility = ?, changes_json = ?, deleted_at = ?, updated_at = ? WHERE id = ?`,
    before.name, before.visibility, before.changes_json, before.deleted_at, nowIST(), event.entityId!,
  );
  return `Put the what-if "${before.name}" back as it was`;
});
