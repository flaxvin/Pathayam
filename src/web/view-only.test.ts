/**
 * FAMILY-2 · A view-only member, through every route.
 *
 * Vani is Ravi's mother. She can see the household's net worth, its
 * investments and the family handbook; she is shown no budget, envelope or
 * transaction, and every change she tries is refused before any handler runs.
 * The sweeps read the route table out of app.ts, so a route added tomorrow is
 * swept too: closed to her unless src/auth/view-only.ts opens it.
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { freshDb, seedMember, startTestApp, testConfig, type TestApp } from "./harness.test-data.ts";
import { pathAvailable } from "../features.ts";
import type { Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { queryValue, execute } from "../db/db.ts";
import { createAccount, getAccount } from "../domain/accounts.ts";
import { createTransaction } from "../domain/transactions.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { HOUSEHOLD_BUDGET_ID } from "../domain/budgets.ts";
import { createAssetAccount, findOrCreateInstrument, recordPurchase } from "../domain/assets.ts";
import { units, price } from "../portfolio/holdings.ts";
import { createPolicy } from "../domain/insurance.ts";
import { setHandbookDetails, handbookNote } from "../domain/handbook.ts";
import { mintToken } from "../auth/tokens.ts";
import { createSession, getMember, inviteMember, setMemberRole, removeMember } from "../auth/sessions.ts";
import { viewOnlyMayRead, viewOnlyMayWrite } from "../auth/view-only.ts";

const here = dirname(fileURLToPath(import.meta.url));
const RAVI = "m-ravi";
const VANI = "m-vani";
const ravi: Actor = { memberId: RAVI, source: "ui" };
const ENVELOPE = "Quetzal Groceries";
const PAYEE = "Zanzibar Bakery";

const appSource = readFileSync(join(here, "..", "app.ts"), "utf8");
const routes = (method: "get" | "post") =>
  [...appSource.matchAll(new RegExp(`router\\.${method}\\("([^"]+)"`, "g"))].map((m) => m[1]!);

/** Answered before anybody is signed in, or only to a token: not a viewer's to be refused. */
const DOORS = /^\/(signin|healthz|privacy|terms|auth\/|oauth\/(register|token|revoke)$|\.well-known\/|demo\/enter$|mcp$)/;

function household() {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  seedMember(db, VANI, "Vani");
  const group = createGroup(db, ravi, "Living", "normal", HOUSEHOLD_BUDGET_ID);
  const food = createCategory(db, ravi, { groupId: group.id, name: ENVELOPE });
  const bank = createAccount(db, ravi, {
    name: "Household Bank", kind: "budget", subtype: "savings", openingBalance: rupees(50_000) as Paise,
  });
  const txn = createTransaction(db, ravi, {
    accountId: bank.id, amount: rupees(-1_234) as Paise, categoryId: food.id, payeeName: PAYEE,
  });
  const demat = createAssetAccount(db, ravi, { name: "Family Demat", subtype: "investment" });
  const inst = findOrCreateInstrument(db, ravi, { name: "Index Fund", kind: "mutual-fund", provider: "manual" });
  recordPurchase(db, ravi, { accountId: demat.id, instrumentId: inst.id, tradeDate: "2026-08-01", price: price(10), units: units(100) });
  const holding = queryValue<string>(db, `SELECT id FROM holdings WHERE account_id = ?`, demat.id)!;
  const policy = createPolicy(db, ravi, {
    insurer: "Fictional Life", kind: "term-life", premium: rupees(18_000) as Paise, frequency: "yearly", holderMemberId: RAVI,
  });
  setHandbookDetails(db, ravi, "account", bank.id, { nominee: "Vani", papersKept: "Passbook in the almirah" });
  setMemberRole(db, ravi, VANI, "viewer");
  return { db, ids: { bank: bank.id, txn: txn.id, food: food.id, demat: demat.id, holding, policy: policy.id, group: group.id } };
}

