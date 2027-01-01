/**
 * td 31-12 · An alert's amount is the whole figure, or it is not read.
 *
 * The amount pattern stops at two decimals and nothing checked what came
 * next, so the start of a figure written another way was taken for all of
 * it: "Rs. 1.5 lakh" staged ₹1.50 for a ₹1,50,000 debit, "INR 12.345" ₹12.34,
 * "Rs 1.234,56" ₹1.23. Reached through the two readers that take an amount
 * out of free text: Axis's label/value layout and the generic reader. Such an
 * alert is now left unread, which the fetch reports.
 *
 * 01-01-2027 · The same for digits grouped with spaces: "INR 1 00 000" staged
 * ₹1 for a ₹1,00,000 debit.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseAlert, looksLikeUnreadAlert } from "./email-alerts.ts";

const generic = (amount: string) =>
  `Dear Customer, Your A/c XX1234 has been debited by ${amount} on 30-12-26 towards UPI/ZZ SHOP. Avl Bal Rs.10,000.00`;
const axis = (amount: string) =>
  `Dear Ravi Kumar,\nAmount Debited:\n${amount}\nAccount Number:\nXX0000\nDate & Time:\n30-12-26, 00:01:28 IST\nTransaction Info:\nUPI/P2A/400111222444/ZZ`;

describe("td 31-12 · an amount that runs on past what was read", () => {
  for (const amount of ["Rs. 1.5 lakh", "Rs. 1.00 lakh", "Rs 2 lacs", "INR 1.2 crore", "INR 12.345", "Rs 1.234,56", "Rs. 1,00,000.005", "INR 1e5"]) {
    test(`"${amount}" is left unread, not read as its first digits`, () => {
      const body = generic(amount);
      assert.equal(parseAlert("alerts@sbi.co.in", "Alert", body, "2026-12-31"), null);
      assert.equal(looksLikeUnreadAlert("alerts@sbi.co.in", body), true, "and the fetch says so");
      assert.equal(parseAlert("alerts@axis.bank.in", "Alert", axis(amount), "2026-12-31"), null);
    });
  }

  for (const amount of ["INR 1 00 000", "Rs. 1 00 000.00", "Rs 12 345", "INR 1 000 000", "₹ 2\u00a0500"]) {
    test(`space-grouped "${amount}" is left unread, not read as its first group`, () => {
      const body = generic(amount);
      assert.equal(parseAlert("alerts@sbi.co.in", "Alert", body, "2026-12-31"), null);
      assert.equal(looksLikeUnreadAlert("alerts@sbi.co.in", body), true, "and the fetch says so");
      assert.equal(parseAlert("alerts@axis.bank.in", "Alert", axis(amount), "2026-12-31"), null);
    });
  }

  test("a date or a count after the figure is not a group of it", () => {
    for (const tail of ["30-12-26 towards UPI", "30 Dec 2026 towards UPI", "12 times", "2026-12-30 at ZZ SHOP", "30/12/2026"]) {
      const body = `Dear Customer, Your A/c XX1234 has been debited by Rs 500 ${tail}. Avl Bal Rs.10,000.00`;
      assert.equal(parseAlert("alerts@sbi.co.in", "Alert", body, "2026-12-31")?.record.amount, -50_000, tail);
    }
  });

  test("a whole figure is read as before", () => {
    for (const [amount, paise] of [
      ["Rs. 1,50,000.00", -15_000_000], ["Rs.1,00,000", -10_000_000], ["INR 100000", -10_000_000],
      ["Rs 500", -50_000], ["₹ 12.5", -1_250], ["INR 600.00", -60_000],
    ] as const) {
      assert.equal(parseAlert("alerts@sbi.co.in", "Alert", generic(amount), "2026-12-31")?.record.amount, paise, amount);
      assert.equal(parseAlert("alerts@axis.bank.in", "Alert", axis(amount), "2026-12-31")?.record.amount, paise, amount);
    }
    // A full stop, a date or a word after the figure ends it.
    const r = parseAlert("alerts@sbi.co.in", "Alert",
      "Your A/c XX1234 has been credited with Rs 500. Avl Bal Rs 10,000.00 CR", "2026-12-31");
    assert.equal(r?.record.amount, 50_000);
  });
});
