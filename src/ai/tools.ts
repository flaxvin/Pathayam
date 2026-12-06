/**
 * AI-2 · The tools an AI connection may call, over the analysis layer.
 *
 * Each tool is one read in analysis.ts, given the database and the member the
 * connection acts for — nothing else. Descriptions are written for the model:
 * what the tool answers, in what units, and how to narrow it, because a model
 * that knows a tool pages will page instead of asking for everything.
 *
 * Names are stable: an AI client caches the list, and a household's saved
 * prompts name them.
 */

import type { DB } from "../db/db.ts";
import type { FeatureName } from "../features.ts";
import type { McpTool, JsonSchema } from "./mcp.ts";
import {
  aiSetEnvelope, aiSplitTransaction, aiSetMemo, aiSetPayeeDefault, aiSuggestedWrite,
  AI_DAILY_WRITE_CAP, AI_PENDING_CAP, type AiWriteContext,
} from "./writes.ts";
import {
  aiOverview, aiAccounts, aiTransactions, aiBudgetMonth, aiSpending, aiLoans, aiLoanSchedule,
  aiPortfolio, aiRealisedGains, aiNetWorth, aiTaxEstimate, aiCashflow, aiInsurance, aiHandbook, aiGoals,
  aiFire, aiExplain, aiForecast, aiSnapshot, type AnalysisOptions, type TransactionsArgs, type SpendingGroupBy,
} from "./analysis.ts";

const DATE: JsonSchema = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "a date, YYYY-MM-DD" };
const MONTH: JsonSchema = { type: "string", pattern: "^\\d{4}-\\d{2}$", description: "a month, YYYY-MM; defaults to this month" };
const FY: JsonSchema = {
  type: "integer", minimum: 2000, maximum: 9998,
  description: "the financial year by its first calendar year: 2026 means FY 2026-27 (April 2026 to March 2027); defaults to the current one",
};
const NONE = { type: "object" as const, additionalProperties: false, properties: {} };

/**
 * Said once to the model on connect. Kept short; the units and the privacy
 * boundary are the two things a model gets wrong without being told.
 */
export const MCP_INSTRUCTIONS =
  "Pathayam is one Indian household's envelope (zero-based) budget. Read-only: nothing here can change it. " +
  "Money is in Indian rupees (INR) as decimal numbers; dates are YYYY-MM-DD in IST; financial years run April to March " +
  "and are named by their first year (2026 = FY 2026-27). You see what the connected member sees: the household budget " +
  "and their own personal budget, never another member's private accounts. Start with overview; page transactions with " +
  "limit and next_cursor rather than asking for everything. Figures are the household's own records, not advice.";

/**
 * FX-8 · Added to the instructions when multi-currency is on: a budget, an
 * account or a transaction in another currency carries its own currency field.
 */
export const MCP_CURRENCY_NOTE =
  " A budget kept in another currency has a currency field and its figures are in that currency; an account " +
  "kept in another currency than its budget's adds in_own_currency (the bank's figure) beside the budget's.";

/**
 * AIW · Said instead, to a connection that may make changes. What it may do,
 * what it may never do, and that the member reads every change afterwards.
 */
export function writeInstructions(mode: "standard" | "full"): string {
  return MCP_INSTRUCTIONS.replace(
    "Read-only: nothing here can change it.",
    "This connection may make a few kinds of change, all logged and undoable by the member.",
  ) +
    " Changes you may make: set_envelope, split_transaction and set_memo on a transaction; set_payee_default " +
    "proposes a payee's usual envelope, which the member confirms in Review. " +
    (mode === "standard"
      ? "add_transaction, assign_to_envelope and transfer do not change anything: they leave a suggestion, " +
        "with your reason, that the member approves or rejects in Review. Say so when you use them. "
      : "add_transaction, assign_to_envelope and transfer change the budget directly. ") +
    "Make a change only when the member asked for it, and say what you changed. You can never delete anything, " +
    "and never change loans, investments, month closes, settings, members, tokens, imports, rules or schedules. " +
    `At most ${AI_DAILY_WRITE_CAP} changes a day and ${AI_PENDING_CAP} suggestions waiting at once.`;
}