const fill = (route: string, ids: Record<string, string>): string =>
  route.replace(/:(\w+)/g, (_m, name: string) => {
    if (route.startsWith("/portfolio/")) return ids.holding!;
    if (route.startsWith("/accounts/") || route.startsWith("/handbook/account")) return ids.bank!;
    if (route.startsWith("/transaction/")) return ids.txn!;
    if (route.startsWith("/categories/")) return ids.food!;
    if (route.startsWith("/groups/")) return ids.group!;
    if (route.startsWith("/insurance/")) return ids.policy!;
    if (route.startsWith("/members/")) return RAVI;
    if (name === "month") return "2026-11";
    return "x";
  });

describe("FAMILY-2 · a view-only member, signed in", () => {
  let app: TestApp;
  let ids: Record<string, string>;

  before(async () => {
    const h = household();
    ids = h.ids;
    app = await startTestApp(h.db, { memberId: VANI });
  });
  after(async () => {
    assert.deepEqual(app.failures, [], "nothing 500ed");
    await app.close();
  });

  test("every POST route but her own sign-in and appearance is refused, and nothing changes", async () => {
    const events = () => queryValue<number>(app.db, `SELECT COUNT(*) FROM events`);
    const rows = () => queryValue<number>(app.db, `SELECT COUNT(*) FROM transactions`);
    const before = { events: events(), rows: rows() };
    let swept = 0;
    for (const route of routes("post")) {
      if (DOORS.test(route) || viewOnlyMayWrite(route)) continue;
      const path = fill(route, ids);
      const res = await app.post(path, { name: "Changed", amount: "1", email: "x@example.com", role: "member", note: "x" });
      // A module this instance does not serve answers 404 before anyone is asked.
      if (res.status === 404 && !pathAvailable(path, testConfig().features)) continue;
      assert.equal(res.status, 403, `${route} must refuse a viewer`);
      swept++;
    }
    assert.ok(swept > 100, "the sweep found the routes");
    assert.equal(events(), before.events, "no event was logged");
    assert.equal(rows(), before.rows);
    assert.equal(getMember(app.db, VANI)!.role, "viewer", "she cannot make herself a full member");
    assert.equal(handbookNote(app.db, VANI), "");
  });

  test("every GET route outside the wealth screens is refused", async () => {
    for (const route of routes("get")) {
      if (DOORS.test(route)) continue;
      const path = fill(route, ids);
      const res = await app.get(path);
      if (viewOnlyMayRead(path)) {
        assert.ok(res.status < 500 && res.status !== 403, `${route} is hers to read (${res.status})`);
      } else if (!(res.status === 404 && !pathAvailable(path, testConfig().features))) {
        assert.equal(res.status, 403, `${route} must be refused`);
        assert.ok(!(await res.text()).includes(PAYEE), `${route} names no payee`);
      }
    }
  });

  test("the front door is net worth, and the wealth screens show no budget", async () => {
    const home = await app.get("/");
    assert.equal(home.status, 303);
    assert.equal(home.headers.get("location"), "/net-worth");
    for (const path of ["/net-worth", "/portfolio", "/handbook", "/settings"]) {
      const res = await app.get(path);
      assert.equal(res.status, 200, path);
      const body = await res.text();
      assert.ok(!body.includes(ENVELOPE), `${path} names no envelope`);
      assert.ok(!body.includes(PAYEE), `${path} names no payee`);
      assert.ok(!body.includes('href="/add"'), `${path} offers no Add`);
      assert.ok(!body.includes('href="/review"'), `${path} offers no Review`);
      assert.ok(body.includes('href="/handbook"'), `${path} offers the handbook`);
    }
    const handbook = await (await app.get("/handbook")).text();
    assert.ok(handbook.includes("Household Bank"));
    assert.ok(handbook.includes("Passbook in the almirah"));
    assert.ok(!handbook.includes("Record nominee and papers"), "no edit links for a viewer");
    assert.ok(!handbook.includes('action="/handbook/note"'));
    const settings = await (await app.get("/settings")).text();
    assert.ok(settings.includes("View-only access"));
    assert.ok(!settings.includes('action="/members/invite"'));
  });

  test("PRIV-61 · jewellery, employer shares and Schedule FA are closed to her; a holding's page is not", async () => {
    // These were opened by accident: any one word under /portfolio was taken for a holding's id.
    for (const path of ["/portfolio/jewellery", "/portfolio/equity", "/portfolio/schedule-fa", "/portfolio/anything-new"]) {
      assert.equal(viewOnlyMayRead(path), false, path);
      const res = await app.get(path);
      assert.ok(res.status === 403 || (res.status === 404 && !pathAvailable(path, testConfig().features)), `${path} answered ${res.status}`);
    }
    assert.equal(viewOnlyMayRead(`/portfolio/${ids.holding}`), true);
    assert.equal((await app.get(`/portfolio/${ids.holding}`)).status, 200);
    const portfolio = await (await app.get("/portfolio")).text();
    assert.ok(!portfolio.includes('href="/portfolio/jewellery"'), "Portfolio does not link her to the jewellery register");
  });

  test("she can still change her theme and sign out", async () => {
    const res = await app.post("/settings/theme", { theme: "dark", return_to: "/net-worth" });
    assert.ok(res.status === 302 || res.status === 303, String(res.status));
    assert.equal(getMember(app.db, VANI)!.theme, "dark");
  });

  test("a token in her name reads nothing", async () => {
    // As if restored from a backup: setMemberRole revokes them, so put one back by hand.
    const minted = mintToken(app.db, { memberId: VANI, source: "ui" }, { name: "script", scope: "read" });
    const res = await fetch(app.baseUrl + "/net-worth", { headers: { Authorization: `Bearer ${minted.secret}` } });
    assert.equal(res.status, 403);
  });
});

