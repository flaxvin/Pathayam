/**
 * The entire client-side script, served as one static asset.
 *
 * R35 governs everything here: **no user data touches the device**, with one
 * written exception. There is no sessionStorage, no IndexedDB, no Cache API,
 * and no service worker (R35.1 stands). State lives in module scope and dies
 * with the tab, which is resilience, not persistence (`08` §3.3).
 *
 * The exception is OFFLINE-1's write-only queue (`10` §3.7): an Add-form entry
 * that could not reach the server is kept in localStorage, under one key, until
 * the server confirms it. Nothing the server sends is ever stored, so there is
 * still no read cache to be stale (R35.2). Its decisions live in `outbox.ts`.
 *
 * What it does provide is R36's retry contract — the reason the server-only
 * policy is survivable on a phone with two bars.
 */

import { OUTBOX_LOGIC } from "./outbox.ts";

export const CLIENT_SCRIPT = String.raw`
(function () {
  "use strict";

  // --- R36.1: a stable key per logical operation, regenerated only on success.
  function newKey() {
    if (crypto && crypto.randomUUID) return crypto.randomUUID();
    return "k-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  }

  // ---------------------------------------------------------------------------
  // R36.5-R36.7 · Submit with bounded retry
  //
  // The user must see one of exactly three outcomes and never ambiguity:
  // saved, still trying, or failed with what they typed still on screen.
  // ---------------------------------------------------------------------------
  var RETRY_DELAYS = [1000, 3000, 7000, 9000]; // ~20s total, per 08 J21

  function setStatus(form, text, kind) {
    var el = form.querySelector("[data-status]");
    if (!el) {
      el = document.createElement("p");
      el.setAttribute("data-status", "");
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      form.appendChild(el);
    }
    el.textContent = text || "";
    el.className = kind ? "notice notice-" + kind : "faint";
    el.hidden = !text;
  }

  // ---------------------------------------------------------------------------
  // In-place page update
  //
  // Every mutation used to end in location.href or location.reload(), which
  // threw away the scroll position: nudge a category at the bottom of a long
  // Categories page and you were bounced to the top to find it. It also lost
  // the success message, because the redirect branch returned before the
  // status was ever shown.
  //
  // So instead of navigating, fetch the target, swap the contents of main, and
  // leave the viewport where it was. R35 is untouched — nothing is stored on
  // the device; this is one more request, not a cache.
  // ---------------------------------------------------------------------------

  function resolve(url) {
    var a = document.createElement("a");
    a.href = url;
    return a;
  }

  // Scroll follows the *path*, not the whole URL. Assigning on the budget grid
  // redirects to "/?month=2026-09" from "/", and a stricter comparison read
  // that as a page change and threw the user back to the top of the grid — the
  // exact thing this is here to prevent. A different path is a real navigation
  // and does belong at the top.
  function samePage(url) {
    return resolve(url).pathname === window.location.pathname;
  }

  // Capture enough to put the user back where they were typing. The value is
  // carried across only for the element that still has focus: if the swap
  // lands while they are part-way through the next amount, their keystrokes
  // must survive it.
  function rememberFocus() {
    var el = document.activeElement;
    var main = document.getElementById("main");
    if (!el || !el.id || !main || !main.contains(el)) return null;
    var editable = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
    return {
      id: el.id,
      value: editable ? el.value : null,
      start: editable && el.selectionStart !== undefined ? el.selectionStart : null,
      end: editable && el.selectionEnd !== undefined ? el.selectionEnd : null,
    };
  }

  function restoreFocus(memo) {
    if (!memo) return;
    var el = document.getElementById(memo.id);
    if (!el) return;
    if (memo.value !== null && el.value !== undefined) el.value = memo.value;
    try {
      el.focus({ preventScroll: true });
      if (memo.start !== null && el.setSelectionRange) el.setSelectionRange(memo.start, memo.end);
    } catch (e) {
      // A hidden or disabled control cannot take focus. Nothing to do.
    }
  }

  /*
   * B80 · Carry the open/closed state of every disclosure across a swap.
   *
   * Groups on the budget screen are details elements, and the budget is seven
   * screens on a phone, so collapsing the ones you are not working on is how
   * the screen becomes usable. Replacing the markup threw that away: collapse
   * two groups, assign a rupee, and everything sprang open again. A full page
   * navigation did the same, but nobody noticed then because the page also
   * jumped to the top — fixing the jump is what made this visible.
   *
   * Keyed on the summary's text rather than an id, because that is what the
   * household actually recognises, and it survives a group being reordered or
   * re-rendered. R35 is untouched: this lives for the length of one swap and is
   * never written anywhere.
   */
  function disclosureState(root) {
    var state = {};
    root.querySelectorAll("details").forEach(function (el) {
      var summary = el.querySelector("summary");
      var key = el.id || (summary ? summary.textContent.trim() : "");
      if (key) state[key] = el.open;
    });
    return state;
  }

  function restoreDisclosures(root, state) {
    if (!state) return;
    root.querySelectorAll("details").forEach(function (el) {
      var summary = el.querySelector("summary");
      var key = el.id || (summary ? summary.textContent.trim() : "");
      if (key && Object.prototype.hasOwnProperty.call(state, key)) el.open = state[key];
    });
  }

  function initialiseContent(root) {
    root.querySelectorAll('input[name="return_to"]').forEach(function (input) {
      if (!input.value) input.value = window.location.pathname + window.location.search;
    });
    root.querySelectorAll("[data-reveal]").forEach(applyReveal);
    revealPrintButtons(root);
    fitTables(root);
    queueStart();
  }

  // ---------------------------------------------------------------------------
  // MOBILE-1 · A table wider than the phone becomes a list of cards.
  //
  // A register of six columns squeezed into 358px wrapped every date onto three
  // lines and pushed the amount — the one column anybody came for — off the
  // right-hand edge, behind a sideways scroll. Each cell is labelled with its
  // column's heading, and only a table that does not fit is restacked, so a
  // two-column table of figures stays a table. Without this script the table
  // scrolls sideways as it always did. Nothing is stored (R35).
  // ---------------------------------------------------------------------------
  var phoneWidth = window.matchMedia ? window.matchMedia("(max-width: 639px)") : null;

  function labelTable(table) {
    if (table.hasAttribute("data-labelled")) return true;
    var head = table.tHead;
    if (!head || !head.rows.length) return false;
    var labels = [];
    Array.prototype.forEach.call(head.rows[head.rows.length - 1].cells, function (th) {
      var text = th.textContent.replace(/\s+/g, " ").trim();
      for (var i = 0; i < (th.colSpan || 1); i++) labels.push(text);
    });
    if (labels.length < 3) return false;
    Array.prototype.forEach.call(table.tBodies, function (body) {
      Array.prototype.forEach.call(body.rows, function (row) {
        var column = 0;
        Array.prototype.forEach.call(row.cells, function (cell) {
          if (!cell.hasAttribute("data-label")) cell.setAttribute("data-label", cell.colSpan > 1 ? "" : (labels[column] || ""));
          column += cell.colSpan || 1;
        });
      });
    });
    table.setAttribute("data-labelled", "");
    return true;
  }

  // A block-level table loses its semantics in some browsers, so the roles say
  // what the layout no longer does.
  function setTableRoles(table, on) {
    var set = function (el, role) { if (on) el.setAttribute("role", role); else el.removeAttribute("role"); };
    set(table, "table");
    table.querySelectorAll("tr").forEach(function (row) { set(row, "row"); });
    table.querySelectorAll("td").forEach(function (cell) { set(cell, "cell"); });
    table.querySelectorAll("th").forEach(function (cell) { set(cell, cell.closest("thead") ? "columnheader" : "rowheader"); });
    table.querySelectorAll("thead, tbody, tfoot").forEach(function (group) { set(group, "rowgroup"); });
  }

  function fitTables(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var tables = scope.querySelectorAll("main table:not([data-keep-table])");
    var phone = phoneWidth ? phoneWidth.matches : false;
    tables.forEach(function (table) {
      var was = table.classList.contains("table-stacked");
      if (was) table.classList.remove("table-stacked");
      if (!phone || !labelTable(table)) { if (was) setTableRoles(table, false); return; }
      var box = table.parentElement;
      var fits = !box || table.offsetWidth <= box.clientWidth + 1;
      if (!fits) { table.classList.add("table-stacked"); if (!was) setTableRoles(table, true); }
      else if (was) setTableRoles(table, false);
    });
  }

  var fitTimer = 0;
  window.addEventListener("resize", function () {
    window.clearTimeout(fitTimer);
    fitTimer = window.setTimeout(function () { fitTables(document); }, 150);
  });
  // A disclosure opened later lays its table out for the first time then.
  document.addEventListener("toggle", function (event) {
    if (event.target && event.target.open && event.target.querySelector) fitTables(event.target);
  }, true);

  // ---------------------------------------------------------------------------
  // PRINT-1 · The Print button
  //
  // Rendered hidden, so a page without this script has no button that does
  // nothing. Revealed here on load and after every swap (the swap brings a
  // fresh, hidden one), and handled by one delegated listener, because the
  // CSP allows no inline handler.
  // ---------------------------------------------------------------------------
  function revealPrintButtons(root) {
    root.querySelectorAll("[data-print]").forEach(function (button) {
      button.hidden = false;
    });
  }

  document.addEventListener("click", function (event) {
    var button = event.target.closest ? event.target.closest("[data-print]") : null;
    if (!button) return;
    event.preventDefault();
    window.print();
  });

  // A collapsed disclosure prints as its summary alone — the net worth lines
  // and the parcels sold vanish from the sheet. Open the ones that hold a
  // reading for the length of the print and put them back after; one that
  // holds a form is an action, and the stylesheet leaves it off the page.
  var openedForPrint = [];
  window.addEventListener("beforeprint", function () {
    document.querySelectorAll("main details:not([open])").forEach(function (el) {
      if (el.querySelector("form")) return;
      el.open = true;
      openedForPrint.push(el);
    });
  });
  window.addEventListener("afterprint", function () {
    openedForPrint.forEach(function (el) { el.open = false; });
    openedForPrint = [];
  });

  function showPageNotice(message, kind) {
    var main = document.getElementById("main");
    if (!main || !message) return;
    var el = document.createElement("div");
    el.className = "notice notice-" + (kind || "success");
    el.setAttribute("role", "status");
    el.textContent = message;
    main.insertBefore(el, main.firstChild);
  }

  // UI-18 · markup, when given, is a page a post already answered with: it is
  // shown as it came back, from the top, at the address the form was on.
  // td-UI-1 · noticeUrl is the same address with the message signed into it
  // by the server: a real navigation (a bare screen to a full one, or a swap
  // that failed) goes there, so the message survives the page load.
  function updatePage(url, message, kind, onFail, markup, noticeUrl) {
    var away = noticeUrl || url;
    var rendered = typeof markup === "string";
    var stayPut = !rendered && samePage(url);
    var link = resolve(url);
    var sameUrl = samePage(url) && link.search === window.location.search;
    var x = window.scrollX;
    var y = window.scrollY;

    var load = rendered ? Promise.resolve(markup) : fetch(url, { headers: { Accept: "text/html" }, credentials: "same-origin" })
      .then(function (response) {
        if (!response.ok) throw new Error("not ok");
        return response.text();
      });
    load
      .then(function (markup) {
        var doc = new DOMParser().parseFromString(markup, "text/html");
        var fresh = doc.getElementById("main");
        var current = document.getElementById("main");
        if (!fresh || !current) throw new Error("no main");

        /*
         * The sign-in, first-run and error screens render bare — no header, no
         * sidebar, no bottom nav — so their DOM has nothing to swap chrome
         * into. Swapping only the main element would drop the budget grid into the
         * bare shell and leave the page with no navigation at all, which is
         * exactly what entering the demo used to do: the form posts from
         * /signin, and everything after it arrived chrome-less.
         *
         * Shells differing means a real navigation, not a swap.
         */
        var hadChrome = Boolean(document.querySelector(".with-sidebar"));
        var wantsChrome = Boolean(doc.querySelector(".with-sidebar"));
        if (hadChrome !== wantsChrome) {
          window.location.href = away;
          return;
        }

        var memo = stayPut ? rememberFocus() : null;
        var disclosures = stayPut ? disclosureState(current) : null;
        current.innerHTML = fresh.innerHTML;
        restoreDisclosures(current, disclosures);

        /*
         * B119 · The theme lives on the html element, and a swap that never
         * touched it left the old theme on screen until the next real
         * navigation — so the toggle looked like it did nothing until you
         * pressed something else. The attribute is absent for "follow the
         * system", so absence has to be copied as carefully as presence.
         */
        var freshTheme = doc.documentElement.getAttribute("data-theme");
        if (freshTheme) document.documentElement.setAttribute("data-theme", freshTheme);
        else document.documentElement.removeAttribute("data-theme");

        // The navigation chrome carries the current-page marker, the review
        // badge, the theme icon and which budget you are looking at, so it has
        // to move with the content.
        [".sidebar", ".bottom-nav", ".app-header"].forEach(function (selector) {
          var freshNav = doc.querySelector(selector);
          var currentNav = document.querySelector(selector);
          if (freshNav && currentNav) currentNav.innerHTML = freshNav.innerHTML;
        });
        syncThemeToggle();

        if (doc.title) document.title = doc.title;
        // Keep the address bar truthful even when the scroll is held: a month
        // change has to survive a refresh or a bookmark.
        if (!sameUrl && window.history && window.history.replaceState) {
          if (stayPut) window.history.replaceState({}, "", url);
          else if (window.history.pushState) window.history.pushState({}, "", url);
        }

        initialiseContent(current);
        showPageNotice(message, kind);

        if (stayPut) {
          window.scrollTo(x, y);
          restoreFocus(memo);
        } else {
          window.scrollTo(0, 0);
        }
      })
      .catch(function () {
        // If anything about the swap fails, fall back to the plain navigation
        // rather than leaving a stale page on screen (R35.3).
        if (onFail) onFail();
        window.location.href = away;
      });
  }

  // ---------------------------------------------------------------------------
  // OFFLINE-1 · The write-only queue (10 §3.7)
  //
  // Only the Add form, and only when the network cannot be reached at all. A
  // server that answers — even with a 500 — is not "no signal", and R36's
  // retry above handles it as before.
  //
  // The member id on the body is who this page belongs to. Without it (the
  // sign-in screen, impersonation) the queue is left exactly as it is: not
  // sent, not shown, not claimed.
  // ---------------------------------------------------------------------------
  ${OUTBOX_LOGIC}

  function outboxMember() {
    return document.body ? document.body.getAttribute("data-member") || "" : "";
  }

  // Every read and write is guarded: private windows, blocked site data and
  // full quotas all throw, and the page has to work regardless. A null store
  // means "no queue on this device", and the form falls back to saying the
  // entry is still on screen, as it always did.
  function outboxStore() {
    try {
      var store = window.localStorage;
      if (!store) return null;
      store.getItem(OUTBOX_STORAGE_KEY);
      return store;
    } catch (e) {
      return null;
    }
  }

  function outboxLoad() {
    var store = outboxStore();
    if (!store) return [];
    try {
      return outboxParse(store.getItem(OUTBOX_STORAGE_KEY));
    } catch (e) {
      return [];
    }
  }

  function outboxSave(entries) {
    var store = outboxStore();
    if (!store) return false;
    try {
      if (entries.length === 0) store.removeItem(OUTBOX_STORAGE_KEY);
      else store.setItem(OUTBOX_STORAGE_KEY, outboxSerialise(entries));
      return true;
    } catch (e) {
      return false;
    }
  }

  // R35.5 as amended: signing out leaves nothing behind.
  function outboxPurge() {
    var store = outboxStore();
    if (!store) return;
    try { store.removeItem(OUTBOX_STORAGE_KEY); } catch (e) { /* nothing to purge */ }
  }

  function outboxPairs(form) {
    var pairs = [];
    new FormData(form).forEach(function (value, name) {
      if (typeof value === "string") pairs.push([name, value]);
    });
    return pairs;
  }

  // Keep a submit that could not reach the server. Returns false when there
  // is nowhere to keep it, so the caller can fall back to the old message.
  function outboxKeep(form, key) {
    var member = outboxMember();
    if (!member || !outboxStore()) return false;
    var entry = outboxEntry({
      id: form.dataset.outboxId || key,
      key: key,
      member: member,
      fields: outboxPairs(form),
      now: Date.now(),
    });
    return outboxSave(outboxPut(outboxLoad(), entry));
  }

  var outboxBusy = false;
  var outboxNote = "";

  // The banner sits outside main, so the in-place swap never removes it.
  function outboxBanner() {
    var banner = document.getElementById("outbox-banner");
    if (banner) return banner;
    banner = document.createElement("section");
    banner.id = "outbox-banner";
    banner.className = "notice notice-warning outbox-banner";
    banner.setAttribute("role", "status");
    banner.setAttribute("aria-live", "polite");
    banner.setAttribute("aria-label", "Entries waiting on this device");
    var anchor = document.querySelector(".with-sidebar") || document.getElementById("main");
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(banner, anchor);
    else document.body.insertBefore(banner, document.body.firstChild);
    return banner;
  }

  function outboxButton(label, onClick, quiet) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = quiet ? "button-quiet" : "button-primary";
    button.textContent = label;
    button.addEventListener("click", onClick);
    return button;
  }

  // Everything goes in through textContent: an entry is what somebody typed
  // and a refusal is what the server said, and neither is markup.
  function outboxRender() {
    if (!outboxMember()) return;
    var entries = outboxLoad();
    var existing = document.getElementById("outbox-banner");
    if (entries.length === 0) {
      if (existing) existing.parentNode.removeChild(existing);
      outboxNote = "";
      return;
    }
    var summary = outboxSummary(entries);
    var banner = outboxBanner();
    banner.textContent = "";

    var lead = document.createElement("p");
    lead.textContent = summary.text +
      (summary.waiting ? " They go when the connection is back." : "");
    banner.appendChild(lead);

    if (outboxNote) {
      var note = document.createElement("p");
      note.textContent = outboxNote;
      banner.appendChild(note);
    }

    if (summary.waiting) {
      var send = outboxButton(outboxBusy ? "Sending…" : "Send now", function () {
        outboxReplay(true);
      });
      send.disabled = outboxBusy;
      send.setAttribute("data-outbox-send", "");
      banner.appendChild(send);
    }

    var list = document.createElement("ul");
    list.className = "outbox-list";
    entries.forEach(function (entry) {
      var item = document.createElement("li");
      var what = document.createElement("strong");
      what.textContent = outboxDescribe(entry);
      item.appendChild(what);
      if (entry.state === "refused") {
        var why = document.createElement("span");
        why.textContent = " — " + entry.message;
        item.appendChild(why);
        var actions = document.createElement("span");
        actions.className = "outbox-actions";
        var open = document.createElement("a");
        open.href = "/add#outbox=" + encodeURIComponent(entry.id);
        open.textContent = "Open in the Add form";
        actions.appendChild(open);
        actions.appendChild(outboxButton("Discard", function () {
          if (!window.confirm("Discard this entry? It has not been saved anywhere else.")) return;
          outboxSave(outboxRemove(outboxLoad(), entry.id));
          outboxRender();
        }, true));
        item.appendChild(actions);
      } else {
        var waiting = document.createElement("span");
        waiting.className = "faint";
        waiting.textContent = " — waiting";
        item.appendChild(waiting);
      }
      list.appendChild(item);
    });
    banner.appendChild(list);
  }

  // Send what is waiting, one at a time, oldest first, each with the key it
  // was first sent with. One round at a time per tab; two tabs racing is
  // harmless, because the server answers the second with the first's result.
  function outboxReplay(asked) {
    if (outboxBusy || !outboxMember() || !window.fetch) return;
    var queue = outboxSendable(outboxLoad());
    if (queue.length === 0) return;
    outboxBusy = true;
    outboxNote = asked ? "" : outboxNote;
    outboxRender();
    var sent = 0;

    function done(note) {
      outboxBusy = false;
      outboxNote = note;
      outboxRender();
      if (sent > 0) {
        showPageNotice(
          sent === 1
            ? "The entry that was waiting on this device has been saved."
            : sent + " entries that were waiting on this device have been saved.",
          "success",
        );
      }
    }

    function next(i) {
      if (i >= queue.length) return done("");
      var entry = queue[i];
      fetch(entry.path, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": entry.key,
          "Accept": "application/json",
        },
        body: new URLSearchParams(entry.fields),
        credentials: "same-origin",
      })
        .then(function (response) {
          var isJson = (response.headers.get("Content-Type") || "").indexOf("application/json") >= 0;
          var read = isJson ? response.json().catch(function () { return {}; }) : Promise.resolve(null);
          return read.then(function (payload) {
            var result = outboxAfterResponse(outboxLoad(), entry.id, {
              status: response.status,
              json: isJson,
              error: payload && payload.error,
            });
            outboxSave(result.entries);
            if (result.outcome === "sent") sent++;
            if (result.outcome === "signin") {
              return done("Your session has ended. Sign in again and they will be sent.");
            }
            if (result.outcome === "later") {
              return done("The server didn't take them just now. They will be tried again.");
            }
            next(i + 1);
          });
        })
        .catch(function () {
          done(asked ? "Still no connection. They are safe on this device." : "");
        });
    }

    next(0);
  }

  function outboxStart() {
    var member = outboxMember();
    if (!member || !outboxStore()) return;
    var claim = outboxClaim(outboxLoad(), member);
    var entries = outboxAge(claim.entries, Date.now());
    outboxSave(entries);
    if (claim.dropped > 0) {
      showPageNotice(
        (claim.dropped === 1 ? "An entry" : claim.dropped + " entries") +
          " left unsent on this device by someone else " +
          (claim.dropped === 1 ? "was" : "were") +
          " discarded when you signed in. Nothing of theirs was saved.",
        "warning",
      );
    }
    outboxOpenFromHash();
    outboxRender();
    outboxReplay(false);
    // A connection can come back without the browser ever saying it was gone.
    // Only on a page that belongs to somebody, and only while it is visible.
    window.setInterval(function () {
      if (!document.hidden) outboxReplay(false);
    }, 30000);
  }

  // "Open in the Add form": put a kept entry back into the form it came from.
  // It stays in the queue until this form saves it, so leaving the page
  // without saving loses nothing.
  function outboxOpenFromHash() {
    var match = /^#outbox=(.+)$/.exec(window.location.hash || "");
    if (!match) return;
    var form = document.querySelector("form[data-outbox]");
    if (!form) return;
    var id = decodeURIComponent(match[1]);
    var entry = outboxLoad().filter(function (e) { return e.id === id; })[0];
    if (!entry) return;
    form.reset();
    entry.fields.forEach(function (pair) {
      var control = form.elements.namedItem(pair[0]);
      if (!control) return;
      if (control.type === "checkbox") control.checked = control.value === pair[1];
      else control.value = pair[1];
      var details = control.closest ? control.closest("details") : null;
      if (details && pair[1] !== "" && control.type !== "hidden") details.open = true;
    });
    syncCategoryRequirement();
    form.dataset.outboxId = entry.id;
    // A fresh key: the server has refused or never seen this one, and what is
    // about to be sent may differ from what that key was first used for.
    form.dataset.idempotencyKey = "";
    setStatus(
      form,
      "This is the entry that was waiting on this device" +
        (entry.message ? ": " + entry.message : ".") +
        " Correct it and save, or go back to leave it where it was.",
      "warning",
    );
  }

  window.addEventListener("online", function () { outboxReplay(false); });
  window.addEventListener("hashchange", outboxOpenFromHash);

  // The swapped-in URL is a real history entry, so Back has to fetch it again.
  window.addEventListener("popstate", function () {
    window.location.reload();
  });

  function submitWithRetry(form, submitter) {
    /*
     * The pressed button decides where the form goes and what it adds: Review's
     * "No thanks" carries formaction="/rules/dismiss", and the Move screen's
     * suggestions each name their source. Posting form.action with only the
     * form's own fields confirmed a rule the household had just declined.
     */
    if (submitter && submitter.form !== form) submitter = null;
    var action = submitter && submitter.hasAttribute("formaction") ? submitter.formAction : form.action;
    var submitButton = submitter || form.querySelector('button[type="submit"], button:not([type])');
    var originalLabel = submitButton ? submitButton.textContent : null;
    var key = form.dataset.idempotencyKey || newKey();
    form.dataset.idempotencyKey = key;

    var attempt = 0;

    function finish(message, kind) {
      if (submitButton) {
        submitButton.disabled = false;
        submitButton.textContent = originalLabel;
      }
      setStatus(form, message, kind);
    }

    function tryOnce() {
      if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = "Saving…";
      }
      setStatus(form, attempt === 0 ? "Saving…" : "Still trying…", null);

      var formData = new FormData(form);
      // Set by hand rather than FormData(form, submitter), which older Safari
      // does not take. Set, not appended: a suggestion button shares its name
      // with the select below it, and the button pressed is the answer.
      if (submitter && submitter.name) formData.set(submitter.name, submitter.value);
      var body = new URLSearchParams(formData);

      fetch(action, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": key,
          "Accept": "application/json",
        },
        body: body,
        credentials: "same-origin",
      })
        .then(function (response) {
          // R36.6: retry only on 5xx, 408 and 429. A 4xx is the server telling
          // us something real, and repeating it will not help.
          if (response.status >= 500 || response.status === 408 || response.status === 429) {
            throw new Error("retryable");
          }
          if (response.status === 409) {
            // The first attempt is still in flight. Wait and ask again rather
            // than reporting a failure that may not have happened.
            throw new Error("retryable");
          }
          /*
           * UI-18 · A page, not an answer: Reconcile's difference, a rule tried
           * on history, a token's secret shown once. Reading it as an empty
           * answer refetched the form and the result was never seen.
           */
          var type = response.headers.get("Content-Type") || "";
          if (response.ok && type.indexOf("text/html") !== -1) {
            return response.text().then(function (markup) {
              form.dataset.idempotencyKey = "";
              finish("", null);
              updatePage(window.location.pathname + window.location.search, null, null, null, markup);
            });
          }
          return response
            .json()
            .catch(function () {
              return {};
            })
            .then(function (payload) {
              if (!response.ok) {
                finish(payload.error || "That could not be saved.", "error");
                // A refusal that names the page with the way forward links to it.
                if (payload.link && typeof payload.link.href === "string" && payload.link.href.charAt(0) === "/") {
                  var statusEl = form.querySelector("[data-status]");
                  if (statusEl) {
                    var way = document.createElement("a");
                    way.href = payload.link.href;
                    way.textContent = payload.link.label || "Open it";
                    statusEl.appendChild(document.createTextNode(" "));
                    statusEl.appendChild(way);
                  }
                }
                return;
              }
              form.dataset.idempotencyKey = "";
              // A kept entry reopened here has now really been saved.
              if (form.dataset.outboxId) {
                outboxSave(outboxRemove(outboxLoad(), form.dataset.outboxId));
                form.dataset.outboxId = "";
                outboxRender();
              }
              if (payload.redirect) {
                // Clear the form's own status first — the message is about to
                // be shown against the refreshed page instead.
                finish("", null);
                // td-UI-6 · A redirect that already carries its notice (an
                // edit's "Saved.", a delete's "Deleted. You can restore it…")
                // shows it on the page it fetches; adding "Saved." here put
                // two notices on screen, the first one wrong after a delete.
                var carriesNotice = /[?&]notice=/.test(payload.redirect);
                updatePage(payload.redirect, payload.message || (carriesNotice ? null : "Saved."), "success", null, undefined, payload.location);
                return;
              }
              finish(payload.message || "Saved.", "success");
              if (form.dataset.reloadOnSuccess !== "false") {
                updatePage(window.location.pathname + window.location.search, null, null);
              }
            });
        })
        .catch(function (err) {
          /*
           * OFFLINE-1 · fetch itself rejected, so nothing answered at all — no
           * signal, not a broken server. On the Add form that is the moment to
           * keep the entry on the device rather than spin for twenty seconds
           * at a shop counter. The key goes with it, so if this attempt did in
           * fact land, the replay is answered with it instead of repeating it.
           */
          var unreachable = !(err && err.message === "retryable");
          if (unreachable && form.hasAttribute("data-outbox") && outboxKeep(form, key)) {
            form.dataset.idempotencyKey = "";
            form.dataset.outboxId = "";
            form.reset();
            syncCategoryRequirement();
            finish(
              "No connection, so this is saved on this device for now. It will be sent " +
                "when the connection is back — you can carry on entering.",
              "warning"
            );
            outboxRender();
            return;
          }
          attempt++;
          if (attempt <= RETRY_DELAYS.length) {
            setStatus(form, "Still trying… (attempt " + (attempt + 1) + ")", null);
            setTimeout(tryOnce, RETRY_DELAYS[attempt - 1]);
            return;
          }
          // 08 §12: name the cause and the next step, and distinguish the two
          // failures that look alike. The typed input stays exactly where it is.
          finish(
            navigator.onLine
              ? "The server didn't answer. Your entry is still here — try again?"
              : "You appear to be offline. Your entry is still here — try again when you have signal.",
            "error"
          );
        });
    }

    tryOnce();
  }

  document.addEventListener("submit", function (event) {
    var form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    // UI-PASS · A form that asks first says so in data-confirm. The CSP refuses
    // inline handlers, so the old onsubmit="return confirm(...)" never ran and
    // Delete and Merge went through without asking.
    if (form.dataset.confirm && !window.confirm(form.dataset.confirm)) {
      event.preventDefault();
      return;
    }
    /*
     * ISS-01 · The pressed button can change the method: the loan rate page's
     * "Work out what it does" is formmethod="get" inside the form that records
     * the change. Reading only form.method posted it, and the preview recorded
     * the rate change. A button that says GET goes the browser's own way.
     */
    var submitter = event.submitter && event.submitter.form === form ? event.submitter : null;
    var method = submitter && submitter.hasAttribute("formmethod") ? submitter.formMethod : form.method;
    if (String(method).toLowerCase() !== "post") return;
    // R35.5 as amended: signing out leaves no queued entry behind, whether or
    // not the sign-out itself goes through the retry below.
    if (resolve(form.action).pathname === "/signout") outboxPurge();
    if (form.dataset.noRetry === "true") return;
    if (!window.fetch) return; // Plain form post still works without JS.
    // A file upload cannot be sent as URL-encoded — serialising a FormData with
    // a File through URLSearchParams turns the file into the string
    // "[object File]" and its bytes are lost. Let multipart forms (statement
    // PDFs, CSV files, receipts) submit natively; the browser follows the
    // server's redirect to the result page.
    if (
      form.enctype === "multipart/form-data" ||
      form.querySelector('input[type="file"]')
    ) {
      return;
    }
    event.preventDefault();
    submitWithRetry(form, event.submitter);
  });

  /*
   * UIQ-4 · On "system" the page carries no data-theme and the server, which
   * cannot see the device, offers dark. On a phone already in dark mode that
   * press stored "dark" and changed nothing. The device knows; ask it.
   */
  function deviceShowsDark() {
    var forced = document.documentElement.getAttribute("data-theme");
    if (forced) return forced === "dark";
    return Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  }
  function syncThemeToggle() {
    if (document.documentElement.getAttribute("data-theme")) return;
    var form = document.querySelector("form[action='/settings/theme']");
    if (!form || !deviceShowsDark()) return;
    var input = form.querySelector("input[name='theme']");
    var button = form.querySelector("button");
    if (input) input.value = "light";
    if (button) {
      button.setAttribute("aria-label", "Switch to light theme");
      button.setAttribute("title", "Switch to light theme");
      button.textContent = "\u2600";
    }
  }
  syncThemeToggle();

  // Carry the current URL into the theme toggle so it returns you here (R39.5).
  document.querySelectorAll('input[name="return_to"]').forEach(function (input) {
    if (!input.value) input.value = window.location.pathname + window.location.search;
  });

  // ---------------------------------------------------------------------------
  // Inline assign (F3.8) — commit on blur or Enter, revert on Escape
  // ---------------------------------------------------------------------------
  // B51: reveal/hide a target element when a control changes, declaratively.
  // The CSP forbids inline onchange handlers (script-src self), so a control
  // that carried its logic in an onchange attribute silently did nothing. A
  // control marks itself with data-reveal set to a target element id and,
  // optionally, data-reveal-when set to a string (and data-reveal-prefix to
  // match a prefix rather than the whole value). The target shows when the
  // control value matches. Runs once on load and on every change.
  function applyReveal(control) {
    if (!control || !control.dataset || control.dataset.reveal === undefined) return;
    var target = document.getElementById(control.dataset.reveal);
    if (!target) return;
    var when = control.dataset.revealWhen;
    var value = control.value || "";
    var show = when === undefined
      ? Boolean(value)
      : control.dataset.revealPrefix !== undefined
        ? value.indexOf(when) === 0
        : value === when;
    target.style.display = show ? "" : "none";
  }
  document.addEventListener("change", function (event) {
    applyReveal(event.target);
  });
  document.querySelectorAll("[data-reveal]").forEach(applyReveal);
  revealPrintButtons(document);
  fitTables(document);

  document.addEventListener("focusin", function (event) {
    var input = event.target;
    if (input && input.dataset && input.dataset.assignInput !== undefined) {
      input.dataset.originalValue = input.value;
      input.select();
    }
  });

  document.addEventListener("keydown", function (event) {
    var input = event.target;
    if (!input || !input.dataset || input.dataset.assignInput === undefined) return;
    if (event.key === "Escape") {
      input.value = input.dataset.originalValue || "";
      input.blur();
    }
  });

  document.addEventListener("focusout", function (event) {
    var input = event.target;
    if (!input || !input.dataset || input.dataset.assignInput === undefined) return;
    if (input.value === input.dataset.originalValue) return;
    var form = input.closest("form");
    if (form) form.requestSubmit();
  });

  // ---------------------------------------------------------------------------
  // B99 · An expense names its envelope; income does not have to
  //
  // The add form carries both the direction and the category, so the
  // requirement has to follow the dropdown rather than being fixed in the
  // markup. The server enforces it regardless — this only means the household
  // is told before submitting rather than after.
  //
  // This used to disable the envelope while a split was being typed, because
  // under the old form the box above the lines genuinely meant nothing once
  // they were in use. It means something now: it is the *first line*, and it
  // takes whatever the others leave. Disabling it was therefore not a display
  // choice but a silent data loss — a disabled select is not submitted, so a
  // ₹5,000 expense with ₹1,200 on the second line arrived with the first
  // envelope missing and filed the whole ₹5,000 into the second.
  // ---------------------------------------------------------------------------
  function syncOneCategory(category) {
    var form = category.form;

    /*
     * Direction lives on the add-transaction form; a schedule form may have
     * one too. Without either, treat it as money out, which is the case that
     * requires an envelope.
     */
    var direction = form ? form.querySelector('[name="direction"]') : null;
    var isExpense = !direction || direction.value !== "in";

    // Required whether or not it is split: the first line holds the remainder,
    // and an expense cannot leave that part uncategorised.
    category.required = isExpense && category.hasAttribute("data-requires-category");

    var blank = category.querySelector('option[value=""]');
    if (blank) {
      blank.textContent = isExpense
        ? "Choose where it came from…"
        : "No category needed — it lands in Ready to Assign";
    }
  }

  function syncCategoryRequirement() {
    var boxes = document.querySelectorAll("[data-requires-category], [data-split-aware]");
    for (var i = 0; i < boxes.length; i++) syncOneCategory(boxes[i]);
  }

  document.addEventListener("change", function (event) {
    if (event.target && event.target.id === "direction") syncCategoryRequirement();
  });
  syncCategoryRequirement();

  // ---------------------------------------------------------------------------
  // F7.3 · The weekday pair belongs to one recurrence
  //
  // "Which weekday" means nothing next to "Quarterly", so it is hidden unless
  // the recurrence beside it is the weekday one. Hidden rather than removed:
  // a removed field loses what was chosen the moment somebody switches away and
  // back, and the server clears the pair anyway when the recurrence is
  // something else, so nothing stale can survive a save.
  //
  // Scoped to one form. The schedules screen carries an edit form per schedule,
  // and a page-wide query would let one schedule's recurrence hide another's
  // weekday fields.
  // ---------------------------------------------------------------------------
  function syncWeekdayFields(select) {
    var form = select.form;
    if (!form) return;
    var fields = form.querySelector("[data-weekday-fields]");
    if (!fields) return;
    if (select.value === "monthly-nth-weekday") fields.removeAttribute("hidden");
    else fields.setAttribute("hidden", "");
  }

  function syncAllWeekdayFields() {
    var selects = document.querySelectorAll("[data-recurrence]");
    for (var i = 0; i < selects.length; i++) syncWeekdayFields(selects[i]);
  }

  document.addEventListener("change", function (event) {
    if (event.target && event.target.hasAttribute
        && event.target.hasAttribute("data-recurrence")) {
      syncWeekdayFields(event.target);
    }
  });
  syncAllWeekdayFields();

  // ---------------------------------------------------------------------------
  // B87 · Filter the budget grid
  //
  // Thirty-four categories is seven screens on a phone. Typing filters to what
  // matches; the toggle narrows to what is short of its target or overspent.
  // A group with nothing left in it hides itself, so the result reads as a
  // short list rather than a page of empty headings.
  //
  // Runs on the client because a round trip per keystroke would be worse than
  // scrolling, and stores nothing: it is a lens over the page, and it is gone
  // the moment the page is.
  // ---------------------------------------------------------------------------
  function applyBudgetFilter() {
    var box = document.querySelector("[data-budget-filter]");
    var onlyNeedy = document.querySelector("[data-budget-underfunded]");
    if (!box && !onlyNeedy) return;

    var term = box ? box.value.trim().toLowerCase() : "";
    var needyOnly = onlyNeedy ? onlyNeedy.checked : false;
    var shown = 0;
    var total = 0;

    document.querySelectorAll(".category-row").forEach(function (row) {
      total++;
      var name = (row.getAttribute("data-category-name") || "").toLowerCase();
      var matches = !term || name.indexOf(term) >= 0;
      var needy = row.hasAttribute("data-needs-money");
      var visible = matches && (!needyOnly || needy);
      row.hidden = !visible;
      if (visible) shown++;
    });

    // A group whose every row is hidden is noise; open the ones that survive so
    // a match inside a collapsed group is not filtered into invisibility.
    var filtering = Boolean(term) || needyOnly;
    document.querySelectorAll("details.category-group").forEach(function (group) {
      var any = false;
      group.querySelectorAll(".category-row").forEach(function (row) {
        if (!row.hidden) any = true;
      });
      group.hidden = filtering && !any;
      if (filtering && any) group.open = true;
    });

    var count = document.querySelector("[data-budget-filter-count]");
    if (count) {
      count.hidden = !filtering;
      count.textContent = shown === 0
        ? "Nothing matches."
        : "Showing " + shown + " of " + total + ".";
    }
  }

  document.addEventListener("input", function (event) {
    if (event.target && event.target.hasAttribute && event.target.hasAttribute("data-budget-filter")) {
      applyBudgetFilter();
    }
  });
  document.addEventListener("change", function (event) {
    if (event.target && event.target.hasAttribute && event.target.hasAttribute("data-budget-underfunded")) {
      applyBudgetFilter();
    }
  });

  // ---------------------------------------------------------------------------
  // B82 · A payee remembers where its money goes
  //
  // payeeStats already knows the category a payee's spending usually lands in,
  // and the add form already received it — it simply never used it. Picking a
  // known payee now fills the category in.
  //
  // Two rules keep it a convenience rather than a surprise: it only ever fills
  // a category that is still unset, so a deliberate choice is never overridden,
  // and it says what it did, because a field that changes by itself with no
  // explanation is worse than one that stays empty.
  // ---------------------------------------------------------------------------
  function applyUsualCategory() {
    var payee = document.getElementById("payee");
    // The envelope is the first of the split lines; category_id is its old name.
    var category = document.getElementById("category_id") || document.getElementById("split_category_0");
    if (!payee || !category || category.value !== "") return;

    var list = document.getElementById("payee-options");
    if (!list) return;
    var typed = payee.value.trim().toLowerCase();
    if (!typed) return;

    var match = null;
    list.querySelectorAll("option").forEach(function (option) {
      if (option.value.trim().toLowerCase() === typed) match = option;
    });
    if (!match) return;

    var usual = match.getAttribute("data-category");
    if (!usual) return;
    // The category may be hidden or gone; only select one that is really there.
    var option = category.querySelector('option[value="' + usual + '"]');
    if (!option) return;

    category.value = usual;
    var hint = document.querySelector("[data-category-hint]");
    if (hint) {
      hint.textContent =
        "Filled in from where " + match.value + " usually goes. Change it if this one is different.";
    }
  }

  document.addEventListener("change", function (event) {
    if (event.target && event.target.id === "payee") applyUsualCategory();
  });
  document.addEventListener("blur", function (event) {
    if (event.target && event.target.id === "payee") applyUsualCategory();
  }, true);

  // ---------------------------------------------------------------------------
  // F29 · Command palette
  //
  // F29.5: never the only route to any action — everything here is also
  // reachable by navigation.
  // ---------------------------------------------------------------------------
  var palette = null;

  function buildPalette() {
    var dialog = document.createElement("dialog");
    dialog.id = "command-palette";
    dialog.innerHTML =
      '<form method="dialog"><label for="palette-input">Go to, do, or find</label>' +
      '<input id="palette-input" type="search" autocomplete="off" placeholder="Type a screen, an action, or a search term">' +
      '</form><ul class="explain-list" id="palette-results"></ul>';
    document.body.appendChild(dialog);
    return dialog;
  }

  // F29: every screen and action. A 'feature' marks a command that belongs to
  // a module; F28.2 hides it when that module is off, so a disabled module
  // never appears in the palette any more than in the navigation.
  var ALL_COMMANDS = [
    { label: "Go to Budget", href: "/", group: "Go to" },
    { label: "Go to Accounts", href: "/accounts", group: "Go to" },
    { label: "Go to Cards", href: "/cards", group: "Go to" },
    { label: "Go to Review", href: "/review", group: "Go to" },
    { label: "Go to Overview", href: "/overview", group: "Go to" },
    { label: "Go to Reports", href: "/reports", group: "Go to", feature: "reports" },
    { label: "Go to Query", href: "/query", group: "Go to", feature: "reports" },
    { label: "Go to Schedules", href: "/schedules", group: "Go to", feature: "schedules" },
    { label: "Go to Forecast", href: "/forecast", group: "Go to", feature: "schedules" },
    { label: "Go to Goals", href: "/goals", group: "Go to", feature: "goals" },
    { label: "Go to Loans", href: "/loans", group: "Go to", feature: "loans" },
    { label: "Go to Portfolio", href: "/portfolio", group: "Go to", feature: "assets" },
    { label: "Go to Net worth", href: "/net-worth", group: "Go to", feature: "assets" },
    { label: "Go to Family handbook", href: "/handbook", group: "Go to" },
    { label: "Go to Allocation", href: "/portfolio/allocation", group: "Go to", feature: "assets" },
    { label: "Go to Lending in the family", href: "/family", group: "Go to", feature: "familyLoans" },
    { label: "Go to Payees", href: "/payees", group: "Go to" },
    { label: "Go to Rules", href: "/rules", group: "Go to", feature: "rules" },
    { label: "Go to Import", href: "/import", group: "Go to", feature: "import" },
    { label: "Go to Month close", href: "/months", group: "Go to" },
    { label: "Go to Activity", href: "/activity", group: "Go to" },
    { label: "Go to Health", href: "/health", group: "Go to" },
    { label: "Go to Settings", href: "/settings", group: "Go to" },
    { label: "Add a transaction", href: "/add", group: "Do", shortcut: "A" },
    { label: "Move money between categories", href: "/move", group: "Do" },
    { label: "Auto-assign this month", href: "/auto-assign", group: "Do" },
    { label: "Reconcile an account", href: "/accounts", group: "Do" },
    { label: "Import a CAS", href: "/portfolio/cas", group: "Do", feature: "assets" },
    { label: "Prepayment calculator", href: "/loans/what-if", group: "Do", feature: "loans" },
    // A write, so it names a form action to post rather than an href to
    // follow (SECURITY-OPS-3).
    { label: "Toggle theme", action: "/settings/theme-toggle", group: "Do" },
  ];

  function enabledFeatures() {
    var attr = (document.body.getAttribute("data-features") || "").split(" ");
    var set = {};
    attr.forEach(function (f) { if (f) set[f] = true; });
    return set;
  }

  var COMMANDS = (function () {
    var features = enabledFeatures();
    return ALL_COMMANDS.filter(function (c) { return !c.feature || features[c.feature]; });
  })();

  function renderResults(query) {
    var results = document.getElementById("palette-results");
    if (!results) return;
    var q = query.trim().toLowerCase();
    var matches = COMMANDS.filter(function (c) {
      return !q || c.label.toLowerCase().indexOf(q) >= 0;
    }).slice(0, 8);

    results.innerHTML = "";
    matches.forEach(function (c) {
      var li = document.createElement("li");
      var a = document.createElement("a");
      a.href = c.href || c.action;
      a.textContent = c.label;
      if (c.action) {
        a.setAttribute("data-post", "");
        a.addEventListener("click", function (event) {
          event.preventDefault();
          runCommand(a);
        });
      }
      li.appendChild(a);
      var group = document.createElement("span");
      group.className = "chip";
      group.style.marginLeft = ".5rem";
      group.textContent = c.group;
      li.appendChild(group);
      results.appendChild(li);
    });

    if (q) {
      var li = document.createElement("li");
      var a = document.createElement("a");
      a.href = "/search?q=" + encodeURIComponent(query);
      a.textContent = 'Search transactions for "' + query + '"';
      li.appendChild(a);
      results.appendChild(li);
    }
  }

  // A command that changes something is a form post, not a link: no GET
  // writes, and the server's origin check only guards a POST. It comes back
  // to this page through return_to, which the server keeps same-site.
  function runCommand(link) {
    var href = link.getAttribute("href");
    if (!link.hasAttribute("data-post")) {
      window.location.href = href;
      return;
    }
    var form = document.createElement("form");
    form.method = "post";
    form.action = href;
    var back = document.createElement("input");
    back.type = "hidden";
    back.name = "return_to";
    back.value = window.location.pathname + window.location.search;
    form.appendChild(back);
    var seen = document.createElement("input");
    seen.type = "hidden";
    seen.name = "seen";
    seen.value = deviceShowsDark() ? "dark" : "light";
    form.appendChild(seen);
    document.body.appendChild(form);
    form.submit();
  }

  function openPalette() {
    if (!palette) {
      palette = buildPalette();
      var input = palette.querySelector("#palette-input");
      input.addEventListener("input", function () {
        renderResults(input.value);
      });
      // F29.3/F29.4: keyboard-navigable from open to execution.
      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter") {
          var first = palette.querySelector("#palette-results a");
          if (first) {
            event.preventDefault();
            runCommand(first);
          }
        }
        if (event.key === "ArrowDown") {
          var link = palette.querySelector("#palette-results a");
          if (link) {
            event.preventDefault();
            link.focus();
          }
        }
      });
    }
    renderResults("");
    palette.showModal();
    palette.querySelector("#palette-input").focus();
  }

  /*
   * H2 · Who spent it follows the account.
   *
   * A card in somebody's name was almost certainly used by them (R6.e), and
   * having to notice that and change a dropdown every time is how a field ends
   * up wrong. Selecting an account selects its holder; anything with no holder
   * falls back to whoever is entering it. An explicit choice is left alone until
   * the account changes again.
   */
  /*
   * 15 §3.4 · Say what filing across budgets will do, while it is being chosen.
   *
   * Paying for something shared out of your own account is the ordinary case and
   * the app should not make it feel like an error — but it does something worth
   * knowing: it draws down what you have committed to the household. Saying so
   * here beats saying it in a refusal afterwards.
   */
  // DEC-T31-11 · The Add form says which currency the amount is typed in,
  // for the account picked.
  (function sayAmountCurrency() {
    var account = document.getElementById("account_id");
    var note = document.querySelector("[data-amount-currency]");
    if (!account || !note) return;
    function update() {
      var option = account.options[account.selectedIndex];
      var code = option ? option.getAttribute("data-currency") || "" : "";
      note.hidden = !code;
      note.textContent = code
        ? "This account is kept in " + code + ": type the amount in " + code + ", as the bank shows it."
        : "";
    }
    account.addEventListener("change", update);
    update();
  })();

  (function explainCrossBudgetFiling() {
    var account = document.getElementById("account_id");
    var category = document.getElementById("category_id") || document.getElementById("split_category_0");
    var note = document.querySelector("[data-cross-budget]");
    if (!account || !category || !note) return;

    function budgetOf(select) {
      var option = select.options[select.selectedIndex];
      return option ? option.getAttribute("data-budget") || "" : "";
    }
    function labelOf(select) {
      var option = select.options[select.selectedIndex];
      if (!option) return "";
      var group = option.parentNode;
      return group && group.label ? group.label : "";
    }

    function update() {
      var from = budgetOf(account);
      var to = budgetOf(category);
      if (!from || !to || from === to) {
        note.hidden = true;
        note.textContent = "";
        return;
      }
      note.hidden = false;
      note.textContent =
        "This account and this envelope are in different budgets, so filing it " +
        "here draws on what has been committed between them — " +
        (labelOf(category) || "the other budget") +
        " pays for it, and no money moves between accounts.";
    }

    account.addEventListener("change", update);
    category.addEventListener("change", update);
    update();
  })();

  (function spenderFollowsAccount() {
    var account = document.getElementById("account_id");
    var spender = document.querySelector("[data-spender]");
    if (!account || !spender) return;

    account.addEventListener("change", function () {
      var option = account.options[account.selectedIndex];
      var holder = option ? option.getAttribute("data-holder") : "";
      var wanted = holder || spender.getAttribute("data-default") || "";
      for (var i = 0; i < spender.options.length; i++) {
        if (spender.options[i].value === wanted) {
          spender.selectedIndex = i;
          return;
        }
      }
    });
  })();

  /*
   * A link to "#edit" should open the disclosure it points at. Browsers do this
   * for content *inside* a <details>, but not reliably for the element itself,
   * and the Edit button on an account is exactly that case.
   */
  function openTargetedDetails() {
    var id = window.location.hash.slice(1);
    if (!id) return;
    var target = document.getElementById(id);
    if (target && target.tagName === "DETAILS") target.open = true;
  }
  window.addEventListener("hashchange", openTargetedDetails);
  openTargetedDetails();

  document.addEventListener("keydown", function (event) {
    var typing =
      event.target &&
      /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName || "");

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      openPalette();
      return;
    }
    if (typing) return;
    if (event.key === "/") {
      event.preventDefault();
      window.location.href = "/search";
    }
    // REVIEW-1 · On the review queue, "a" accepts the row in hand.
    if (event.key.toLowerCase() === "a" && !event.metaKey && !event.ctrlKey && !event.altKey &&
        !document.querySelector("[data-review-queue]")) {
      window.location.href = "/add";
    }
  });

  // ---------------------------------------------------------------------------
  // F25.10 · "Explain this number"
  // ---------------------------------------------------------------------------
  document.addEventListener("click", function (event) {
    var link = event.target.closest ? event.target.closest("[data-explain]") : null;
    if (!link) return;
    event.preventDefault();

    var dialog = document.getElementById("explain-dialog");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "explain-dialog";
      document.body.appendChild(dialog);
    }
    dialog.innerHTML = '<p class="faint">Loading…</p>';
    dialog.showModal();

    fetch(link.getAttribute("href"), {
      // UIQ-1: ask for the fragment; a navigation to the same URL gets a page.
      headers: { Accept: "text/html", "X-Fragment": "1" },
      credentials: "same-origin",
    })
      .then(function (r) {
        return r.text();
      })
      .then(function (markup) {
        dialog.innerHTML =
          markup + '<form method="dialog"><button type="submit">Close</button></form>';
      })
      .catch(function () {
        // R35.3: never paper over a failed request with a stale value.
        dialog.innerHTML =
          '<p class="notice notice-error">Couldn\'t reach the server, so this number can\'t be explained right now.</p>' +
          '<form method="dialog"><button type="submit">Close</button></form>';
      });
  });

  // ---------------------------------------------------------------------------
  // REVIEW-1 · The review queue by keyboard
  //
  // One row is "in hand" (marked, focused, scrolled into view). Keys act on it
  // by pressing its own buttons, so every key does exactly what a tap would,
  // through the same form and the same retry. Without this script the cards
  // are plain forms. After a page swap the server marks the row to resume on
  // (data-queue-start), so the hand moves on to the next row by itself.
  // ---------------------------------------------------------------------------
  var queueIndex = 0;

  function queueItems() {
    return Array.prototype.slice.call(document.querySelectorAll("[data-queue-item]"));
  }

  function queueHold(index, focus) {
    var items = queueItems();
    if (items.length === 0) return;
    queueIndex = Math.max(0, Math.min(index, items.length - 1));
    items.forEach(function (item, i) {
      item.classList.toggle("is-current", i === queueIndex);
      if (i === queueIndex) item.setAttribute("aria-current", "true");
      else item.removeAttribute("aria-current");
    });
    var item = items[queueIndex];
    if (focus !== false) item.focus({ preventScroll: true });
    item.scrollIntoView({ block: "nearest" });
  }

  function queueStart() {
    if (!document.querySelector("[data-review-queue]")) return;
    var keys = document.querySelector("[data-queue-keys]");
    if (keys) keys.hidden = false;
    var items = queueItems();
    var start = 0;
    items.forEach(function (item, i) {
      if (item.hasAttribute("data-queue-start")) start = i;
    });
    queueHold(start, items.length > 0 && document.activeElement === document.body);
  }

  function queuePress(selector) {
    var item = queueItems()[queueIndex];
    var button = item && item.querySelector(selector);
    if (button) button.click();
  }

  document.addEventListener("click", function (event) {
    var skip = event.target.closest ? event.target.closest("[data-queue-skip]") : null;
    if (skip) {
      event.preventDefault();
      queueHold(queueIndex + 1);
      return;
    }
    var item = event.target.closest ? event.target.closest("[data-queue-item]") : null;
    if (item) {
      var at = queueItems().indexOf(item);
      if (at !== queueIndex) queueHold(at, false);
    }
  });

  document.addEventListener("keydown", function (event) {
    if (!document.querySelector("[data-review-queue]")) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    var target = event.target;
    var typing = target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || "");
    if (typing) {
      if (event.key === "Escape" && target.closest("[data-queue-item]")) {
        target.blur();
        queueHold(queueIndex);
      }
      return;
    }
    var item = queueItems()[queueIndex];
    switch (event.key) {
      case "j": case "ArrowDown": case "x":
        event.preventDefault(); queueHold(queueIndex + 1); break;
      case "k": case "ArrowUp":
        event.preventDefault(); queueHold(queueIndex - 1); break;
      case "a": case "Enter":
        if (target && target.tagName === "BUTTON") return;
        event.preventDefault(); queuePress("[data-queue-accept]"); break;
      case "e": {
        var box = item && item.querySelector("[data-queue-envelope]");
        if (box) { event.preventDefault(); box.focus(); box.select(); }
        break;
      }
      case "t": {
        var transfer = item && item.querySelector("[data-queue-transfer]");
        if (transfer) {
          event.preventDefault();
          transfer.open = true;
          var select = transfer.querySelector("select");
          if (select) select.focus();
        }
        break;
      }
      case "s": event.preventDefault(); queuePress("[data-queue-split]"); break;
      case "d": event.preventDefault(); queuePress("[data-queue-dismiss]"); break;
      case "u": {
        var undo = document.querySelector("[data-queue-undo]");
        if (undo) { event.preventDefault(); undo.click(); }
        break;
      }
    }
  });

  queueStart();

  // Last, so everything it calls is defined: claim, show and send the queue.
  outboxStart();
})();
`;
