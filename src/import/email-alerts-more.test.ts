/**
 * IMPORT-SND-14..17 · The alert wordings a 180-day sweep of a real inbox
 * found unread, and the generic reader for banks with no profile.
 *
 * Every body here is fictional. The bank wordings (14-16) keep the structure
 * of the real alert they stand for, with names, handles, account and card
 * digits and references replaced. The generic-reader bodies (17) are written
 * to the common shape Indian bank alerts take; they are not copies of any
 * bank's alert.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseAlert, genericAlert, genericBankFor, looksLikeUnreadAlert } from "./email-alerts.ts";
import type { IsoDate } from "../core/dates.ts";

const RECEIVED = "2026-12-01" as IsoDate;

describe("IMPORT-SND-14 · HDFC account alerts beyond the UPI debit", () => {
  test("UPI money in is a credit, with the payer and the UPI reference", () => {
    const r = parseAlert("alerts@hdfcbank.net", "View: Account update for your HDFC Bank A/c",
      "Dear Customer, Rs. 25000.00 is successfully credited to your account **0000 by VPA zz-1@okaxis ZZ NAME on 19-01-26. Your UPI transaction reference number is 400111222214. Thank you for banking with us.")!;
    assert.equal(r.bank, "hdfc");
    assert.equal(r.record.amount, 2_500_000);
    assert.equal(r.record.date, "2026-01-19");
    assert.equal(r.record.accountLast4, "0000");
    assert.equal(r.record.narration, "zz-1@okaxis ZZ NAME");
    assert.equal(r.record.reference, "400111222214");
  });

  test("the 2024 IMPS wording, with HDFC's own digit grouping", () => {
    const r = parseAlert("alerts@hdfcbank.net", "View: Account update for your HDFC Bank A/c",
      "Dear Customer, Your A/c xxxxxxxxxx0000 is debited for INR 2,00000.00 on 28-04-24 and A/c xxxxxxxxxxx1111 is credited. (IMPS Ref No. 400111222786). Available balance is INR 1,37094.20.")!;
    assert.equal(r.record.amount, -20_000_000, "2,00000.00 is two lakh");
    assert.equal(r.record.date, "2024-04-28");
    assert.equal(r.record.accountLast4, "0000");
    assert.equal(r.record.narration, "IMPS to A/c ending 1111");
    assert.equal(r.record.reference, "400111222786");
    assert.equal(r.record.balance, 13_709_420);
  });

  test("the NetBanking NEFT notice names no date, so the message's date stands in", () => {
    const r = parseAlert("alerts@hdfcbank.net", "View: Account update for your HDFC Bank A/c",
      "Dear Customer, This is to inform you that an amount of Rs. 100,000.00 has been debited from your account No. XXXX0000 on account of National Electronic Funds Transfer transaction using HDFC Bank NetBanking. In case you need any clarification, please call us.",
      RECEIVED)!;
    assert.equal(r.record.amount, -10_000_000);
    assert.equal(r.record.date, RECEIVED);
    assert.equal(r.record.when, "", "no date was written, so none is claimed");
    assert.equal(r.record.narration, "National Electronic Funds Transfer");
  });

  test("a NetBanking sign-in notice is not a transaction", () => {
    const body = "Dear Customer, Thank you for using HDFC Bank online banking. You have successfully read secure usage tips and accepted the terms and conditions of using NetBanking.";
    assert.equal(parseAlert("alerts@hdfcbank.bank.in", "View: Account update for your HDFC Bank A/c", body, RECEIVED), null);
    assert.equal(looksLikeUnreadAlert("alerts@hdfcbank.bank.in", body), false);
  });

  test("a two-digit group after a comma is still refused, not read without the comma", () => {
    assert.equal(parseAlert("alerts@hdfcbank.net", "x",
      "Dear Customer, Your A/c xxxxxxxxxx0000 is debited for INR 1,23 on 28-04-24."), null);
  });
});

describe("IMPORT-SND-15 · Axis sentence alerts", () => {
  test("credited with … on <date> at <time> … by NEFT", () => {
    const r = parseAlert("alerts@axis.bank.in", "Credit transaction alert for Axis Bank A/c",
      "05-12-2026 Dear Ravi Kumar, Thank you for banking with us. We wish to inform you that your A/c no. XX0000 has been credited with INR 4327.61 on 05-12-2026 at 18:08:48 IST by NEFT/ZZZZ01400000334/ZZCO. To check your available balance, please click here.")!;
    assert.equal(r.record.amount, 432_761);
    assert.equal(r.record.date, "2026-12-05");
    assert.equal(r.record.accountLast4, "0000");
    assert.match(r.record.narration, /^NEFT\//);
  });

  test("an ATM withdrawal, the account masked with extra digits", () => {
    const r = parseAlert("alerts@axis.bank.in", "Notification from Axis Bank",
      "27-07-2026 Dear Customer, Thank you for banking with us. We wish to inform you that INR 2500.00 has been debited from your A/c no. XX420000 on 27-07-2026 15:52:39 at ATM-WDL/ZZ TOWN E/. Should you wish to reach us, please call.")!;
    assert.equal(r.record.amount, -250_000);
    assert.equal(r.record.accountLast4, "0000");
    assert.match(r.record.narration, /^ATM-WDL/);
  });

  test("IMPS money in, the narration on the reference line", () => {
    const r = parseAlert("alerts@axis.bank.in", "Credit notification from Axis Bank",
      "30-11-2026 Dear Customer, Thank you for banking with us. INR 1.00 has been credited to A/c no. XX0000 on 30-11-26 at 14:03:10 IST. Reference no. - IMPS/P2A/400111222209/ZZIMPS For any queries, please call.")!;
    assert.equal(r.record.amount, 100);
    assert.equal(r.record.date, "2026-11-30");
    assert.equal(r.record.narration, "IMPS/P2A/400111222209/ZZIMPS");
    assert.equal(r.record.reference, "400111222209");
  });
});

describe("IMPORT-SND-16 · ICICI account, ICICI and IndusInd card payments", () => {
  test("an ICICI savings credit, its account masked to three digits", () => {
    const r = parseAlert("customernotification@icici.bank.in", "Transaction alert for your ICICI Bank account",
      "Dear Customer, Greetings from ICICI Bank. Your ICICI Bank Account XX000 has been credited with INR 4 on 30-Sep-26. Info: XX000:Int.Pd:30-06-2026 to 29-09-2026. NEVER SHARE your Card number, CVV, PIN.")!;
    assert.equal(r.bank, "icici");
    assert.equal(r.record.amount, 400);
    assert.equal(r.record.date, "2026-09-30");
    assert.equal(r.record.accountLast4, "000", "three digits, as the bank gave them");
    assert.match(r.record.narration, /Int\.Pd/);
  });

  test("the older ICICI sender reads the same", () => {
    assert.ok(parseAlert("customercare@icicibank.com", "Transaction alert for your ICICI Bank account",
      "Dear Customer, Your ICICI Bank Account XX000 has been debited with INR 1,250.00 on 02-Jan-26. Info: UPI/400111222333/ZZ STORE."));
  });

  test("a payment received on an ICICI card is a credit to the card", () => {
    const r = parseAlert("credit_cards@icici.bank.in", "Payment received on your ICICI Bank Credit Card.",
      "Dear Customer, Nov 13,2026 Greetings from ICICI Bank! We have received payment of INR 9370.05 on your ICICI Bank Credit Card account 4000 XXXX XXXX 1111 on 13-Nov-2026. Looking forward to more transactions.")!;
    assert.equal(r.record.amount, 937_005);
    assert.equal(r.record.cardLast4, "1111");
    assert.equal(r.record.date, "2026-11-13");
  });

  test("an IndusInd card payment names no card, so Review places it", () => {
    const r = parseAlert("transactionalert@indusind.com", "Payment Confirmation on your IndusInd Bank Credit Card",
      "Dear Customer, Thank you for your Payment of INR 1.00 towards your IndusInd Bank Credit Card. Your payment is credited to your Credit Card account on 30/01/2026. . Warm Regards")!;
    assert.equal(r.record.amount, 100);
    assert.equal(r.record.date, "2026-01-30");
    assert.equal(r.record.cardLast4, null);
    assert.equal(r.record.accountLast4, null);
  });
});

describe("IMPORT-SND-17 · the generic reader for banks without a profile", () => {
  test("sender domains, old and .bank.in, and subdomains", () => {
    assert.equal(genericBankFor("alerts@kotak.bank.in"), "kotak");
    assert.equal(genericBankFor("donotreply.sbiatm@alerts.sbi.co.in"), "sbi");
    assert.equal(genericBankFor("noreply@idfcfirstbank.com"), "idfcfirst");
    assert.equal(genericBankFor("someone@example.com"), null);
    assert.equal(genericBankFor("alerts@notkotak.com"), null, "a lookalike domain is not the bank");
  });

  const cases: { name: string; from: string; body: string; amount: number; date: string;
    account?: string; card?: string; narration?: RegExp }[] = [
    {
      name: "an account UPI debit",
      from: "alerts@zz.kotak.com",
      body: "Dear Customer, Rs. 450.00 has been debited from your account XX1234 on 04-12-2026 towards UPI/ZZ CAFE/400111222333. Available balance is Rs. 10,000.00.",
      amount: -45_000, date: "2026-12-04", account: "1234", narration: /ZZ CAFE/,
    },
    {
      name: "a credit, the date month-first",
      from: "alerts@idfcfirst.bank.in",
      body: "Greetings! Your A/C XXXXXXX5678 has been credited with INR 12,500.00 on Dec 03, 2026 by NEFT-ZZ EMPLOYER. Ref no. ZZN400111222.",
      amount: 1_250_000, date: "2026-12-03", account: "5678", narration: /NEFT-ZZ EMPLOYER/,
    },
    {
      name: "a credit-card spend is placed on the card",
      from: "alerts@aexp.com",
      body: "Dear Card Member, INR 2,999.00 was spent on your Credit Card ending 9012 at ZZ ELECTRONICS on 01/12/2026.",
      amount: -299_900, date: "2026-12-01", card: "9012", narration: /ZZ ELECTRONICS/,
    },
    {
      name: "a debit card names the account's money, not a card account",
      from: "alerts@sbi.bank.in",
      body: "Dear Customer, your Debit Card ending 3456 has been used for Rs 800 at ZZ PETROL on 02-Dec-26. Avl Bal Rs 5,000.",
      amount: -80_000, date: "2026-12-02", account: "3456",
    },
  ];
  for (const c of cases) {
    test(c.name, () => {
      const r = parseAlert(c.from, "Transaction alert", c.body, RECEIVED)!;
      assert.ok(r, "read");
      assert.equal(r.record.amount, c.amount);
      assert.equal(r.record.date, c.date);
      assert.equal(r.record.accountLast4, c.account ?? null);
      assert.equal(r.record.cardLast4, c.card ?? null);
      if (c.narration) assert.match(r.record.narration, c.narration);
    });
  }

  test("an available balance beside the amount is not taken for it", () => {
    const r = genericAlert("x", "Avl Bal INR 99,000.00. Your a/c no. XX7777 is debited with INR 300.00 on 05-12-2026 towards ZZ SHOP.")!;
    assert.equal(r.amount, -30_000);
  });

  for (const [name, body] of [
    ["an offer", "Get Rs. 500 credited to your account on your first UPI payment! T&C apply."],
    ["a notice of something still to come", "Rs. 1,499.00 will be debited from your account XX1234 on 10-12-2026 towards ZZ SUBSCRIPTION."],
    ["a declined spend", "Your Credit Card ending 9012 was declined for INR 2,999.00 at ZZ ELECTRONICS. The transaction failed."],
    ["an OTP", "OTP for your transaction of INR 2,999.00 on card ending 9012 is 123456."],
    ["a spend with no digits to place it", "Rs. 450.00 has been debited from your account on 04-12-2026."],
  ] as const) {
    test(`${name} is not read`, () => {
      assert.equal(parseAlert("alerts@kotak.bank.in", "x", body, RECEIVED), null);
    });
  }

  test("IMPORT-61 · a debit is read though a footer says something else is due", () => {
    const body = "Dear Customer, Rs 2,000.00 has been debited from a/c XX1234 on 05-12-2026 towards ZZ GROCER. "
      + "Your EMI of Rs 9,999.00 is due on 10-12-2026. Please keep your account funded.";
    const r = parseAlert("alerts@kotak.bank.in", "x", body, RECEIVED)!;
    assert.equal(r.record.amount, -200_000);
    assert.equal(r.record.accountLast4, "1234");
    assert.equal(r.record.date, "2026-12-05");
  });

  test("IMPORT-61 · a debit no reader can place, with a due notice in the footer, is called unread", () => {
    const body = "Rs 2,000.00 has been debited from your account. Your EMI of Rs 9,999.00 is due on 10-12-2026.";
    assert.equal(parseAlert("alerts@kotak.bank.in", "x", body, RECEIVED), null);
    assert.equal(looksLikeUnreadAlert("alerts@kotak.bank.in", body), true);
  });

  test("IMPORT-61 · a sentence that is itself a notice is still neither read nor unread", () => {
    const body = "Dear Customer, Rs 9,999.00 for your EMI is due on 10-12-2026 and will be debited from a/c XX1234. Thank you.";
    assert.equal(parseAlert("alerts@kotak.bank.in", "x", body, RECEIVED), null);
    assert.equal(looksLikeUnreadAlert("alerts@kotak.bank.in", body), false);
  });

  test("a known bank's new wording falls through to it, after every profile", () => {
    const r = parseAlert("alerts@hdfcbank.bank.in", "x",
      "Dear Customer, Rs. 75.00 has been debited from your HDFC Bank Debit Card ending 4321 at ZZ BAKERY on 06-12-2026.", RECEIVED)!;
    assert.equal(r.bank, "hdfc");
    assert.equal(r.record.amount, -7_500);
    assert.equal(r.record.accountLast4, "4321");
  });

  test("a message from an unknown sender is never read", () => {
    assert.equal(parseAlert("alerts@example.com", "x",
      "Rs. 450.00 has been debited from your account XX1234 on 04-12-2026.", RECEIVED), null);
  });
});

describe("IMPORT-SND-18 · loan payments, Axis NEFT confirmations, Amazon Pay balance", () => {
  test("an Axis loan payment is a credit to the loan account", () => {
    const r = parseAlert("alerts@axis.bank.in", "Payment credited to your Loan account no. XX0000",
      "06-12-2026 Dear Ravi Kumar, Thank you for banking with us. Payment of INR 7036 has been credited to your Loan account no. XX0000 on 05-12-2026. For details on payment adjustment, click here.")!;
    assert.equal(r.bank, "axis");
    assert.equal(r.record.amount, 703_600);
    assert.equal(r.record.date, "2026-12-05");
    assert.equal(r.record.accountLast4, "0000");
  });

  test("a Canara loan credit names the currency twice and no date", () => {
    const r = parseAlert("canarabank@canarabank.com", "Loan Account Credit Alert",
      "Dear Customer, Thanking you for banking with Canara Bank. Your Loan account no. XXX000 has been credited with amount Rs. INR 26117.00. This is an auto generated mail.", RECEIVED)!;
    assert.equal(r.bank, "canara");
    assert.equal(r.record.amount, 2_611_700);
    assert.equal(r.record.date, RECEIVED);
    assert.equal(r.record.accountLast4, "000");
  });

  test("an Axis NEFT confirmation is the money arriving in the beneficiary account", () => {
    const r = parseAlert("AxisBank.Alerts@axis.bank.in", "Your NEFT/RTGS transaction is successful",
      "25-Nov-2026\n\nDear Customer,\n\nThank you for banking with us.\nYour NEFT transaction with reference no. ZZOMB00000000529 for INR 30000.00 has been successfully credited to the beneficiary : ZZ NAME, A/c no. XX1111 on November 25, 2026 at 07:35:33 IST.\n\nShould you require any more details, please call.")!;
    assert.equal(r.record.amount, 3_000_000);
    assert.equal(r.record.date, "2026-11-25");
    assert.equal(r.record.accountLast4, "1111");
    assert.equal(r.record.reference, "ZZOMB00000000529");
  });

  test("Amazon Pay: spent from the balance, refunded and cashback into it", () => {
    const spent = parseAlert("no-reply@amazonpay.in", "Rs 199.00 was paid on Amazon.in",
      "Hi Ravi,\nThanks for using Amazon Pay Balance. Your payment was successful.", RECEIVED)!;
    assert.equal(spent.record.amount, -19_900);
    assert.equal(spent.record.walletHint, "amazon pay");
    assert.equal(spent.record.date, RECEIVED);

    const refund = parseAlert("no-reply@amazonpay.in", "Amazon has added a Refund Gift Card to your Amazon Pay balance",
      "Dear Customer, Refund for your Amazon.in Order has been applied to your Amazon Pay balance. Received Amount Amazon Pay eGift Card ₹967.04 Reference ID 6000000000953837", RECEIVED)!;
    assert.equal(refund.record.amount, 96_704);

    const cashback = parseAlert("no-reply@amazonpay.in", "Your cashback of ₹100.00 is here!", "Hi Ravi, Here's ₹100.00 cashback!", RECEIVED)!;
    assert.equal(cashback.record.amount, 10_000);
  });

  test("IMPORT-62 · a split payment takes off the wallet only what the balance paid", () => {
    const subject = "Rs 199.00 was paid on Amazon.in";
    const after = parseAlert("no-reply@amazonpay.in", subject,
      "Hi Ravi,\nYour payment was successful. Order total ₹199.00. Paid using Amazon Pay Balance ₹50.00 and HDFC Credit Card ₹149.00.", RECEIVED)!;
    assert.equal(after.record.amount, -5_000);
    assert.equal(after.record.rawAmount, "₹50.00");
    const before = parseAlert("no-reply@amazonpay.in", subject,
      "Hi Ravi, ₹149.00 was paid by UPI and ₹50.00 from Amazon Pay Balance. Thank you.", RECEIVED)!;
    assert.equal(before.record.amount, -5_000);
  });

  test("IMPORT-62 · a split that does not say the balance's part is not guessed, and is called unread", () => {
    const body = "Hi Ravi, Thanks for using Amazon Pay Balance. ₹149.00 was paid using your HDFC Credit Card. Your payment was successful.";
    assert.equal(parseAlert("no-reply@amazonpay.in", "Rs 199.00 was paid on Amazon.in", body, RECEIVED), null);
    assert.equal(looksLikeUnreadAlert("no-reply@amazonpay.in", body), true);
    const both = "Hi Ravi, Paid using Amazon Pay Balance and UPI. Amount ₹199.00. Your payment was successful.";
    assert.equal(parseAlert("no-reply@amazonpay.in", "Rs 199.00 was paid on Amazon.in", both, RECEIVED), null);
  });

  test("IMPORT-62 · a footer that names the balance does not make a card payment a wallet spend", () => {
    const body = "Hi Ravi, Your payment of ₹199.00 was successful. Add money to your Amazon Pay Balance for faster checkout.";
    assert.equal(parseAlert("no-reply@amazonpay.in", "Rs 199.00 was paid on Amazon.in", body, RECEIVED), null);
    assert.equal(looksLikeUnreadAlert("no-reply@amazonpay.in", body), false);
  });

  test("IMPORT-62 · a refund reads the refunded amount, not the order total before it", () => {
    const subject = "Amazon has added a Refund Gift Card to your Amazon Pay balance";
    const labelled = parseAlert("no-reply@amazonpay.in", subject,
      "Dear Customer, Your order of ₹1,499.00 was partly cancelled. A refund of ₹499.00 has been applied to your Amazon Pay balance. Reference ID 6000000000953838", RECEIVED)!;
    assert.equal(labelled.record.amount, 49_900);
    const nearest = parseAlert("no-reply@amazonpay.in", subject,
      "Dear Customer, Item total ₹1,499.00. ₹499.00 for your Amazon.in Order has been applied to your Amazon Pay balance.", RECEIVED)!;
    assert.equal(nearest.record.amount, 49_900);
  });

  test("an Amazon Pay payment that names no funding is left to the bank's alert, and not called unread", () => {
    const body = "Hi Ravi,\n\nYour payment to ZZ BURGERS is Approved.\n\nAmount: ₹494.58\nPayment date: Monday, 07 December, 2026";
    assert.equal(parseAlert("no-reply@amazonpay.in", "Your payment of ₹ 494.58 to ZZ BURGERS was successful", body, RECEIVED), null);
    assert.equal(looksLikeUnreadAlert("no-reply@amazonpay.in", "₹494.58 has been debited for your payment"), false);
  });
});