describe("td 06-12 · a viewer's Settings, like a member's", () => {
  test("her devices are named the way members see them, and About links the terms and privacy policy", async () => {
    const h = household();
    const phone = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
    createSession(h.db, VANI, { userAgent: phone, ipHint: null, days: 30 });
    const app = await startTestApp(h.db, { memberId: VANI });
    try {
      const page = await (await app.get("/settings")).text();
      assert.ok(page.includes("View-only access"));
      assert.ok(page.includes("Chrome on Android"), "the device is named");
      assert.ok(!page.includes("Pixel 8"), "not the raw user-agent");
      assert.ok(page.includes('href="/terms"'), "Terms of service");
      assert.ok(page.includes('href="/privacy"'), "Privacy policy");
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });
});

describe("FAMILY-2 · making and unmaking a viewer", () => {
  test("a full member makes another view only, not themselves, and tokens end with it", async () => {
    const db = freshDb();
    seedMember(db, RAVI, "Ravi");
    seedMember(db, VANI, "Vani");
    const minted = mintToken(db, { memberId: VANI, source: "ui" }, { name: "hers", scope: "read-write" });
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      assert.equal((await app.post(`/members/${RAVI}/role`, { role: "viewer" })).status, 403);
      const res = await app.post(`/members/${VANI}/role`, { role: "viewer" });
      assert.equal(res.status, 303);
      assert.equal(getMember(db, VANI)!.role, "viewer");
      assert.ok(queryValue<string>(db, `SELECT revoked_at FROM api_tokens WHERE id = ?`, minted.token.id));
      const settings = await (await app.get("/settings")).text();
      assert.ok(settings.includes("View only"));
      assert.ok(settings.includes("Let them change things"));
      assert.equal((await app.post(`/members/${VANI}/role`, { role: "member" })).status, 303);
      assert.equal(getMember(db, VANI)!.role, "member");
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("the invite form can add somebody view only", async () => {
    const db = freshDb();
    seedMember(db, RAVI, "Ravi");
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      const page = await (await app.get("/settings")).text();
      assert.ok(page.includes('name="role"'));
      assert.equal((await app.post("/members/invite", { email: "amma@example.com", role: "viewer" })).status, 303);
      const amma = queryValue<string>(db, `SELECT role FROM members WHERE email = 'amma@example.com'`);
      assert.equal(amma, "viewer");
    } finally {
      await app.close();
    }
  });

  test("the household always keeps somebody who can change things", () => {
    const db = freshDb();
    seedMember(db, RAVI, "Ravi");
    seedMember(db, VANI, "Vani");
    setMemberRole(db, ravi, VANI, "viewer");
    assert.throws(() => setMemberRole(db, { memberId: VANI, source: "ui" }, RAVI, "viewer"), /Somebody has to be able to change things/);
    assert.throws(() => removeMember(db, { memberId: VANI, source: "ui" }, RAVI), /only member who can change things/);
    removeMember(db, ravi, VANI);
  });

  test("a viewer counts towards MAX_MEMBERS", () => {
    const db = freshDb();
    seedMember(db, RAVI, "Ravi");
    inviteMember(db, ravi, { email: "amma@example.com", role: "viewer" }, { maxMembers: 2 });
    assert.throws(
      () => inviteMember(db, ravi, { email: "appa@example.com", role: "viewer" }, { maxMembers: 2 }),
      /allows 2 members/,
    );
  });

  test("viewing as a viewer is read-only, whatever the write toggle says", async () => {
    const h = household();
    // Ravi views as Vani with writes on: the toggle cannot lend a viewer writes.
    execute(h.db, `UPDATE members SET role = 'member' WHERE id = ?`, RAVI);
    const app = await startTestApp(h.db, { memberId: RAVI });
    try {
      const sessionId = queryValue<string>(h.db, `SELECT id FROM sessions WHERE member_id = ?`, RAVI)!;
      execute(h.db, `UPDATE sessions SET impersonating_member_id = ?, impersonation_writes = 1,
                       impersonation_expires_at = '9999-12-31T00:00:00' WHERE id = ?`, VANI, sessionId);
      assert.equal((await app.post(`/handbook/account/${h.ids.bank}`, { nominee: "Somebody" })).status, 403);
      assert.equal(getAccount(h.db, h.ids.bank)!.nominee, "Vani");
      assert.equal((await app.get("/categories")).status, 403);
      assert.equal((await app.get("/handbook")).status, 200);
    } finally {
      await app.close();
    }
  });
});

describe("FAMILY-1 · the handbook routes, as a full member", () => {
  test("record an account's and a holding's nominee, and a note", async () => {
    const h = household();
    const app = await startTestApp(h.db, { memberId: RAVI });
    try {
      const form = await (await app.get(`/handbook/account/${h.ids.demat}`)).text();
      assert.ok(form.includes(`holding_nominee_${h.ids.holding}`));
      const res = await app.post(`/handbook/account/${h.ids.demat}`, {
        nominee: "Vani (100%)", papers_kept: "CAS in email", contact: "",
        [`holding_nominee_${h.ids.holding}`]: "Anu",
        holding_nominee_someone_elses: "ignored",
      });
      assert.equal(res.status, 303);
      assert.equal(getAccount(h.db, h.ids.demat)!.nominee, "Vani (100%)");
      assert.equal(queryValue<string>(h.db, `SELECT nominee FROM holdings WHERE id = ?`, h.ids.holding), "Anu");
      assert.equal((await app.post("/handbook/note", { note: "Call our CA first." })).status, 303);
      const page = await (await app.get("/handbook")).text();
      assert.ok(page.includes("Call our CA first."));
      assert.ok(page.includes("Vani (100%)"));
      assert.ok(page.includes("Record nominee and papers"));
      assert.ok(page.includes("data-print"), "it offers to print");
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("another member's private account is not found", async () => {
    const h = household();
    execute(h.db, `UPDATE members SET role = 'member' WHERE id = ?`, VANI);
    const secret = createAccount(h.db, { memberId: VANI, source: "ui" }, {
      name: "Vani's own FD", kind: "tracking", subtype: "fixed-deposit", holderMemberId: VANI, visibility: "private",
    });
    const app = await startTestApp(h.db, { memberId: RAVI });
    try {
      assert.equal((await app.get(`/handbook/account/${secret.id}`)).status, 404);
      assert.equal((await app.post(`/handbook/account/${secret.id}`, { nominee: "Ravi" })).status, 404);
      assert.equal(getAccount(h.db, secret.id)!.nominee ?? null, null);
      assert.ok(!(await (await app.get("/handbook")).text()).includes("Vani's own FD"));
    } finally {
      await app.close();
    }
  });
});
