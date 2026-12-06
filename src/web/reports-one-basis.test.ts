/**
 * REPORTS-3 · Reports has one definition of spending.
 *
 * "Out" nets each envelope's refunds and leaves out units bought through the
 * portfolio; "Spending by category" under it was gross money out, and the
 * money-flow drew a SIP as spending. A ₹50,000 phone refunded the next day and
 * a SIP gave a chart several times the Out printed above it. The chart and
 * the flow are built from the envelopes that make up Out. The AI spending
 * tool keeps `total_spent` gross, as documented, and gains `net_spent`.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execute } from "../db/db.ts";
import { nowIST, todayIST, monthOf, lastDayOfMonth, type IsoDate } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { envelopeSpendCells, envelopeSpendByCategory, envelopeSpendByMonth } from "../domain/reports.ts";
import { aiSpending, aiSnapshot } from "../ai/analysis.ts";
import { household, tx, sip } from "../domain/spending-basis.test-data.ts";
import { startTestApp } from "./harness.test-data.ts";

function seeded() {
  const month = monthOf(todayIST());
  const day = (n: number) => `${month}-${String(n).padStart(2, "0")}` as IsoDate;
  const h = household(day(1));
  // Everything on the 1st, so the test holds on any day of the month.
  tx(h.db, h.bank, rupees(1_00_000), day(1));
  tx(h.db, h.bank, -rupees(6_300), day(1), h.groceries);
  tx(h.db, h.card, -rupees(50_000), day(1), h.electronics);
  tx(h.db, h.card, rupees(50_000), day(1), h.electronics);
  tx(h.db, h.card, -rupees(400), day(1), h.electronics);
  tx(h.db, h.bank, -rupees(250), day(1));
  sip(h.db, h.bank, h.investments, day(1));
  execute(h.db, `UPDATE household SET setup_completed_at = ? WHERE id = 1`, nowIST());
  return { ...h, month, from: day(1), to: lastDayOfMonth(month) };
}

test("the envelopes in the category chart add up to Out", () => {
  const { db, from, to, month } = seeded();
  const out = envelopeSpendByMonth(db, from, to, undefined, "m");
  assert.deepEqual(out, [{ month, spent: rupees(6_700) }]);
  const chart = envelopeSpendByCategory(envelopeSpendCells(db, from, to, undefined, "m"));
  assert.deepEqual(chart.map((c) => [c.category, c.spent]), [
    ["Groceries", rupees(6_300)], ["Electronics", rupees(400)],
  ]);
  assert.equal(chart.reduce((s, c) => s + c.spent, 0), out[0]!.spent);
  db.close();
});

test("/reports: the chart, the map and the money-flow leave out the refund and the SIP", async () => {
  const { db } = seeded();
  const app = await startTestApp(db, { memberId: "m" });
  try {
    const page = await (await app.get("/reports?period=this-month")).text();
    const titles = (from: string, to: string) =>
      [...page.slice(page.indexOf(from), page.indexOf(to)).matchAll(/<title>([^<]*)<\/title>/g)].map((m) => m[1]!);

    const basis = page.slice(page.indexOf('data-testid="category-spend-basis"')).split("</p>")[0]!.replace(/\s+/g, " ");
    assert.match(basis, /the chart adds up to ₹6,700, the Out for the period/);
    const unfiled = page.slice(page.indexOf('data-testid="category-spend-unfiled"')).split("</p>")[0]!.replace(/\s+/g, " ");
    assert.match(unfiled, /Not in the chart: ₹250 left your accounts filed to no envelope/);
    assert.match(unfiled, /href="\/review"/);

    const chart = titles("<h2>Spending by category</h2>", "<h2>Spending map</h2>").join(" | ");
    assert.match(chart, /Groceries[^|]*₹6,300/, chart);
    assert.match(chart, /Electronics[^|]*₹400/, chart);
    assert.doesNotMatch(chart, /Uncategorised/, chart);
    assert.doesNotMatch(chart, /Investments|50,400|50,000/, chart);

    const flow = titles("where it flowed", "</section>\n\n    <!-- PRINT-1").join(" | ");
    assert.doesNotMatch(flow, /Investments/, flow);
    assert.match(flow, /Electronics: ₹400/, flow);
    assert.match(flow, /Kept: ₹93,300/, flow);
  } finally {
    await app.close();
  }
});

test("the AI spending tool keeps total_spent gross and adds net_spent, the Reports Out", () => {
  const { db, from, to, month } = seeded();
  const out = aiSpending(db, "m", { from, to });
  // 6,300 + 50,000 + 400 + 250 + the 50,000 SIP, refund not netted: as before.
  assert.equal(out.total_spent, 1_06_950);
  assert.equal(out.net_spent, 6_700);
  const snap = aiSnapshot(db, "m", { months: 1 }) as unknown as {
    spending_by_month: { month: string; total_spent: number; net_spent: number }[];
  };
  const now = snap.spending_by_month.find((m) => m.month === month)!;
  assert.equal(now.total_spent, 1_06_950);
  assert.equal(now.net_spent, 6_700);
  db.close();
});
