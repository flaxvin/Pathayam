/**
 * The page shell.
 *
 * R39.3: the resolved theme is rendered into the initial HTML as an attribute
 * on `<html>`, so the correct theme paints on the first frame. That is the
 * entire reason this is a server-rendered value and not a script — a script
 * runs after the first paint, which is a flash of the wrong theme.
 *
 * F21.2: no service worker is registered. There is no exception (R35.1).
 */

import { PLAN_PRESETS, FEATURE_NAMES, anyImport, pathAvailable, type Features } from "../features.ts";
import { createHash } from "node:crypto";
import { html, raw, escape, when, type SafeHtml } from "../http/html.ts";
import { CLIENT_SCRIPT } from "./client.ts";
import { STYLESHEET } from "./styles.ts";
import { ICON_BACKGROUND, APP_LOGO_SVG } from "./icon.ts";
import { renderScopeSwitch, scopeName } from "./scope-switch.ts";
import { formatDate, todayIST } from "../core/dates.ts";

/**
 * Content-hash the client assets so their URLs change when they change. Without
 * this, `/assets/app.js` was cached for an hour (R35 permits caching *code*),
 * so a fix to the client script could not reach a browser that had loaded the
 * page in the last hour — a stale app.js is exactly how a client-side bug
 * "survives" a deploy. The hash makes the fresh HTML request the new file.
 */
export const ASSET_VERSION = {
  js: createHash("sha256").update(CLIENT_SCRIPT).digest("hex").slice(0, 10),
  css: createHash("sha256").update(STYLESHEET).digest("hex").slice(0, 10),
};

export type Theme = "light" | "dark" | "system";

export interface NavItem {
  href: string;
  label: string;
  icon: string;
  badge?: number;
}

export interface LayoutOptions {
  title: string;
  /**
   * DPDP · When the whole household is due to be erased, as DD-MM-YYYY HH:MM.
   * Every member sees it on every page, because any of them can cancel it.
   */
  householdErasureDue?: string | null;
  /** The member's stored preference (R39.2). */
  theme: Theme;
  memberName?: string | null;
  /**
   * OFFLINE-1 · Who this page belongs to, for the client's write-only queue:
   * it tags what it keeps with this, and drops entries tagged with anybody
   * else. An opaque id and nothing more. Left out while impersonating and on
   * the bare screens, where the queue is neither sent nor claimed.
   */
  memberId?: string | null;
  /** R38.7: shown on every screen while active, and not dismissible. */
  impersonating?: { name: string; readOnly: boolean } | null;
  /** R38.4: distinct from impersonation, impossible to confuse with production. */
  devMode?: boolean;
  /** A public demonstration instance: fictional data, and it says so. */
  demoMode?: boolean;
  /** The path used to mark the current nav item. */
  path?: string;
  reviewCount?: number;
  notice?: { kind: "error" | "success" | "info" | "warning"; message: string } | null;
  /** Chrome is omitted on the sign-in and first-run screens. */
  bare?: boolean;
  /**
   * 15 · The budgets this member may look at, and which they are looking at.
   *
   * In the chrome rather than on the budget screen, because the screens that
   * show one budget's money are not only the budget screen: Categories, the
   * household page and the month close all do. Having to go back to the grid to
   * change budget and then forward again is the same three-taps problem the Add
   * button fixed.
   */
  budgets?: { id: string; name: string; kind: string }[];
  currentBudgetId?: string | null;
  /**
   * PRINT-1 · A screen somebody takes to paper: the tax estimate, the reports,
   * the month close, the net worth statement, a loan's schedule. It gets a
   * Print button, and `caveat` is a line the printed footer must carry because
   * the page means something different without it — the tax estimate's "an
   * estimate, not a return" is the one that exists.
   *
   * Every other screen prints too, with the same stylesheet; it simply does not
   * offer a button, because a printed Add form or rules list is nobody's goal.
   */
  print?: { caveat?: string } | null;
  /** FAMILY-2 · A view-only member: the navigation offers only what they can open. */
  viewOnly?: boolean;
  /** PRINT-1 · Named in the printed footer, so a sheet says whose it is. */
  householdName?: string | null;
  features?: Features & {
    /**
     * 15 · Whether anybody in the household keeps a separate budget. The
     * household screen only means something once one does, and F28.2 says a
     * module nobody uses leaves the navigation rather than sitting there greyed.
     */
    separateBudgets?: boolean;
  };
}

