/** UI-14 · A loan's account name does not say the kind of loan twice. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { loanAccountName } from "./loans.ts";

test("lender and kind, without repeating a word", () => {
  assert.equal(loanAccountName("Axis Car", "car"), "Axis Car loan");
  assert.equal(loanAccountName("SBI Home Loan", "home"), "SBI Home Loan");
  assert.equal(loanAccountName("Fictional Bank", "car"), "Fictional Bank Car loan");
  assert.equal(loanAccountName("Fictional Gold Loan", "gold"), "Fictional Gold Loan");
  assert.equal(loanAccountName("Fictional Finance", "loan-against-property"), "Fictional Finance Loan against property");
});
