/**
 * FAMILY-2 · What a view-only member may reach.
 *
 * A parent or a grown child who wants to see the family's net worth and
 * investments, and the family handbook, without budgeting with the household.
 * They read those screens and change nothing.
 *
 * Both lists are allow-lists on purpose. A screen added tomorrow is closed to
 * a viewer until somebody decides here that it is a wealth screen, which is
 * the safer of the two ways to be wrong: a budget, an envelope or a
 * transaction shown to a viewer is the very thing the role exists to keep
 * from them.
 */

/** Screens a viewer reads. Anything that shows a budget, an envelope or a transaction is not here. */
const READS: RegExp[] = [
  /^\/$/, // redirected to net worth
  /^\/net-worth(\.csv)?$/,
  /^\/portfolio$/,
  /^\/portfolio\/allocation$/,
  /^\/portfolio\/(holdings|lots|prices)\.csv$/,
  /^\/handbook$/,
  /^\/settings$/,
  /^\/settings\/password$/,
  /^\/settings\/privacy$/,
  /^\/privacy\/notice$/,
  // td 06-12 · Public to anybody, signed in or not; listed so the links on
  // her Settings' About card are not cut to plain words by forViewOnly.
  /^\/(terms|privacy)$/,
];

/**
 * A holding's own page, but not the forms that live beside it under
 * /portfolio: adding, importing a CAS or SafeGold, revaluing, and the asset
 * pages under /portfolio/asset/.
 *
 * PRIV-61 (weekly 16-12) · Only a segment shaped like a holding's id is a
 * holding's page. Any other single word under /portfolio was taken for one
 * unless it was on a list of forms, so /portfolio/jewellery, /portfolio/equity
 * and /portfolio/schedule-fa, added after that list, opened to a viewer
 * without anybody deciding it, against the rule at the top of this file.
 * Holding ids are random UUIDs (newId); a word is never one.
 */
const HOLDING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function holdingPage(path: string): boolean {
  const m = /^\/portfolio\/([^/]+)$/.exec(path);
  return !!m && HOLDING_ID.test(m[1]!);
}

/**
 * PRIV-61 · Portfolio screens decided closed to a viewer. The jewellery
 * register and employer shares carry their forms and the household's account
 * and loan names in the forms' options; Schedule FA is a tax working. Listed so
 * the decision is written down, though the id test above already refuses them.
 */
export const VIEW_ONLY_CLOSED_PORTFOLIO = ["/portfolio/jewellery", "/portfolio/equity", "/portfolio/schedule-fa"] as const;

/**
 * The only changes a viewer makes are to their own sign-in, appearance and
 * data: leaving, accepting the privacy notice they must accept to read
 * anything, the theme, their own password and their own devices, and asking
 * for their own data to be erased (or cancelling that request). A viewer is a
 * data principal like any member, and withdrawing their acceptance of the
 * notice is done by asking for erasure; the route itself refuses a viewer the
 * household's erasure, and the cancelling of anyone else's request.
 */
const WRITES = new Set([
  "/signout",
  "/privacy/notice/accept",
  "/settings/theme",
  "/settings/theme-toggle",
  "/settings/password",
  "/sessions/revoke",
]);

export function viewOnlyMayRead(path: string): boolean {
  if ((VIEW_ONLY_CLOSED_PORTFOLIO as readonly string[]).includes(path)) return false;
  return READS.some((r) => r.test(path)) || holdingPage(path);
}

const OWN_ERASURE = /^\/settings\/privacy\/erasure(\/[^/]+\/cancel)?$/;

export function viewOnlyMayWrite(path: string): boolean {
  return WRITES.has(path) || OWN_ERASURE.test(path);
}

/** Whether a view-only member may make this request at all. */
export function viewOnlyMayReach(method: string, path: string): boolean {
  return method === "GET" || method === "HEAD" ? viewOnlyMayRead(path) : viewOnlyMayWrite(path);
}

export const VIEW_ONLY_REFUSAL =
  "You have view-only access to this household: you can see net worth, investments and the " +
  "family handbook, and nothing here can be changed from your sign-in.";

export const VIEW_ONLY_HOUSEHOLD_ERASURE =
  "With view-only access you can erase your own data, here under Your privacy. Whether the whole " +
  "household is erased, or an erasure of it is cancelled, is for its full members.";

/**
 * TD6-UI · What a viewer's screen offers, cut to what she may reach.
 *
 * The wealth screens are shared with full members and are rendered for one:
 * an account's name links to its page, a holding offers "Buy more" and "Sell
 * units", net worth offers "Snapshot today". Every one of those answered a
 * viewer with VIEW_ONLY_REFUSAL. Rather than teach each screen about the role
 * (and have the next screen forget), the finished page is passed through the
 * same allow-list that guards the routes: a link she may not open keeps its
 * words and loses the link (a button-styled one, which is an action and not a
 * name, goes altogether), and a form she may not send is left out. This only
 * changes what is shown; the refusal before every handler stays the guard.
 *
 * Links and forms do not nest in HTML, so the shortest match to the closing
 * tag is the element.
 */
function sitePath(url: string): string | null {
  const u = url.replace(/&amp;/g, "&");
  if (!u.startsWith("/") || u.startsWith("//")) return null;
  return u.split(/[?#]/)[0]!;
}

export function forViewOnly(markup: string, mayWrite: (path: string) => boolean = viewOnlyMayWrite): string {
  return markup
    .replace(/<form\b([^>]*)>[\s\S]*?<\/form>/gi, (whole, attrs: string) => {
      const method = /\bmethod="([^"]*)"/i.exec(attrs)?.[1]?.toLowerCase() ?? "get";
      const action = sitePath(/\baction="([^"]*)"/i.exec(attrs)?.[1] ?? "/");
      if (action === null) return whole;
      const ok = method === "post" ? mayWrite(action) : viewOnlyMayRead(action);
      return ok ? whole : "";
    })
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (whole, attrs: string, inner: string) => {
      const href = /\bhref="([^"]*)"/i.exec(attrs)?.[1];
      const path = href === undefined ? null : sitePath(href);
      if (path === null || path.startsWith("/assets/") || viewOnlyMayRead(path)) return whole;
      if (/\bclass="[^"]*\bbutton\b/i.test(attrs)) return "";
      return `<span>${inner}</span>`;
    });
}