/** FAMILY-2 · Everything a view-only member can open (src/auth/view-only.ts). */
const VIEW_ONLY_NAV: NavItem[] = [
  { href: "/net-worth", label: "Net worth", icon: "◈" },
  { href: "/portfolio", label: "Portfolio", icon: "△" },
  { href: "/handbook", label: "Handbook", icon: "❏" },
  { href: "/settings", label: "Settings", icon: "⚒" },
];

const PRIMARY_NAV: NavItem[] = [
  { href: "/", label: "Budget", icon: "◧" },
  { href: "/accounts", label: "Accounts", icon: "▤" },
  { href: "/add", label: "Add", icon: "＋" },
  { href: "/review", label: "Review", icon: "◍" },
  { href: "/more", label: "More", icon: "⋯" },
];

export function page(options: LayoutOptions, content: SafeHtml): string {
  const {
    title, theme, path = "/", impersonating, devMode, demoMode, notice, bare,
    reviewCount = 0, memberName, memberId, features = { ...PLAN_PRESETS.selfhost.features },
    budgets = [], currentBudgetId = null, print = null, householdName = null,
    householdErasureDue = null, viewOnly = false,
  } = options;

  // "system" leaves the attribute off entirely so the CSS `prefers-color-scheme`
  // block governs, with no storage and no JavaScript involved (R39.4).
  const themeAttr = theme === "system" ? "" : ` data-theme="${escape(theme)}"`;

  return `<!doctype html>
<html lang="en-IN"${themeAttr}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escape(title)} · Pathayam</title>
<link rel="stylesheet" href="/assets/app.css?v=${ASSET_VERSION.css}">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="${theme === "dark" ? "#11141a" : ICON_BACKGROUND}">
<!--
  F21.1 · An SVG for the browsers that take one, PNGs for the ones that do not,
  and the small mark at the two sizes where the full one turns to mush. iOS
  ignores every one of these and takes apple-touch-icon, so that is here too;
  without it a home-screen tile is a screenshot of the page.
-->
<link rel="icon" href="/assets/icon.svg" type="image/svg+xml">
<link rel="icon" href="/assets/favicon-32.png" sizes="32x32" type="image/png">
<link rel="icon" href="/assets/favicon-16.png" sizes="16x16" type="image/png">
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Pathayam">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
</head>
<body data-features="${bare ? "" : enabledFeatureNames(features).join(" ")}"${memberId && !bare ? ` data-member="${escape(memberId)}"` : ""}>
<a class="skip-link" href="#main">Skip to content</a>
${String(renderBanners(impersonating, devMode, demoMode, path))}
${householdErasureDue ? String(html`<div class="banner banner-maintenance" role="alert"><span>This household is due to be erased on ${householdErasureDue}. <a href="/settings/privacy#household-erasure">See or cancel it</a></span></div>`) : ""}
${bare ? "" : String(renderHeader(theme, memberName, budgets, currentBudgetId, path, viewOnly))}
${bare
    ? `<main id="main">${String(renderNotice(notice))}${content}</main>`
    : `<div class="with-sidebar">
${String(viewOnly ? renderViewOnlySidebar(path, features) : renderSidebar(path, reviewCount, features, budgets, currentBudgetId))}
<main id="main">${String(renderPrintButton(print))}${String(renderNotice(notice))}${content}${String(renderPrintFooter(title, householdName, print))}</main>
</div>
${String(renderBottomNav(path, reviewCount, viewOnly))}`}
<script src="/assets/app.js?v=${ASSET_VERSION.js}" defer></script>
</body>
</html>`;
}

function renderBanners(
  impersonating: LayoutOptions["impersonating"],
  devMode: boolean | undefined,
  demoMode: boolean | undefined,
  path: string,
): SafeHtml {
  return html`
    ${when(
      demoMode,
      () => html`
        <div class="banner banner-demo" role="status">
          <!-- MOBILE-1 · Three lines of banner on every phone screen, above a
               header: one line there says the same. -->
          <span class="banner-long">
            Demo — every figure, name and account here is invented, and the data
            resets periodically. Nothing you do affects anything real.
          </span>
          <span class="banner-short">Demo — invented data, reset now and then.</span>
        </div>
      `,
    )}
    ${when(
      devMode,
      () => html`
        <div class="banner banner-dev" role="alert">
          <span>⚠ Development login is enabled — authentication is bypassed on this machine.</span>
        </div>
      `,
    )}
    ${when(
      impersonating,
      () => html`
        <div class="banner banner-impersonation" role="alert">
          <span>Viewing as ${impersonating!.name}${impersonating!.readOnly ? " — read only" : " — writes enabled"}</span>
          <!-- B51: R38.10's write toggle shipped as POST /impersonate/writes but
               had no control; read-only impersonation could never be lifted. -->
          <form method="post" action="/impersonate/writes" style="display:inline">
            <input type="hidden" name="allow" value="${impersonating!.readOnly ? "1" : "0"}">
            <input type="hidden" name="return_to" value="${escape(path)}">
            <button class="button-small" type="submit">
              ${impersonating!.readOnly ? "Enable writes" : "Back to read-only"}
            </button>
          </form>
          <form method="post" action="/impersonate/exit" style="display:inline">
            <button class="button-small" type="submit">Exit</button>
          </form>
        </div>
      `,
    )}
  `;
}

