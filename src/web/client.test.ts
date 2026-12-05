/**
 * The client script is a `String.raw` template, which means a stray backtick or
 * a `${` in a comment does not fail the build — it silently truncates or
 * interpolates the asset, and the browser gets a syntax error instead of the
 * app. It is also the only code in the project a test cannot import and call,
 * so these tests check the two things that have actually broken it.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { CLIENT_SCRIPT } from "./client.ts";
import { STYLESHEET } from "./styles.ts";
import { page } from "./layout.ts";
import { raw } from "../http/html.ts";

describe("S15 · the client script", () => {
  test("parses as JavaScript", () => {
    assert.doesNotThrow(() => new Function(CLIENT_SCRIPT));
  });

  test("carries no backtick or interpolation that would break the raw template", () => {
    assert.equal(CLIENT_SCRIPT.includes("`"), false, "a backtick would end the template early");
    assert.equal(CLIENT_SCRIPT.includes("${"), false, "an interpolation would be evaluated at build time");
  });

  test("R35 · stores nothing on the device", () => {
    for (const banned of ["sessionStorage", "indexedDB", "caches.open", "serviceWorker", "document.cookie"]) {
      assert.equal(CLIENT_SCRIPT.includes(banned), false, `${banned} is forbidden by R35`);
    }
  });

  /*
   * OFFLINE-1 amends R35 for exactly one thing: the Add form's write-only
   * queue (10 §3.7). localStorage may be touched in one place, under one key,
   * and nowhere else — a second use would be a read cache arriving by the
   * back door, which is what S10 forbids.
   */
  test("R35 as amended · localStorage is reached once, for the queue's one key", () => {
    assert.equal(
      (CLIENT_SCRIPT.match(/localStorage/g) ?? []).length, 1,
      "only outboxStore may reach localStorage",
    );
    assert.match(CLIENT_SCRIPT, /var store = window\.localStorage;/);
    const calls = CLIENT_SCRIPT.match(/(getItem|setItem|removeItem)\([^)]*\)/g) ?? [];
    assert.ok(calls.length > 0);
    for (const call of calls) {
      assert.match(call, /\(OUTBOX_STORAGE_KEY[,)]/, `${call} must use the queue's key`);
    }
    assert.match(CLIENT_SCRIPT, /var OUTBOX_STORAGE_KEY = "pathayam\.outbox\.v1";/);
  });

  test("R35.5 as amended · submitting sign-out purges the queue", () => {
    assert.match(CLIENT_SCRIPT, /pathname === "\/signout"\) outboxPurge\(\)/);
  });

  test("OFFLINE-1 · only a form that asks for it is queued, and only when unreachable", () => {
    assert.match(CLIENT_SCRIPT, /unreachable && form\.hasAttribute\("data-outbox"\)/);
    assert.match(CLIENT_SCRIPT, /addEventListener\("online"/);
  });

  test("B59 · a multipart form is left to submit natively so file bytes survive", () => {
    assert.match(CLIENT_SCRIPT, /multipart\/form-data/);
    assert.match(CLIENT_SCRIPT, /input\[type="file"\]/);
  });

  test("the button that was pressed decides where the form goes and what it says", () => {
    // Review's "No thanks" carries formaction="/rules/dismiss" and the Move
    // screen's suggestions carry name/value pairs. Posting form.action with
    // FormData(form) dropped both: "No thanks" confirmed the rule, and a
    // suggestion sent the select's default source instead of its own.
    assert.match(CLIENT_SCRIPT, /submitWithRetry\(form, event\.submitter\)/);
    assert.match(CLIENT_SCRIPT, /formData\.set\(submitter\.name, submitter\.value\)/);
    assert.match(CLIENT_SCRIPT, /submitter\.hasAttribute\("formaction"\)/);
  });

  /*
   * ISS-01 · The loan rate page's preview button is formmethod="get" inside
   * the POST form that records the change. The submit handler read only
   * form.method, so the preview was posted and recorded the rate change.
   */
  test("ISS-01 · a button that says formmethod=get is left to the browser", () => {
    const handler = CLIENT_SCRIPT.slice(CLIENT_SCRIPT.indexOf('document.addEventListener("submit"'));
    assert.match(handler, /submitter\.hasAttribute\("formmethod"\) \? submitter\.formMethod : form\.method/);
    const methodCheck = handler.indexOf('String(method).toLowerCase() !== "post") return;');
    assert.ok(methodCheck > 0, "the method check uses the pressed button's method");
    assert.ok(methodCheck < handler.indexOf("event.preventDefault();\n    submitWithRetry"),
      "the check comes before the post is taken over");
  });

  /*
   * UI-18 · Some posts answer with a page rather than a redirect: reconcile's
   * difference, a rule tried on history, a minted token or AI connection whose
   * secret is shown once, an undo that asks first. The script asked for JSON,
   * got that page, read it as an empty answer and refetched the form — so
   * "Check it" on Reconcile did nothing visible, and a minted token's secret
   * was never seen. A 2xx page is now swapped in as it came back.
   */
  test("UI-18 · a post answered with a page shows that page instead of refetching", () => {
    const submit = CLIENT_SCRIPT.slice(CLIENT_SCRIPT.indexOf("function submitWithRetry("));
    assert.match(submit, /response\.headers\.get\("Content-Type"\)/);
    assert.match(submit, /indexOf\("text\/html"\) !== -1/);
    assert.match(submit, /updatePage\([^;]*, markup\)/);
    assert.match(CLIENT_SCRIPT, /function updatePage\(url, message, kind, onFail, markup(, noticeUrl)?\)/);
    assert.match(CLIENT_SCRIPT, /rendered \? Promise\.resolve\(markup\)/);
  });

  test("B60 · a successful mutation updates in place rather than navigating", () => {
    // The two calls that threw away the scroll position, and the message.
    assert.equal(
      CLIENT_SCRIPT.includes("window.location.reload()"),
      true,
      "only popstate should reload",
    );
    assert.equal(
      (CLIENT_SCRIPT.match(/window\.location\.reload\(\)/g) ?? []).length,
      1,
      "the sole reload left is the popstate handler",
    );
    assert.match(CLIENT_SCRIPT, /function updatePage\(/);
    assert.match(CLIENT_SCRIPT, /window\.scrollTo\(x, y\)/);
  });
});