/** PLAN-1 · The module each tool reads, for the ones that belong to one. */
export const TOOL_MODULES: Readonly<Record<string, FeatureName>> = {
  loans: "loans", loan_schedule: "loans",
  portfolio: "assets", realised_gains: "assets", net_worth: "assets", financial_independence: "assets",
  tax_estimate: "tax", cashflow: "schedules", forecast: "schedules", insurance: "insurance", goals: "goals",
};

export function buildTools(
  db: DB, viewerMemberId: string, opts: AnalysisOptions,
  /** AIW · Present only when the deployment and this connection both allow changes. */
  write?: AiWriteContext,
): McpTool[] {
  const tool = (
    name: string, title: string, description: string,
    schema: JsonSchema & { type: "object" },
    run: (args: Record<string, unknown>) => unknown,
  ): McpTool => ({ name, title, description, inputSchema: schema, run });

  /*
   * PLAN-1 · A tool over a module this server has switched off is not listed:
   * an AI app that is offered `loans` will call it, and an answer of "switched
   * off" to every question about debt is a worse conversation than never
   * being offered it. The functions still answer `{ enabled: false }` if
   * called by name, for a client holding a cached list.
   */
  const offered = (t: McpTool) => {
    const module = TOOL_MODULES[t.name];
    return !module || opts.features?.[module] !== false;
  };

  return ([
    tool("overview", "Household overview",
      "Start here. Ready to Assign, overspent envelopes, credit-card payments no envelope is funding, account totals by kind, net worth, and the next 14 days of cashflow.",
      { type: "object", additionalProperties: false, properties: { month: MONTH } },
      (a) => aiOverview(db, viewerMemberId, a as { month?: string }, opts)),

    tool("accounts", "Accounts",
      "Every account the member can see, with kind (budget, tracking), type, balance, cleared and uncleared amounts, institution and who holds it.",
      { type: "object", additionalProperties: false, properties: { include_closed: { type: "boolean", description: "include closed accounts; default false" } } },
      (a) => aiAccounts(db, viewerMemberId, { includeClosed: a.include_closed === true }, opts)),

    tool("transactions", "Transactions",
      "Transactions newest first, filtered. Splits appear as lines. Transfers between accounts are left out unless include_transfers is true. Default 100 rows, at most 500 a call; pass next_cursor back as cursor for the next page. total_matching says how many there are.",
      {
        type: "object", additionalProperties: false,
        properties: {
          from: DATE, to: DATE,
          account_id: { type: "string", maxLength: 64, description: "an id from accounts" },
          category_id: { type: "string", maxLength: 64, description: "an envelope id from budget_month" },
          payee: { type: "string", maxLength: 120, description: "part of a payee's name, any case" },
          text: { type: "string", maxLength: 200, description: "searches payees, memos, envelopes, tags and the bank's narration" },
          min_amount: { type: "number", minimum: 0, description: "rupees, or the currency of the row's budget where that is not the rupee (the currency its amount is answered in); compared with the size of each line whatever its sign" },
          max_amount: { type: "number", minimum: 0, description: "as min_amount" },
          include_transfers: { type: "boolean" },
          limit: { type: "integer", minimum: 1, maximum: 500 },
          cursor: { type: "string", maxLength: 200 },
        },
      },
      (a) => aiTransactions(db, viewerMemberId, a as TransactionsArgs, opts)),

    tool("budget_month", "Budget for a month",
      "Every envelope for a month, by group, with assigned, activity and available, and its target if it has one. The household budget and the member's personal budget are labelled separately.",
      { type: "object", additionalProperties: false, properties: { month: MONTH } },
      (a) => aiBudgetMonth(db, viewerMemberId, a as { month?: string }, opts)),

    tool("spending", "Spending totals",
      "Total spending between two dates, grouped by envelope (category), payee, month or account. Transfers are excluded, as on the Reports screen.",
      {
        type: "object", additionalProperties: false, required: ["from", "to"],
        properties: {
          from: DATE, to: DATE,
          group_by: { type: "string", enum: ["category", "payee", "month", "account"], description: "default category" },
        },
      },
      (a) => aiSpending(db, viewerMemberId, a as { from: string; to: string; group_by?: SpendingGroupBy }, opts)),

    tool("loans", "Loans",
      "Loans the member can see: outstanding principal, rate, EMI, remaining tenure and interest paid so far.",
      NONE, () => aiLoans(db, viewerMemberId, {}, opts)),

    tool("loan_schedule", "Loan schedule",
      "One loan's repayment schedule: each instalment's date, principal, interest and balance after.",
      {
        type: "object", additionalProperties: false, required: ["loan_id"],
        properties: {
          loan_id: { type: "string", maxLength: 64, description: "an id from loans" },
          limit: { type: "integer", minimum: 1, maximum: 600, description: "rows; default all" },
        },
      },
      (a) => aiLoanSchedule(db, viewerMemberId, a as { loan_id: string; limit?: number }, opts)),

    tool("portfolio", "Portfolio",
      "Investment holdings with value, cost, gain and XIRR where the app computes it, and the asset allocation.",
      NONE, () => aiPortfolio(db, viewerMemberId, {}, opts)),

    tool("realised_gains", "Realised capital gains",
      "Gains realised in a financial year, short and long term, by holding.",
      { type: "object", additionalProperties: false, properties: { fy: FY } },
      (a) => aiRealisedGains(db, viewerMemberId, a as { fy?: number }, opts)),

    tool("net_worth", "Net worth",
      "The net worth statement (assets and liabilities by kind) and its history of snapshots.",
      NONE, () => aiNetWorth(db, viewerMemberId, {}, opts)),

    tool("tax_estimate", "Income tax estimate",
      "The member's income tax estimate for a financial year under both regimes, as the Tax screen shows it: an estimate on the figures entered, not a return and not advice. For the year in progress it also gives the s112A long-term gains exemption still unused and, per holding, the units that could be sold oldest-first without crossing it. A year the app has no rates for is refused.",
      { type: "object", additionalProperties: false, properties: { fy: FY } },
      (a) => aiTaxEstimate(db, viewerMemberId, a as { fy?: number }, opts)),

    tool("cashflow", "Upcoming cashflow",
      "What is due in the coming days: scheduled transactions, credit-card dues and deposit maturities.",
      { type: "object", additionalProperties: false, properties: { days: { type: "integer", minimum: 1, maximum: 366, description: "default 30" } } },
      (a) => aiCashflow(db, viewerMemberId, a as { days?: number }, opts)),

    tool("forecast", "Cash-flow forecast",
      "Where each account's balance is heading over the next 3, 6 or 12 months, from schedules, loan instalments, card bills, deposit interest paid out, insurance premiums and the member's advance tax: each account's lowest point and the day it is reached, the first day below zero (or below floor, in rupees), and the balance at the end. Items the app cannot tie to one account count in the total only. Pass scenario_id (from saved_scenarios) to compare one of the member's saved what-ifs with the baseline. Read-only: it cannot save or change a what-if. include_items lists every dated item.",
      {
        type: "object", additionalProperties: false,
        properties: {
          months: { type: "integer", enum: [3, 6, 12], description: "default 3" },
          floor: { type: "number", minimum: 0, description: "warn below this balance, in rupees; default 0" },
          scenario_id: { type: "string", description: "a saved what-if to compare, from saved_scenarios" },
          include_items: { type: "boolean", description: "list every dated item; default false" },
        },
      },
      (a) => aiForecast(db, viewerMemberId, a as { months?: number; floor?: number; scenario_id?: string; include_items?: boolean }, opts)),

    tool("insurance", "Insurance policies",
      "The policy register: insurer, type, cover, premium, when it is next due and when it renews.",
      NONE, () => aiInsurance(db, viewerMemberId, {}, opts)),

    tool("family_handbook", "Family handbook",
      "Every account, investment, deposit, loan and policy with its holder, and whether a nominee and the papers' whereabouts are recorded. Nominees appear as initials only.",
      NONE, () => aiHandbook(db, viewerMemberId, {}, opts)),

    tool("goals", "Goals", "Savings goals and how far each has come.",
      NONE, () => aiGoals(db, viewerMemberId, {}, opts)),

    tool("financial_independence", "Financial independence",
      "The financial-independence estimate: the target from what the household actually spent, the assets that could fund it, and the years a locked provident fund leaves uncovered.",
      NONE, () => aiFire(db, viewerMemberId, {}, opts)),

    tool("explain", "Explain a number",
      "How a figure was reached, line by line: Ready to Assign, or one envelope's available amount in a month.",
      {
        type: "object", additionalProperties: false, required: ["what"],
        properties: {
          what: { type: "string", enum: ["ready_to_assign", "category"] },
          category_id: { type: "string", maxLength: 64, description: "required when what is category" },
          month: MONTH,
        },
      },
      (a) => aiExplain(db, viewerMemberId, a as { what: "ready_to_assign" | "category"; category_id?: string; month?: string }, opts)),

    tool("snapshot", "Summary of everything",
      "One summary of the household's figures for broad questions: overview, accounts, a budget and spending summary per month, top payees, loans, portfolio, net worth, cashflow and the tax estimate. No transaction list. Large; prefer the narrower tools for a specific question.",
      { type: "object", additionalProperties: false, properties: { months: { type: "integer", minimum: 1, maximum: 36, description: "default 12" } } },
      (a) => aiSnapshot(db, viewerMemberId, a as { months?: number }, opts)),
  ] as McpTool[]).filter(offered).concat(write ? writeTools(write) : []);
}