function renderHeader(
  theme: Theme,
  memberName: string | null | undefined,
  budgets: { id: string; name: string; kind: string }[],
  currentBudgetId: string | null,
  path: string,
  viewOnly = false,
): SafeHtml {
  // R39.5: the toggle is in the header on every screen, never buried in
  // settings. It is a form post, so it works with no JavaScript at all.
  const next = theme === "dark" ? "light" : "dark";
  return html`
    <header class="app-header">
      <!--
        Inline rather than an <img>, because the mark is drawn in currentColor
        and an image cannot inherit one: it is the logo taking the page's colour,
        not a tile pasted into the header.
      -->
      <!-- UIQ-5 · Named, because below 480px the wordmark is hidden and the mark is aria-hidden. -->
      <a class="brand" href="/" aria-label="Pathayam, the budget">
        ${raw(APP_LOGO_SVG.replace("<svg", '<svg class="brand-mark" width="24" height="24"'))}
        <!--
          The wordmark steps aside on a narrow screen. The header carries the
          budget switcher, and at 375px the two of them together clipped it
          mid-name — "Household" and "Ra" — so the control that says *whose money
          you are looking at* was unreadable. The mark still says whose app it is.
        -->
        <span class="brand-word">Pathayam</span>
      </a>
      <!--
        15 · The switcher lived only in the sidebar, and the sidebar is a desktop
        affordance — so on a phone there was no way to move between the household
        and your own budget at all. Every screen that means "one budget's money"
        showed one budget's money and offered no way to say which.

        Here it is in the header, which is on every screen at every width, and
        hidden on desktop where the sidebar already carries it.
      -->
      ${when(budgets.length > 1 && honoursBudget(path), () => renderScopeSwitch({
        budgets,
        current: currentBudgetId,
        href: (id) => `${path || "/"}?budget=${encodeURIComponent(id)}`,
        label: "Which budget",
        className: "budget-switch scope-switch",
      }))}
      <span class="spacer"></span>
      <!--
        Adding a transaction is the one thing a household does every day, and it
        was three taps away on a desktop: the bottom bar that carries it is a
        phone affordance. Here it is — on desktop only, because on a phone the
        bottom bar already has it, and two Add buttons on one screen is one
        button's worth of header room the budget switcher needs.
      -->
      ${when(!viewOnly, () => html`
      <a class="button button-primary button-small header-add" href="/add"
         title="Add a transaction (a)">
        <span aria-hidden="true">＋</span> Add
      </a>`)}
      <form method="post" action="/settings/theme">
        <input type="hidden" name="theme" value="${next}">
        <!--
          B117 · This was empty, so changing the theme sent you to the budget
          screen from wherever you were — and the browser, given no cache
          directive on the page, often answered that redirect from its own cache
          and showed the old theme. Between the two, the control looked like it
          did nothing until the next link click.
        -->
        <input type="hidden" name="return_to" value="${path || "/"}">
        <button class="button-quiet button-small" type="submit"
                aria-label="Switch to ${next} theme" title="Switch to ${next} theme">
          ${theme === "dark" ? "☀" : "☾"}
        </button>
      </form>
      ${when(
        memberName,
        // MOBILE-1 · On a phone the scope switch beside it already says "Ravi",
        // so the account link shrinks to an initial; its name stays for screen readers.
        () => html`<a class="button button-quiet button-small member-link" href="/settings"
                     aria-label="Settings for ${memberName}"><span class="member-name">${memberName}</span><span class="member-initial" aria-hidden="true">${[...memberName!.trim()][0]?.toUpperCase() ?? "?"}</span></a>`,
      )}
    </header>
  `;
}