describe("S15 · the stylesheet", () => {
  test("is served whole — a stray backtick would truncate the template", () => {
    // A backtick in a CSS comment ends the template literal, and the failure
    // surfaces as a TypeScript syntax error a long way from the comment.
    assert.equal(STYLESHEET.includes("`"), false);
    assert.equal(STYLESHEET.includes("${"), false);
  });

  test("braces balance, so no rule was cut off mid-block", () => {
    const opens = (STYLESHEET.match(/\{/g) ?? []).length;
    const closes = (STYLESHEET.match(/\}/g) ?? []).length;
    assert.equal(opens, closes, "unbalanced braces mean a truncated stylesheet");
  });

  test("B62 · main fills its grid track rather than shrink-wrapping", () => {
    // The auto margin that centres the single-column layout must not survive
    // into the sidebar grid, where it makes main size to max-content instead.
    assert.match(STYLESHEET, /\.with-sidebar main \{[^}]*margin: 0;/);
  });
});

describe("B103 · the in-place swap must not strip the page chrome", () => {
  /*
   * Entering the demo posts a form from /signin, which renders bare — no
   * header, no sidebar, no bottom nav. The swap replaces the main element and
   * the two navs, and on a bare page there are no navs to replace, so the
   * budget grid arrived inside the sign-in shell with no navigation at all.
   *
   * The fix is a shell comparison before swapping. These tests pin the two
   * halves of it: that the guard exists, and that the shells really do differ
   * so the guard has something to catch.
   */

  test("the client compares shells and navigates instead of swapping", () => {
    assert.match(
      CLIENT_SCRIPT,
      /hadChrome\s*!==\s*wantsChrome/,
      "updatePage must fall back to a real navigation when the shell changes",
    );
    assert.match(
      CLIENT_SCRIPT,
      /wantsChrome\s*=\s*Boolean\(doc\.querySelector\(["']\.with-sidebar["']\)\)/,
      "the target shell has to be read from the fetched document, not the current one",
    );
  });

  test("a bare page and a full page really do have different shells", () => {
    // Without this difference the guard above would be dead code.
    const bare = page(
      { title: "Sign in", theme: "system", bare: true },
      raw("<p>hello</p>"),
    );
    const full = page({ title: "Budget", theme: "system" }, raw("<p>hello</p>"));

    assert.ok(!bare.includes('class="with-sidebar"'), "a bare page has no sidebar shell");
    assert.ok(!bare.includes('class="app-header"'), "a bare page has no header");
    assert.ok(full.includes('class="with-sidebar"'), "a full page has the sidebar shell");
    assert.ok(full.includes('class="app-header"'), "a full page has the header");
  });
});

/**
 * B119 · The theme lives on the html element, and the in-place swap replaced
 * main and the navigation and nothing else — so a toggle changed the stored
 * preference, re-rendered the page, and left the old theme on screen until the
 * next real navigation. It looked exactly like a button that does nothing.
 */
describe("B119 · a page swap carries the chrome with it", () => {
  test("the theme attribute is copied, and cleared when it should be", () => {
    assert.match(CLIENT_SCRIPT, /doc\.documentElement\.getAttribute\("data-theme"\)/);
    assert.match(CLIENT_SCRIPT, /removeAttribute\("data-theme"\)/,
      "absent means follow the system, so absence has to be copied too");
  });

  test("the header moves with the content", () => {
    assert.match(
      CLIENT_SCRIPT, /\[".sidebar", ".bottom-nav", ".app-header"\]/,
      "the header carries the theme icon and which budget you are looking at",
    );
  });
});