const ID: JsonSchema = { type: "string", maxLength: 64 };
const WHY: JsonSchema = {
  type: "string", maxLength: 500,
  description: "one sentence for the member, saying why: shown beside Approve and Reject in Review",
};
/**
 * AI-1 (td 06-12b) · In the account's or budget's own currency: no minimum of
 * a paisa, which refused KWD 0.005; writes.ts checks the decimals per currency.
 */
const RUPEES: JsonSchema = {
  type: "number", minimum: 0,
  description: "rupees, up to two decimal places; for an account or budget kept in another currency, an amount of that currency with its own decimals (whole yen, three places of a dinar)",
};

/**
 * AIW · The change tools. Listed after the reads so the read list a client
 * has cached keeps its order. None is destructive: nothing deletes.
 */
function writeTools(ctx: AiWriteContext): McpTool[] {
  const suggests = ctx.mode === "standard";
  const write = (
    name: string, title: string, description: string,
    schema: JsonSchema & { type: "object" },
    run: (args: Record<string, unknown>) => unknown,
    idempotent: boolean,
  ): McpTool => ({
    name, title, description, inputSchema: schema, run,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: idempotent },
  });
  const suggestNote = suggests
    ? " Does not change the budget: leaves a suggestion with your reason, which the member approves or rejects in Review. Returns the suggestion id."
    : " Changes the budget directly. Returns what changed and the event id.";

  const tools: McpTool[] = [
    write("set_envelope", "File a transaction",
      "Put one transaction in one envelope (category), replacing whatever it was filed under, a split included. Transfers have no envelope. Returns what changed and the event id.",
      {
        type: "object", additionalProperties: false, required: ["transaction_id", "category_id"],
        properties: {
          transaction_id: { ...ID, description: "an id from transactions" },
          category_id: { ...ID, description: "an envelope id from budget_month" },
        },
      },
      (a) => aiSetEnvelope(ctx, a), true),

    write("split_transaction", "Split a transaction",
      "Split one transaction between envelopes. Each line is an envelope and an amount in rupees, unsigned; the lines must add up to the transaction's amount exactly (for a transaction with in_own_currency, to that amount, in that currency). Returns what changed and the event id.",
      {
        type: "object", additionalProperties: false, required: ["transaction_id", "lines"],
        properties: {
          transaction_id: { ...ID, description: "an id from transactions" },
          lines: {
            type: "array", description: "2 to 25 lines of { category_id, amount }",
            items: {
              type: "object", additionalProperties: false, required: ["category_id", "amount"],
              properties: { category_id: ID, amount: RUPEES },
            },
          },
        },
      },
      (a) => aiSplitTransaction(ctx, a), true),

    write("set_memo", "Write a memo",
      "Set a transaction's memo; an empty memo clears it. Returns what changed and the event id.",
      {
        type: "object", additionalProperties: false, required: ["transaction_id", "memo"],
        properties: {
          transaction_id: { ...ID, description: "an id from transactions" },
          memo: { type: "string", maxLength: 500 },
        },
      },
      (a) => aiSetMemo(ctx, a), true),
  ];

  // A payee's default is a rule waiting to be confirmed, so it needs the module.
  if (ctx.features.rules) {
    tools.push(write("set_payee_default", "Suggest a payee's envelope",
      "Propose that a payee's transactions are filed under an envelope from now on. It waits in Review under Proposed rules until the member confirms it; until then it files nothing. Refused if the payee already has such a rule.",
      {
        type: "object", additionalProperties: false, required: ["payee", "category_id"],
        properties: {
          payee: { type: "string", maxLength: 120, description: "the payee's name as transactions shows it" },
          category_id: { ...ID, description: "an envelope id from budget_month" },
          why: WHY,
        },
      },
      (a) => aiSetPayeeDefault(ctx, a), false));
  }

  tools.push(
    write("add_transaction", suggests ? "Suggest a transaction" : "Add a transaction",
      "Record money in or out of one account. Money out needs an envelope; money in without one goes to Ready to Assign. Recorded uncleared." + suggestNote,
      {
        type: "object", additionalProperties: false, required: ["account_id", "amount", "direction", "why"],
        properties: {
          account_id: { ...ID, description: "an id from accounts" },
          amount: RUPEES,
          direction: { type: "string", enum: ["in", "out"] },
          date: { ...DATE, description: "a date, YYYY-MM-DD; defaults to today" },
          payee: { type: "string", maxLength: 120 },
          category_id: { ...ID, description: "an envelope id from budget_month; required for money out" },
          memo: { type: "string", maxLength: 500 },
          why: WHY,
        },
      },
      (a) => aiSuggestedWrite(ctx, "add_transaction", a), false),

    write("assign_to_envelope", suggests ? "Suggest an assignment" : "Assign money",
      "Set how much is assigned to one envelope for a month (the new total, not an addition; 0 clears it). The money comes from Ready to Assign." + suggestNote,
      {
        type: "object", additionalProperties: false, required: ["category_id", "amount", "why"],
        properties: {
          category_id: { ...ID, description: "an envelope id from budget_month" },
          month: MONTH,
          amount: { type: "number", minimum: 0, description: "rupees, up to two decimal places; in the envelope's budget's own currency if that is not the rupee" },
          why: WHY,
        },
      },
      (a) => aiSuggestedWrite(ctx, "assign_to_envelope", a), true),

    write("transfer", suggests ? "Suggest a transfer" : "Record a transfer",
      "Record money moved between two of the member's accounts, such as paying a credit card from a bank account. Not spending, so no envelope. Between accounts in two currencies give both figures as the banks show them: amount is what arrived, from_amount what left. Never work one out from a rate; ask the member." + suggestNote,
      {
        type: "object", additionalProperties: false, required: ["from_account_id", "to_account_id", "amount", "why"],
        properties: {
          from_account_id: { ...ID, description: "an id from accounts" },
          to_account_id: { ...ID, description: "an id from accounts" },
          amount: { ...RUPEES, description: "what arrived in the destination account, in that account's own currency: rupees to two decimal places, whole yen, three places of a dinar" },
          from_amount: { type: "number", minimum: 0, description: "what left the source account, in that account's own currency. Required when the two accounts are in different currencies; leave out otherwise" },
          date: { ...DATE, description: "a date, YYYY-MM-DD; defaults to today" },
          memo: { type: "string", maxLength: 200 },
          why: WHY,
        },
      },
      (a) => aiSuggestedWrite(ctx, "transfer", a), false),
  );
  return tools;
}