/**
 * PRINT-1 · Progressive enhancement: the button is rendered hidden and the
 * client script reveals it and wires it to window.print(). Without the script
 * there is no button, rather than one that does nothing — the browser's own
 * Print menu works either way, and gets the same stylesheet.
 *
 * Inside main rather than in the header so the in-place swap carries it: a
 * swap replaces main, and a button left in the header would outlive the page
 * it belonged to.
 */
function renderPrintButton(print: LayoutOptions["print"]): SafeHtml {
  if (!print) return raw("");
  return html`
    <div class="print-bar no-print">
      <button type="button" class="button-quiet button-small print-button" data-print hidden
              title="Print this page, or save it as a PDF">
        <span aria-hidden="true">⎙</span> Print
      </button>
    </div>
  `;
}

/**
 * PRINT-1 · One line at the foot of the printed document, and nothing on
 * screen. A sheet of figures found in a drawer a year later should say whose
 * figures they are, which screen they came from, and when they were true — the
 * generated date in IST, the household's own day, as everywhere else.
 */
function renderPrintFooter(
  title: string,
  householdName: string | null,
  print: LayoutOptions["print"],
): SafeHtml {
  return html`
    <footer class="print-footer">
      <p>
        ${when(householdName, () => html`${householdName} · `)}${title} · generated
        ${formatDate(todayIST())} (IST)
      </p>
      ${when(print?.caveat, () => html`<p class="print-caveat">${print!.caveat}</p>`)}
    </footer>
  `;
}

function renderNotice(notice: LayoutOptions["notice"]): SafeHtml {
  if (!notice) return raw("");
  return html`<div class="notice notice-${notice.kind}" role="status">${notice.message}</div>`;
}

function isCurrent(path: string, href: string): boolean {
  return href === "/" ? path === "/" : path.startsWith(href);
}

function renderBottomNav(path: string, reviewCount: number, viewOnly = false): SafeHtml {
  return html`
    <nav class="bottom-nav" aria-label="Primary">
      ${(viewOnly ? VIEW_ONLY_NAV : PRIMARY_NAV).map(
        (item) => html`
          <a href="${item.href}" ${raw(isCurrent(path, item.href) ? 'aria-current="page"' : "")}>
            <span class="nav-icon" aria-hidden="true">${item.icon}</span>
            <span>${item.label}</span>
            ${when(
              item.href === "/review" && reviewCount > 0,
              () => html`<span class="sr-only">, ${reviewCount} items</span>`,
            )}
          </a>
        `,
      )}
    </nav>
  `;
}

/**
 * 15 · The screens that mean "one budget's money", and so honour the switcher.
 *
 * Everything else — the household page, Activity, Settings, Review, the portfolio
 * — is either about the arrangement as a whole or about things that belong to no
 * budget. Offering a switch there did nothing at all: the link carried `?budget=`,
 * the page ignored it, and the highlight stayed where it was. A control that does
 * not move when clicked reads as a frozen app, which is exactly how it was
 * reported.
 *
 * Reports and Query are deliberately absent too. They ask *whose money* as a
 * filter of their own (`16`), and a second control saying something adjacent would
 * be two answers to one question.
 */
const BUDGET_SCOPED = ["/", "/categories", "/overview", "/cards", "/schedules", "/forecast", "/accounts", "/goals", "/months"];

function honoursBudget(path: string): boolean {
  return BUDGET_SCOPED.some((p) => (p === "/" ? path === "/" : path.startsWith(p)));
}

/** FAMILY-2 · A viewer's sidebar: the four screens they can open, and nothing to manage. */
function renderViewOnlySidebar(path: string, features: Features): SafeHtml {
  return html`
    <nav class="sidebar" aria-label="Sections">
      <div class="group-label">View only</div>
      ${VIEW_ONLY_NAV.filter((item) => pathAvailable(item.href, features)).map((item) => html`
        <a href="${item.href}" ${raw(isCurrent(path, item.href) ? 'aria-current="page"' : "")}>
          <span class="nav-icon" aria-hidden="true">${item.icon}</span>
          <span>${item.label}</span>
        </a>
      `)}
    </nav>
  `;
}

