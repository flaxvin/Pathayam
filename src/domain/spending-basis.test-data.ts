/** Shared fixtures for the spending-basis tests (ENGINE-2..4). */

import { openDatabase, ensureHousehold, execute, type DB } from "../db/db.ts";
import { nowIST, type IsoDate } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { createTransaction } from "./transactions.ts";
import { createAssetAccount, findOrCreateInstrument, recordPurchase } from "./assets.ts";
import { price } from "../portfolio/holdings.ts";

export const actor: Actor = { memberId: "m", source: "ui" };

export function household(openingDate: IsoDate = "2026-01-01") {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m", "ravi@example.com", "Ravi", nowIST());
  const bank = createAccount(db, actor, {
    name: "SBI", kind: "budget", subtype: "savings", openingDate, openingBalance: 0,
  }).id;
  const card = createAccount(db, actor, {
    name: "HDFC card", kind: "credit", subtype: "credit-card", openingDate, openingBalance: 0,
  }).id;
  const group = createGroup(db, actor, "Living");
  const groceries = createCategory(db, actor, { groupId: group.id, name: "Groceries" }).id;
  const electronics = createCategory(db, actor, { groupId: group.id, name: "Electronics" }).id;
  const investments = createCategory(db, actor, { groupId: group.id, name: "Investments" }).id;
  return { db, bank, card, groceries, electronics, investments };
}

export function tx(db: DB, accountId: string, amount: number, date: IsoDate, categoryId?: string) {
  createTransaction(db, actor, { accountId, amount, date, categoryId, cleared: true });
}

/** ₹1,00,000 salary and ₹30,000 of groceries in `month`. */
export function salaryAndGroceries(db: DB, bank: string, groceries: string, month: string) {
  tx(db, bank, rupees(1_00_000), `${month}-01` as IsoDate);
  tx(db, bank, -rupees(30_000), `${month}-05` as IsoDate, groceries);
}

export function sip(db: DB, bank: string, investments: string, date: IsoDate) {
  const demat = createAssetAccount(db, actor, { name: `Demat ${date}`, subtype: "investment" }).id;
  const fund = findOrCreateInstrument(db, actor, {
    name: "Fictional Index Fund", kind: "mutual-fund", symbol: "F", provider: "manual",
  }).id;
  recordPurchase(db, actor, {
    accountId: demat, instrumentId: fund, tradeDate: date, price: price(100),
    amount: rupees(50_000), fromAccountId: bank, categoryId: investments,
  });
}

