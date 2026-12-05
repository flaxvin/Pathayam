/**
 * LEDGERS-1 · Gold jewellery, chits, domestic help and gifts, through the routes.
 *
 * Priya is signed in. Ravi holds one private item of each kind; every URL
 * aimed at one answers 404, changes nothing, and no page, the activity log or
 * the export names it. The forms work end to end, and each register goes
 * when its flag is off.
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp, type TestApp } from "./harness.test-data.ts";
import type { Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { todayIST, addDays } from "../core/dates.ts";
import { addJewellery, getJewellery, listJewellery } from "../domain/jewellery.ts";
import { createChit, getChit, listChits } from "../domain/chits.ts";
import { createHelper, getHelper, listHelpers, helperBalance } from "../domain/helpers.ts";
import { createGift, getGift, listGifts } from "../domain/gifts.ts";

const RAVI = "m-ravi";
const PRIYA = "m-priya";
const ravi: Actor = { memberId: RAVI, source: "ui" };

describe("LEDGERS-1 · private ledgers, as the wrong member", () => {
  let app: TestApp;
  const ids: Record<string, string> = {};

  before(async () => {
    const db = freshDb();
    seedMember(db, RAVI, "Ravi");
    seedMember(db, PRIYA, "Priya");
    ids.piece = addJewellery(db, ravi, {
      name: "Wyvern Kada", karat: 22, grossMg: 20_000, netMg: 20_000, kept: "home",
      ownerMemberId: RAVI, visibility: "private", purchaseDate: addDays(todayIST(), -30), cost: rupees(1_00_000) as Paise,
    }).id;
    ids.chit = createChit(db, ravi, {
      name: "Wyvern Chit", chitValue: rupees(1_00_000) as Paise, membersCount: 20, startMonth: "2026-01",
      holderMemberId: RAVI, visibility: "private",
    }).id;
    ids.helper = createHelper(db, ravi, {
      name: "Wyvern Driver", startedOn: "2026-01-01", monthlyPay: rupees(15_000) as Paise,
      holderMemberId: RAVI, visibility: "private",
    }).id;
    ids.gift = createGift(db, ravi, {
      direction: "given", person: "Wyvern Friend", date: "2026-01-01", amount: rupees(5_000) as Paise,
      holderMemberId: RAVI, visibility: "private",
    }).id;
    app = await startTestApp(db, { memberId: PRIYA });
  });
  after(async () => {
    assert.deepEqual(app.failures, [], "nothing 500ed");
    await app.close();
  });

  test("no list, net worth, activity or export names them", async () => {
    for (const path of ["/portfolio/jewellery", "/ledgers/chits", "/ledgers/help", "/ledgers/gifts", "/net-worth", "/activity", "/export.json", "/ledgers"]) {
      const res = await app.get(path);
      assert.equal(res.status, 200, path);
      assert.ok(!(await res.text()).includes("Wyvern"), path);
    }
  });

  test("every per-item URL answers 404 and changes nothing", async () => {
    const cases: [string, Record<string, string>][] = [
      [`/portfolio/jewellery/${ids.piece}/edit`, { name: "x", karat: "22", gross: "20", net: "20", kept: "home" }],
      [`/portfolio/jewellery/${ids.piece}/sell`, { amount: "1", date: todayIST() }],
      [`/portfolio/jewellery/${ids.piece}/delete`, {}],
      [`/ledgers/chits/${ids.chit}/edit`, { name: "x", chit_value: "1000", members_count: "10", start_month: "2026-01" }],
      [`/ledgers/chits/${ids.chit}/month`, { month_no: "1", paid: "5000" }],
      [`/ledgers/chits/${ids.chit}/win`, { month_no: "1", bid_discount: "1" }],
      [`/ledgers/chits/${ids.chit}/delete`, {}],
      [`/ledgers/help/${ids.helper}/edit`, { name: "x", started_on: "2026-01-01" }],
      [`/ledgers/help/${ids.helper}/entry`, { kind: "advance", amount: "100" }],
      [`/ledgers/help/${ids.helper}/delete`, {}],
      [`/ledgers/gifts/${ids.gift}/edit`, { direction: "given", person: "x", date: "2026-01-01", amount: "1" }],
      [`/ledgers/gifts/${ids.gift}/delete`, {}],
    ];
    for (const [path, form] of cases) assert.equal((await app.post(path, form)).status, 404, path);
    for (const path of [`/portfolio/jewellery/${ids.piece}`, `/ledgers/chits/${ids.chit}`, `/ledgers/help/${ids.helper}`, `/ledgers/gifts/${ids.gift}`]) {
      assert.equal((await app.get(path)).status, 404, path);
    }
    assert.equal(getJewellery(app.db, ids.piece!)!.name, "Wyvern Kada");
    assert.equal(getChit(app.db, ids.chit!)!.name, "Wyvern Chit");
    assert.equal(getHelper(app.db, ids.helper!)!.name, "Wyvern Driver");
    assert.equal(getGift(app.db, ids.gift!)!.person, "Wyvern Friend");
  });
});

describe("LEDGERS-1 · the forms, end to end", () => {
  let app: TestApp;

  before(async () => {
    const db = freshDb();
    seedMember(db, PRIYA, "Priya");
    app = await startTestApp(db, { memberId: PRIYA });
  });
  after(async () => {
    assert.deepEqual(app.failures, [], "nothing 500ed");
    await app.close();
  });

  test("a gold rate and a piece, valued at it", async () => {
    assert.ok([200, 303].includes((await app.post("/portfolio/jewellery/rate", { rate: "13,200", as_of: todayIST() })).status));
    const res = await app.post("/portfolio/jewellery/new", {
      name: "Jhumkas", karat: "22", gross: "12.5", net: "12", kept: "locker",
      purchase_date: addDays(todayIST(), -100), cost: "1,40,000", making_charges: "12000",
    });
    assert.ok([200, 303].includes(res.status));
    const [piece] = listJewellery(app.db, { viewerMemberId: PRIYA });
    assert.equal(piece!.net_mg, 12_000);
    // 12 g × 13,200 × 22/24 = ₹1,45,200.
    assert.equal(piece!.value, rupees(1_45_200));
    const page = await (await app.get(`/portfolio/jewellery/${piece!.id}`)).text();
    assert.ok(page.includes("₹1,45,200"));
    const list = await (await app.get("/portfolio/jewellery")).text();
    assert.ok(list.includes("Jhumkas") && list.includes("₹13,200"));
  });

  test("a chit, a month worked out from its discount, and a win", async () => {
    await app.post("/ledgers/chits/new", {
      name: "Group 7", chit_value: "1,00,000", members_count: "20", start_month: "2026-01", commission_pct: "5",
    });
    const chit = listChits(app.db, { viewerMemberId: PRIYA })[0]!;
    await app.post(`/ledgers/chits/${chit.id}/month`, { month_no: "1", discount: "20000", paid: "4250", paid_on: "2026-01-05" });
    await app.post(`/ledgers/chits/${chit.id}/win`, { month_no: "2", bid_discount: "18000", prize_date: "2026-02-06" });
    const page = await (await app.get(`/ledgers/chits/${chit.id}`)).text();
    assert.ok(page.includes("₹750"), "the dividend, worked out");
    assert.ok(page.includes("₹82,000"), "the prize");
    assert.ok(/Costs [\d.]+% a year/.test(page));
  });

  test("a helper, an advance and a recovery", async () => {
    await app.post("/ledgers/help/new", { name: "Lakshmi", monthly_pay: "8000", pay_day: "7", started_on: "2026-01-10" });
    const h = listHelpers(app.db, { viewerMemberId: PRIYA })[0]!;
    await app.post(`/ledgers/help/${h.id}/entry`, { kind: "advance", amount: "4000", date: "2026-01-20" });
    await app.post(`/ledgers/help/${h.id}/entry`, { kind: "recovery", amount: "2000", date: "2026-02-07" });
    assert.equal(helperBalance(app.db, h).advanceOutstanding, rupees(2_000));
    const page = await (await app.get(`/ledgers/help/${h.id}`)).text();
    assert.ok(page.includes("Advance still out ₹2,000"));
  });

  test("gifts, summed by family and found by search", async () => {
    await app.post("/ledgers/gifts/new", { direction: "received", person: "Suresh", family: "Menon", date: "2019-05-12", amount: "5001" });
    await app.post("/ledgers/gifts/new", { direction: "given", person: "Lata", family: "Menon", date: "2026-01-20", item: "Gold coin" });
    assert.equal(listGifts(app.db, { viewerMemberId: PRIYA }).length, 2);
    const page = await (await app.get("/ledgers/gifts?q=menon")).text();
    assert.ok(page.includes("₹5,001") && page.includes("Gold coin"));
  });
});

describe("LEDGERS-1 · each register goes with its flag", () => {
  test("off, its pages answer 404 and the menu does not offer Ledgers", async () => {
    const db = freshDb();
    seedMember(db, PRIYA, "Priya");
    const app = await startTestApp(db, {
      memberId: PRIYA, config: { features: { chitFunds: false, domesticHelp: false, giftRegister: false } },
    });
    try {
      for (const path of ["/ledgers", "/ledgers/chits", "/ledgers/help", "/ledgers/gifts"]) {
        assert.equal((await app.get(path)).status, 404, path);
      }
      assert.ok(!(await (await app.get("/overview")).text()).includes('href="/ledgers"'));
    } finally {
      await app.close();
    }
  });
});