function renderSidebar(
  path: string,
  reviewCount: number,
  features: Features & { separateBudgets?: boolean },
  budgets: { id: string; name: string; kind: string }[] = [],
  currentBudgetId: string | null = null,
): SafeHtml {
  // F28.2: a disabled module disappears from navigation rather than appearing
  // greyed out.
  const secondary: NavItem[] = [
    ...(features.separateBudgets
      ? [{ href: "/household", label: "Household", icon: "⌂" }]
      : []),
    { href: "/overview", label: "Overview", icon: "◱" },
    { href: "/cards", label: "Cards", icon: "▭" },
    { href: "/reports", label: "Reports", icon: "▦" },
    { href: "/query", label: "Query", icon: "⌗" },
    { href: "/schedules", label: "Schedules", icon: "◷" },
    { href: "/forecast", label: "Forecast", icon: "↗" },
    { href: "/goals", label: "Goals", icon: "◎" },
    { href: "/insurance", label: "Insurance", icon: "☂" },
    // LEDGERS-1 · Chit funds, domestic help and gifts; offered when any is on.
    { href: "/ledgers", label: "Ledgers", icon: "▤" },
    { href: "/loans", label: "Loans", icon: "▽" },
    { href: "/portfolio", label: "Portfolio", icon: "△" },
    { href: "/net-worth", label: "Net worth", icon: "◈" },
    { href: "/handbook", label: "Family handbook", icon: "❏" },
    { href: "/fire", label: "Independence", icon: "◉" },
    { href: "/tax", label: "Tax", icon: "₹" },
  // PLAN-1 · One rule for every module: an item whose page this deployment
  // does not serve is not offered (features.ts holds the route table).
  ].filter((item) => pathAvailable(item.href, features));

  const link = (item: NavItem) => html`
    <a href="${item.href}" ${raw(isCurrent(path, item.href) ? 'aria-current="page"' : "")}>
      <span class="nav-icon" aria-hidden="true">${item.icon}</span>
      <span>${item.label}</span>
      ${when(
        item.href === "/review" && reviewCount > 0,
        () => html`<span class="chip chip-warning" style="margin-left:auto">${reviewCount}</span>`,
      )}
    </a>
  `;

  /*
   * Staying on the page you are on: switching budget from Categories should show
   * the other budget's categories, not send you to the grid.
   */
  const switchTo = (id: string) => `${path || "/"}?budget=${encodeURIComponent(id)}`;

  /*
   * One <nav>, not two: `.with-sidebar` is a two-column grid, and a second
   * top-level child would become a third column and push the content out of the
   * layout on every screen.
   */
  return html`
    <nav class="sidebar" aria-label="Sections">
      ${when(budgets.length > 1 && honoursBudget(path), () => html`
        <div class="group-label">Looking at</div>
        ${budgets.map(
          (b) => html`
            <a href="${switchTo(b.id)}"
               ${raw(b.id === currentBudgetId ? 'aria-current="true"' : "")}>
              <!-- A2 · A word and a mark, never colour alone. -->
              <span class="nav-icon" aria-hidden="true">${b.id === currentBudgetId ? "●" : "○"}</span>
              <span>${scopeName(b)}</span>
              ${when(b.id === currentBudgetId, () => html`<span class="sr-only">(selected)</span>`)}
            </a>
          `,
        )}
        <div class="group-label">Budget</div>
      `)}
      ${PRIMARY_NAV.filter((i) => i.href !== "/add").map(link)}
      <div class="group-label">Analyse</div>
      ${secondary.map(link)}
      <div class="group-label">Manage</div>
      ${[
        { href: "/payees", label: "Payees", icon: "☖" },
        { href: "/rules", label: "Rules", icon: "⚙" },
        { href: "/import", label: "Import", icon: "⇪" },
        { href: "/activity", label: "Activity", icon: "↺" },
        { href: "/health", label: "Health", icon: "♡" },
        { href: "/settings", label: "Settings", icon: "⚒" },
      ].filter((item) => pathAvailable(item.href, features)).map(link)}
    </nav>
  `;
}

/**
 * F21.1: a manifest with name, icons at 192 and 512, start_url and display is
 * sufficient for installability. F21.3 covers the install instructions, since
 * under R35 there is no programmatic prompt on either platform.
 */
export const MANIFEST = JSON.stringify({
  name: "Pathayam",
  short_name: "Pathayam",
  description: "Envelope budgeting for one household.",
  start_url: "/",
  scope: "/",
  display: "standalone",
  // The warm ground the light theme paints, so the splash screen is the app's
  // own colour rather than a white flash before it.
  background_color: ICON_BACKGROUND,
  theme_color: ICON_BACKGROUND,
  orientation: "portrait-primary",
  icons: [
    { src: "/assets/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/assets/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/assets/icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
});

/**
 * PLAN-1 · The modules this page may offer, for the command palette, which
 * hides a command whose module is off. `import` is any of the three ways in.
 */
function enabledFeatureNames(features: Features): string[] {
  return [...FEATURE_NAMES.filter((name) => features[name]), ...(anyImport(features) ? ["import"] : [])];
}
