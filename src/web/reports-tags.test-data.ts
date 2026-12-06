/** Shared fixture for the Reports and Query tag tests (REPORTS-5, REPORTS-6). */

import { execute, queryAll } from "../db/db.ts";
import { nowIST, todayIST, monthOf, lastDayOfMonth, type IsoDate } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction, createTransfer, setTags } from "../domain/transactions.ts";
import { household, actor } from "../domain/spending-basis.test-data.ts";

/** Goa ₹5,500 over two rows (one also Gifts), ₹700 untagged, and a tagged ₹10,000 transfer to cash. */
export function seeded() {
  const month = monthOf(todayIST());
  const day = `${month}-01` as IsoDate;
  const h = household(day);
  const spend = (amount: number, categoryId: string, tags: string[]) => {
    const t = createTransaction(h.db, actor, { accountId: h.bank, amount: -amount, date: day, categoryId, cleared: true });
    if (tags.length) setTags(h.db, t.id, tags);
    return t.id;
  };
  createTransaction(h.db, actor, { accountId: h.bank, amount: rupees(1_00_000), date: day, cleared: true });
  spend(rupees(4_000), h.groceries, ["Goa"]);
  spend(rupees(1_500), h.electronics, ["Goa", "Gifts"]);
  spend(rupees(700), h.groceries, []);
  const cash = createAccount(h.db, actor, {
    name: "Cash", kind: "budget", subtype: "cash", openingDate: day, openingBalance: 0,
  }).id;
  createTransfer(h.db, actor, { fromAccountId: h.bank, toAccountId: cash, amount: rupees(10_000), date: day });
  for (const leg of queryAll<{ id: string }>(h.db, `SELECT id FROM transactions WHERE transfer_pair_id IS NOT NULL`)) {
    setTags(h.db, leg.id, ["Goa"]);
  }
  execute(h.db, `UPDATE household SET setup_completed_at = ? WHERE id = 1`, nowIST());
  return { ...h, from: day, to: lastDayOfMonth(month) };
}
