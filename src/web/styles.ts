/**
 * The stylesheet, served as one static asset.
 *
 * R39.7: every colour is a token with a light and a dark value. Nothing is
 * hard-coded, because dark mode is where red-on-dark contrast quietly fails
 * (R39.6). Both themes are checked against WCAG 2.1 AA (A3).
 *
 * A2 is a standing constraint here: colour is never the only signal for a
 * funded or overspent state, so every state colour is paired with an icon or a
 * text label in the markup.
 */

export const STYLESHEET = `
/* ---------------------------------------------------------------------------
   Tokens
   --------------------------------------------------------------------------- */
:root {
  color-scheme: light;

  /*
   * A warm ground rather than a clinical one.
   *
   * The light theme was #ffffff on #f6f7f9 — paper-white, and on a screen full
   * of figures that is a lot of glare for something a household opens in the
   * evening. Everything here carries a few degrees of warmth, the way paper
   * does: the page is a faint sepia, cards are an off-white rather than pure
   * white, and the borders and muted text follow so the whole thing reads as one
   * material instead of warm panels floating on a cool background.
   *
   * Every pairing below was re-measured against its own surface rather than
   * eyeballed: the faintest text is 5.2:1 and the faintest state colour 5.5:1
   * against the panel it sits on, so nothing dropped through A2's AA floor.
   * Warmth is worth nothing if it costs legibility.
   */
  --bg:            #f4f1ea;
  --surface:       #fdfbf6;
  --surface-2:     #ece7dc;
  --border:        #ded7c9;
  --border-strong: #bcb3a1;

  --text:          #1d1a15;      /* 16.8:1 on --surface */
  --text-muted:    #5b5446;      /*  7.3:1 on --surface */
  /*
   * A2 · Measured against the tinted rows, not only against a plain card.
   *
   * At #726a5a this was 5.2:1 on a card and 4.34:1 on the surface behind a
   * collapsed group and 4.36:1 on an overspent row's red tint — which is where
   * the faint text most often is, because an overspent row is the one somebody
   * is squinting at. The floor is the *worst* ground it lands on, and that is
   * now 4.8:1.
   */
  --text-faint:    #6b6354;      /*  5.7:1 on --surface, 4.8:1 on the darkest tint */

  --accent:        #1d5b9e;
  --accent-text:   #ffffff;
  --accent-soft:   #e2ebf6;

  /* State colours. Each is AA against its own surface. */
  --positive:      #1a6b3c;
  --positive-bg:   #e2f0e5;
  --warning:       #855600;
  --warning-bg:    #f8eed4;
  --danger:        #a82424;
  --danger-bg:     #f7e4df;
  --info-bg:       #e6ecf5;

  /* Categorical chart series — distinct, AA-legible on --surface. */
  --chart-1: #2f6db0;
  --chart-2: #2f9e6f;
  --chart-3: #c9700f;
  --chart-4: #9b3fb5;
  --chart-5: #c0324c;
  --chart-6: #0f8b8d;
  --chart-7: #8a6d1f;
  --chart-8: #5a6b7a;
  --chart-grid: #e4ddd0;

  /*
   * The chrome is a different material from the page.
   *
   * Header, sidebar and bottom bar sat on --surface, the same off-white as a
   * card, so the frame and the content it holds were the same colour and the
   * layout had no edges — every card read as floating in an undifferentiated
   * field. They now take a deeper, woodier tone: still the same warmth, a
   * couple of shades down, the way a desk is darker than the paper on it.
   *
   * Measured on this ground rather than on --surface, because that is what the
   * navigation actually sits on: 12.4:1 for a nav label, 5.4:1 for a section
   * heading, 4.9:1 for the accent that marks where you are.
   */
  --chrome:        #e4d9c3;
  --chrome-2:      #dccfb5;      /* hover */
  --chrome-border: #c9bb9e;
  --chrome-muted:  #5b5446;      /*  5.4:1 on --chrome */
  /*
   * The logo takes the page's colour rather than bringing its own, so it has to
   * be a token: the chest is drawn in currentColor and this is what that is.
   * Terracotta reads on a light chrome (4.5:1) and disappears on a dark one, so
   * the dark theme takes the gold instead — the same two colours the tile uses,
   * swapped for the ground they land on.
   */
  --logo:          #9c4726;

  --focus:         #1f5fa9;
  --shadow:        0 1px 2px rgba(60, 48, 30, .09), 0 4px 12px rgba(60, 48, 30, .07);

  --radius:        10px;
  --radius-sm:     6px;
  --tap:           44px;         /* A1: minimum interactive target */
  --font: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace;
}

@media (prefers-color-scheme: dark) {
  /* R39.4: "follow system" needs no storage and no JavaScript. */
  :root:not([data-theme]) { color-scheme: dark; }
  :root:not([data-theme]) {
    --bg:            #11141a;
    --surface:       #1a1e26;
    --surface-2:     #232833;
    --border:        #333b49;
    --border-strong: #4a5464;

    --text:          #eef1f6;
    --text-muted:    #a8b1c0;
    --text-faint:    #8b94a3;

    --accent:        #6ba6f0;
    --accent-text:   #10141a;
    --accent-soft:   #1d2a3d;

    --positive:      #5fd08c;
    --positive-bg:   #14301f;
    --warning:       #f0b849;
    --warning-bg:    #33270d;
    --danger:        #ff8a8a;     /* lightened: #ab2020 fails AA on dark */
    --danger-bg:     #351717;
    --info-bg:       #17233a;

    --chart-1: #6ba6f0;
    --chart-2: #5fd08c;
    --chart-3: #f0a955;
    --chart-4: #c78be6;
    --chart-5: #ff8a8a;
    --chart-6: #4fd0d2;
    --chart-7: #d8c26a;
    --chart-8: #9aa8b8;
    --chart-grid: #2c333f;
    /* The same relationship, read the other way round: in the dark the frame
       sits a shade *above* the page rather than below it. */
    --chrome:        #171b23;
    --chrome-2:      #232833;
    --chrome-border: #2b3341;
    --chrome-muted:  #a8b1c0;
    --logo:          #eccb8a;   /* 11:1 on the dark chrome */


    --focus:         #6ba6f0;
    --shadow:        0 1px 2px rgba(0,0,0,.4), 0 4px 12px rgba(0,0,0,.3);
  }
}

:root[data-theme="dark"] {
  color-scheme: dark;
  --bg:            #11141a;
  --surface:       #1a1e26;
  --surface-2:     #232833;
  --border:        #333b49;
  --border-strong: #4a5464;
  --text:          #eef1f6;
  --text-muted:    #a8b1c0;
  --text-faint:    #8b94a3;
  --accent:        #6ba6f0;
  --accent-text:   #10141a;
  --accent-soft:   #1d2a3d;
  --positive:      #5fd08c;
  --positive-bg:   #14301f;
  --warning:       #f0b849;
  --warning-bg:    #33270d;
  --danger:        #ff8a8a;
  --danger-bg:     #351717;
  --info-bg:       #17233a;
  --chart-1: #6ba6f0;
  --chart-2: #5fd08c;
  --chart-3: #f0a955;
  --chart-4: #c78be6;
  --chart-5: #ff8a8a;
  --chart-6: #4fd0d2;
  --chart-7: #d8c26a;
  --chart-8: #9aa8b8;
  --chart-grid: #2c333f;

  /* The same relationship, read the other way round: in the dark the frame
     sits a shade above the page rather than below it. */
  --chrome:        #171b23;
  --chrome-2:      #232833;
  --chrome-border: #2b3341;
  --chrome-muted:  #a8b1c0;
  --logo:          #eccb8a;   /* 11:1 on the dark chrome */

  --focus:         #6ba6f0;
  --shadow:        0 1px 2px rgba(0,0,0,.4), 0 4px 12px rgba(0,0,0,.3);
}

/* ---------------------------------------------------------------------------
   Base
   --------------------------------------------------------------------------- */
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: var(--font);
  background: var(--bg);
  color: var(--text);
  font-size: 16px;
  line-height: 1.5;
  -webkit-text-size-adjust: 100%;
  padding-bottom: env(safe-area-inset-bottom);
}

/* A6 */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: .01ms !important;
    transition-duration: .01ms !important;
    scroll-behavior: auto !important;
  }
}

:focus-visible {
  outline: 3px solid var(--focus);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

a { color: var(--accent); }
h1, h2, h3 { line-height: 1.25; margin: 0 0 .5rem; }
h1 { font-size: 1.5rem; }
h2 { font-size: 1.15rem; }
h3 { font-size: 1rem; }

.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
}

.skip-link {
  position: absolute; left: -9999px; top: 0; z-index: 100;
  background: var(--accent); color: var(--accent-text); padding: .75rem 1rem;
}
.skip-link:focus { left: 0; }

/* ---------------------------------------------------------------------------
   Banners — R38.4, R38.7, and §12 failure states
   --------------------------------------------------------------------------- */
.banner {
  padding: .6rem 1rem; font-weight: 600; font-size: .9rem;
  display: flex; gap: .75rem; align-items: center; justify-content: center;
  flex-wrap: wrap;
}
/* R38.7: never a subtle chip, never dismissible. */
.banner-impersonation { background: var(--danger); color: #fff; }
:root[data-theme="dark"] .banner-impersonation { background: #7d1414; color: #fff; }
/* R38.4: visually distinct from impersonation, impossible to confuse. */
.banner-dev { background: repeating-linear-gradient(45deg, #6b21a8, #6b21a8 12px, #581c87 12px, #581c87 24px); color: #fff; }
.banner-demo {
  background: #0f3d2a;
  color: #d8f0e2;
  border-bottom: 1px solid #17583d;
}
.banner-maintenance { background: var(--warning-bg); color: var(--warning); }
.banner a, .banner button { color: inherit; }

/* ---------------------------------------------------------------------------
   Layout
   --------------------------------------------------------------------------- */
.app-header {
  position: sticky; top: 0; z-index: 20;
  background: var(--chrome); border-bottom: 1px solid var(--chrome-border);
  display: flex; align-items: center; gap: .5rem; padding: .5rem 1rem;
}
.app-header .brand {
  font-weight: 700; letter-spacing: -.01em; text-decoration: none; color: var(--text);
  display: inline-flex; align-items: center; gap: .45rem;
}
.app-header .brand-mark { display: block; color: var(--logo); flex: none; }
/* Below this the switcher needs the room more than the wordmark does. */
@media (max-width: 480px) { .app-header .brand-word { display: none; } }
.app-header .spacer { flex: 1; }

main { padding: 1rem; max-width: 1200px; margin: 0 auto; }
/*
 * UI-PASS-6 · A name is whatever the household typed. One long unbroken one —
 * a pasted reference, an email address — pushed the page sideways on every
 * screen that showed it, and a select sized itself to its longest option.
 * break-word wraps it only where nothing else fits; it does not change how
 * anything that already fits is laid out.
 */
main { overflow-wrap: break-word; }
select { min-width: 0; max-width: 100%; text-overflow: ellipsis; }
@media (min-width: 900px) {
  .with-sidebar { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 1.5rem; max-width: 1400px; margin: 0 auto; }
  /* B62: the auto margin above centres the single-column layout, but on a grid
     item an auto margin also makes the item shrink to its max-content width and
     sit centred in its track. That left the budget grid 836px wide inside a
     1156px column — and, because max-content differs per screen, a different
     width on every page. Reset it so main fills the track it was given. */
  .with-sidebar main { padding: 1.5rem 1.5rem 4rem; max-width: none; margin: 0; }
}

/* Desktop sidebar (03 §2) */
.sidebar { display: none; }
@media (min-width: 900px) {
  .sidebar {
    display: block; padding: 1rem .75rem; border-right: 1px solid var(--chrome-border);
    background: var(--chrome); min-height: calc(100vh - 57px);
    position: sticky; top: 57px; align-self: start;
  }
  .sidebar a {
    display: flex; align-items: center; gap: .6rem; min-height: var(--tap);
    padding: 0 .75rem; border-radius: var(--radius-sm);
    color: var(--text); text-decoration: none; font-size: .95rem;
  }
  /* Any current item, not only a current page: the budget switcher marks itself
     aria-current="true", which is correct for something that is not a page — and
     was invisible while this rule only matched "page". */
  .sidebar a[aria-current] { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
  /* The selected budget gets a bar as well as a colour, so the distinction does
     not rest on hue alone (A2). */
  .sidebar a[aria-current="true"] { box-shadow: inset 3px 0 0 var(--accent); }
  .sidebar a:hover { background: var(--chrome-2); }
  .sidebar .group-label {
    font-size: .72rem; text-transform: uppercase; letter-spacing: .06em;
    /* Measured on the chrome, not on a card: --text-faint is 3.8:1 there. */
    color: var(--chrome-muted); padding: 1rem .75rem .25rem;
  }
}

/*
 * The budget switcher in the header — the phone's version of the sidebar's.
 * Hidden from 900px up, where the sidebar carries it and two of them would be
 * two controls for one choice.
 */
/*
 * N6 · One control for "whose money am I looking at", wherever it appears.
 *
 * The header and sidebar had a row of pills; Reports and Query asked the same
 * question with a dropdown, in a card, in different words. Same component now,
 * with one extra pill on the screens that offer every scope at once.
 */
.scope-switch { display: flex; gap: .25rem; flex-wrap: wrap; }
.scope-switch a {
  display: inline-flex; align-items: center; gap: .3rem; flex: 0 0 auto; min-height: 34px;
  padding: 0 .55rem; border-radius: var(--radius);
  border: 1px solid var(--chrome-border); background: var(--surface);
  color: var(--text-muted); text-decoration: none;
  font-size: .8rem; white-space: nowrap; max-width: 10rem;
  overflow: hidden; text-overflow: ellipsis;
}
.scope-switch a[aria-current="true"] {
  background: var(--accent-soft); color: var(--accent);
  border-color: var(--accent); font-weight: 600;
}

/* The header's copy of it, which has a phone's constraints to live under. */
.budget-switch {
  margin-left: .6rem;
  /* It is the point of the header on a phone, so it does not give up its
     width to anything else: the brand and the member name shrink first. */
  flex: 0 1 auto; min-width: 0; flex-wrap: nowrap;
  overflow-x: auto; scrollbar-width: none;
}
.budget-switch::-webkit-scrollbar { display: none; }
@media (min-width: 900px) { .budget-switch { display: none; } }

/*
 * The bottom bar carries Add on a phone; the header's copy is for desktop.
 * Scoped to the header so it outranks the .button display rule, which is defined
 * further down the sheet — at equal specificity the later rule wins, which is how
 * this hid nothing at all on the first attempt.
 */
@media (max-width: 899px) { .app-header .header-add { display: none; } }

/* A sparkline is a decoration beside a figure. The figure comes first. */
@media (max-width: 560px) { .sparkline { display: none; } }

/* Mobile bottom bar — five items, Add prominent (03 §2) */
.bottom-nav {
  position: fixed; bottom: 0; left: 0; right: 0; z-index: 30;
  display: grid; grid-template-columns: repeat(5, 1fr);
  background: var(--chrome); border-top: 1px solid var(--chrome-border);
  padding-bottom: env(safe-area-inset-bottom);
}
@media (min-width: 900px) { .bottom-nav { display: none; } }
body:has(.bottom-nav) main { padding-bottom: 5.5rem; }
.bottom-nav a {
  min-height: var(--tap); display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: .1rem;
  text-decoration: none; color: var(--chrome-muted); font-size: .68rem; padding: .35rem 0;
}
.bottom-nav a[aria-current="page"] { color: var(--accent); font-weight: 600; }
.bottom-nav .nav-icon { font-size: 1.15rem; line-height: 1; }
.bottom-nav .add a { color: var(--accent); }

/* ---------------------------------------------------------------------------
   Controls
   --------------------------------------------------------------------------- */
button, .button {
  font: inherit; font-weight: 600; cursor: pointer;
  min-height: var(--tap); padding: .5rem 1rem;
  border-radius: var(--radius-sm); border: 1px solid var(--border-strong);
  background: var(--surface); color: var(--text);
  display: inline-flex; align-items: center; justify-content: center; gap: .4rem;
  text-decoration: none;
}
button:hover, .button:hover { background: var(--surface-2); }
.button-primary { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }
.button-primary:hover { filter: brightness(1.08); background: var(--accent); }
.button-danger { color: var(--danger); border-color: var(--danger); }
.button-quiet { border-color: transparent; background: transparent; }
.button-quiet:hover { background: var(--surface-2); }
.button-small { min-height: 34px; padding: .25rem .6rem; font-size: .85rem; }
/*
 * Controls on one line share a height.
 *
 * An input is 44px (A1's tap target) and a small button is 34px, so every inline
 * form — rename, set a target, call it even — put a button ten pixels short of
 * the box beside it. On its own each is deliberate; together they read as a
 * misprint. A hidden input does not count: the reorder arrows are a row of small
 * buttons and are meant to stay small.
 */
.row:has(.field) > button.button-small,
.row:has(.field) > .button.button-small,
form.row:has(input:not([type="hidden"]), select, textarea) > button.button-small,
form.row:has(input:not([type="hidden"]), select, textarea) > .button.button-small {
  min-height: var(--tap);
}
button[disabled] { opacity: .55; cursor: not-allowed; }

input, select, textarea {
  font: inherit; color: var(--text); background: var(--surface);
  border: 1px solid var(--border-strong); border-radius: var(--radius-sm);
  padding: .5rem .65rem; min-height: var(--tap); width: 100%;
}
input[type="checkbox"], input[type="radio"] { width: auto; min-height: 0; accent-color: var(--accent); }
label { display: block; font-size: .85rem; font-weight: 600; color: var(--text-muted); margin-bottom: .25rem; }
.field { margin-bottom: .9rem; }
.field-hint { font-size: .8rem; color: var(--text-faint); margin-top: .25rem; font-weight: 400; }
fieldset { border: 1px solid var(--border); border-radius: var(--radius); padding: .9rem; margin: 0 0 1rem; }
legend { font-weight: 600; font-size: .9rem; padding: 0 .35rem; }

/* Amounts get the numeric keypad with a decimal (A7) via inputmode in markup. */
/*
 * An amount is set larger because it is the figure you check before committing —
 * but a bigger font made the box taller than everything beside it, so every row
 * holding one sat 4px out of line. The type stays large; the box matches.
 */
.amount-input {
  font-variant-numeric: tabular-nums; font-size: 1.25rem;
  line-height: 1.2; padding-block: .35rem;
}

/* B87 · The budget filter. Sticks under the Ready-to-Assign bar so it stays
   reachable while scrolling a long grid on a phone. */
.budget-filter {
  display: flex; gap: .6rem; align-items: center; flex-wrap: wrap;
  margin-bottom: .75rem;
}
.budget-filter input[type="search"] { flex: 1 1 12rem; min-width: 0; }
.budget-filter-toggle {
  display: flex; align-items: center; gap: .35rem;
  font-size: .85rem; color: var(--muted); white-space: nowrap;
}
.budget-filter [data-budget-filter-count] { flex-basis: 100%; margin: 0; }

/* A long read: the legal pages. Measure capped for readability, and headings
   given room so the document scans rather than runs together. */
.prose-page { max-width: 44rem; margin: 2rem auto; padding: 0 1rem; }
.prose-page h2 { margin-top: 2rem; }
.prose-page li { margin-bottom: .4rem; }
.prose-page code { word-break: break-all; }
.prose-page table { margin: 1rem 0; }

/* ---------------------------------------------------------------------------
   Cards, tables, chips
   --------------------------------------------------------------------------- */
.card {
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 1rem; margin-bottom: 1rem;
}
.card-tight { padding: .75rem; }
.card h2 { margin-top: 0; }

.stack > * + * { margin-top: .75rem; }
/*
 * B118 · Rows wrap, and their children may shrink.
 *
 * A flex item will not go narrower than its content unless it is told it may,
 * so on a phone a row of "name, chips … figure, sparkline" pushed the figure
 * clean out through the right-hand edge of the card it sits in — the amount
 * clipped mid-digit, which on a page of balances is the worst possible thing to
 * truncate. Both halves of the fix are needed: a min-width of zero lets a child
 * shrink and ellipsise, and wrapping lets the row become two lines when even that
 * is not enough.
 */
.row { display: flex; gap: .75rem; align-items: center; flex-wrap: wrap; }
.row-between { display: flex; gap: .75rem; align-items: center; justify-content: space-between; flex-wrap: wrap; }
.row > *, .row-between > * { min-width: 0; }
/*
 * And once it has wrapped, the right-hand half stays on the right. Without this
 * a wrapped figure lands at the start of its new line, under the name it
 * belongs to but reading as if it belonged to nothing. The selector needs two
 * children before it fires, so a row with one child is left alone.
 */
.row-between > :first-child ~ :last-child { margin-left: auto; }
.grid-2 { display: grid; gap: .75rem; }
@media (min-width: 640px) { .grid-2 { grid-template-columns: 1fr 1fr; } }

/*
 * One split line: an envelope and the amount that goes to it. These are a
 * pair, not two fields, so they stay side by side at every width — stacked,
 * a three-line split reads as six unrelated controls and you cannot see the
 * figures line up to check them against the total.
 */
.split-line { display: grid; grid-template-columns: 1fr 7.5rem; gap: .5rem; align-items: end; }
.split-line > .field { margin-bottom: 0; }
.split-line .amount-input { text-align: right; }

table { width: 100%; border-collapse: collapse; font-size: .92rem; }
th, td { text-align: left; padding: .5rem .6rem; border-bottom: 1px solid var(--border); }
th { font-size: .78rem; text-transform: uppercase; letter-spacing: .04em; color: var(--text-faint); }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
/*
 * A table that scrolls sideways, and says so.
 *
 * Six columns of rupees do not fit a phone, so they scroll inside their card —
 * and a column clipped at the card's edge with no affordance looks like a
 * layout fault rather than an invitation. These are the standard scrolling
 * shadows: the content-anchored layers travel with the table and cover the shadow
 * when there is nothing more that way, so the hint appears exactly when there
 * is somewhere to go and never otherwise. No JavaScript, and nothing to keep
 * in step.
 */
.table-scroll {
  overflow-x: auto;
  background:
    linear-gradient(to right, var(--surface) 30%, transparent) left center / 2.5rem 100% no-repeat local,
    linear-gradient(to left, var(--surface) 30%, transparent) right center / 2.5rem 100% no-repeat local,
    radial-gradient(farthest-side at 0 50%, rgba(0, 0, 0, .16), transparent) left center / .7rem 100% no-repeat scroll,
    radial-gradient(farthest-side at 100% 50%, rgba(0, 0, 0, .16), transparent) right center / .7rem 100% no-repeat scroll;
}

.chip {
  display: inline-flex; align-items: center; gap: .3rem;
  font-size: .78rem; font-weight: 600; padding: .15rem .5rem;
  border-radius: 999px; background: var(--surface-2); color: var(--text-muted);
  white-space: nowrap;
}
.chip-positive { background: var(--positive-bg); color: var(--positive); }
.chip-warning  { background: var(--warning-bg);  color: var(--warning); }
/* UIQ-5 · An uncleared register row is quieter in its own text, not by opacity,
   which took every chip and amount in the row below AA with it. */
.row-uncleared > td { color: var(--text-muted); }
.chip-danger   { background: var(--danger-bg);   color: var(--danger); }
.chip-info     { background: var(--info-bg);     color: var(--accent); }

.amount { font-variant-numeric: tabular-nums; }
.amount-positive { color: var(--positive); }
.amount-negative { color: var(--danger); }
.muted { color: var(--text-muted); }
.faint { color: var(--text-faint); font-size: .85rem; }

/* ---------------------------------------------------------------------------
   Budget screen (S1)
   --------------------------------------------------------------------------- */
/* F3.6: RTA visible at all times, on every viewport, without scrolling. */
.rta-bar {
  position: sticky; top: 57px; z-index: 15;
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); padding: .85rem 1rem; margin-bottom: 1rem;
  box-shadow: var(--shadow);
}
.rta-figure { font-size: 2rem; font-weight: 700; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.rta-positive .rta-figure { color: var(--warning); }
.rta-zero     .rta-figure { color: var(--positive); }
.rta-negative .rta-figure { color: var(--danger); }
.rta-label { font-size: .8rem; font-weight: 600; color: var(--text-muted); }
.rta-secondary { font-size: .85rem; margin-top: .35rem; }

.month-switch { display: flex; align-items: center; gap: .35rem; }
/* An h1 that reads as a month, not as a page title: the size it always was. */
.month-switch .month-name {
  font-weight: 700; min-width: 9.5rem; text-align: center;
  font-size: 1rem; margin: 0; line-height: 1.3;
}
.month-switch a { min-width: var(--tap); min-height: var(--tap); display: inline-flex; align-items: center; justify-content: center; text-decoration: none; border-radius: var(--radius-sm); }
.month-switch a:hover { background: var(--surface-2); }

.category-group { margin-bottom: 1rem; border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; background: var(--surface); }
.category-group > summary {
  padding: .6rem 1rem; background: var(--surface-2); cursor: pointer;
  font-weight: 700; display: flex; align-items: center; gap: .6rem; min-height: var(--tap);
}
.category-group > summary::marker { color: var(--text-faint); }
.group-totals { margin-left: auto; display: flex; gap: 1rem; font-size: .82rem; font-weight: 600; color: var(--text-muted); }

.category-row {
  display: grid; gap: .25rem .75rem; padding: .6rem 1rem;
  border-top: 1px solid var(--border); align-items: center;
  grid-template-columns: 1fr auto;
}
@media (min-width: 760px) {
  .category-row { grid-template-columns: 1fr 7.5rem 7.5rem 8rem; }
}
.category-name { font-weight: 600; }
.category-name a { color: inherit; text-decoration: none; }
.category-name a:hover { text-decoration: underline; }
.category-meta { grid-column: 1 / -1; font-size: .8rem; color: var(--text-faint); display: flex; gap: .6rem; align-items: center; flex-wrap: wrap; }
@media (min-width: 760px) { .category-meta { grid-column: 1; } }
.category-balance { font-weight: 700; text-align: right; font-variant-numeric: tabular-nums; }
.assign-cell input { min-height: 38px; text-align: right; font-variant-numeric: tabular-nums; }

/* A2: the bar is reinforced by a text label, never colour alone. */
.target-bar { height: 5px; border-radius: 3px; background: var(--surface-2); overflow: hidden; max-width: 9rem; }
.target-bar > span { display: block; height: 100%; background: var(--positive); }
.target-bar.partial > span { background: var(--warning); }
.target-bar.unfunded > span { background: var(--border-strong); }

.state-overspent { background: var(--danger-bg); }
.state-overspent .category-balance { color: var(--danger); }

/* ---------------------------------------------------------------------------
   Messages
   --------------------------------------------------------------------------- */
.notice { border-radius: var(--radius); padding: .75rem 1rem; margin-bottom: 1rem; border: 1px solid transparent; font-size: .92rem; }
.notice-error   { background: var(--danger-bg);  color: var(--danger);  border-color: var(--danger); }
.notice-success { background: var(--positive-bg); color: var(--positive); border-color: var(--positive); }
.notice-info    { background: var(--info-bg); border-color: var(--accent); color: var(--text); }
.notice-warning { background: var(--warning-bg); color: var(--warning); border-color: var(--warning); }

/* OFFLINE-1 · What is waiting on this device, above every page while any is. */
.outbox-banner { margin: .75rem 1rem; color: var(--text); }
.outbox-banner p { margin: 0 0 .5rem; }
.outbox-list { margin: .5rem 0 0; padding-left: 1.1rem; }
.outbox-list li { margin-bottom: .35rem; overflow-wrap: anywhere; }
.outbox-actions { display: inline-flex; flex-wrap: wrap; gap: .5rem; align-items: center; margin-left: .5rem; }

.empty-state { text-align: center; padding: 2.5rem 1rem; color: var(--text-muted); }
.empty-state h2 { color: var(--text); }
.empty-state .empty-icon { font-size: 2.5rem; margin-bottom: .5rem; }

/* ---------------------------------------------------------------------------
   Explain popover (F25.10)
   --------------------------------------------------------------------------- */
.explain-link { font-size: .75rem; color: var(--text-faint); text-decoration: none; border-bottom: 1px dotted currentColor; }
.explain-link:hover { color: var(--accent); }
.explain-list { list-style: none; padding: 0; margin: 0; }
.explain-list li { padding: .6rem 0; border-bottom: 1px solid var(--border); font-size: .9rem; }
.explain-list li:last-child { border-bottom: none; }
.explain-when { color: var(--text-faint); font-size: .8rem; }

dialog {
  border: 1px solid var(--border); border-radius: var(--radius);
  background: var(--surface); color: var(--text); box-shadow: var(--shadow);
  padding: 1rem; max-width: min(560px, 94vw); width: 100%;
}
dialog::backdrop { background: rgba(0,0,0,.45); }

/* ---------------------------------------------------------------------------
   Charts (S15) — inline SVG, themed by --chart-* tokens
   --------------------------------------------------------------------------- */
.chart-donut { display: flex; align-items: center; gap: 1.25rem; flex-wrap: wrap; }
.chart-donut > svg { flex: 0 0 auto; }
.chart-wide { width: 100%; }
.chart-wide > svg { display: block; width: 100%; }

.chart-legend { list-style: none; margin: 0; padding: 0; min-width: 190px; flex: 1 1 190px; }
.chart-legend li {
  display: flex; align-items: baseline; gap: .5rem;
  padding: .3rem 0; border-bottom: 1px solid var(--border); font-size: .9rem;
}
.chart-legend li:last-child { border-bottom: none; }
.chart-legend-label { flex: 1 1 auto; color: var(--text); }
.chart-legend-value { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.chart-legend-value .faint { margin-left: .35rem; color: var(--text-faint); }

.chart-legend-inline {
  display: flex; flex-wrap: wrap; gap: .35rem 1rem;
  margin-top: .6rem; min-width: 0;
}
.chart-legend-inline li { border: none; padding: 0; font-size: .82rem; color: var(--text-muted); }

.chart-swatch {
  display: inline-block; width: 12px; height: 12px; border-radius: 3px;
  flex: 0 0 auto; vertical-align: middle; margin-right: .1rem;
}

.linkish {
  background: none; border: none; padding: 0; margin: 0; font: inherit;
  color: var(--accent); cursor: pointer; text-decoration: underline;
}
.linkish:hover { color: var(--text); }

.sparkline-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: .75rem 1rem; margin-top: .5rem; }
.sparkline-cell { display: flex; flex-direction: column; gap: .1rem; }
.sparkline-name { font-size: .8rem; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.chart-hbars { display: flex; flex-direction: column; gap: .5rem; }
.chart-hbar { display: grid; grid-template-columns: minmax(6rem, 34%) 1fr auto; align-items: center; gap: .6rem; }
.chart-hbar-label { font-size: .9rem; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chart-hbar-track { background: var(--chart-grid); border-radius: 4px; height: 12px; overflow: hidden; }
.chart-hbar-fill { display: block; height: 100%; border-radius: 4px; min-width: 2px; }
.chart-hbar-value { font-size: .85rem; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; color: var(--text-muted); }

.goal-ring-row { display: flex; align-items: center; gap: 1rem; }

.insight-list { list-style: none; margin: .25rem 0 0; padding: 0; }
.insight { display: flex; gap: .6rem; padding: .55rem 0; border-top: 1px solid var(--border); font-size: .95rem; }
.insight:first-child { border-top: none; }
.insight-mark { flex: 0 0 1.1rem; text-align: center; font-size: .8rem; line-height: 1.5; }
.insight-up .insight-mark { color: var(--danger); }
.insight-down .insight-mark { color: var(--positive); }
.insight-new .insight-mark { color: var(--accent); }
.insight a { margin-left: .35rem; white-space: nowrap; }

/* Overview dashboard (S16) */
.overview-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 1rem; margin-bottom: 1rem; }
.overview-grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 1rem; }
.overview-tile { display: flex; flex-direction: column; gap: .35rem; }
.overview-label { color: var(--text-muted); font-size: .85rem; text-transform: uppercase; letter-spacing: .03em; }
.overview-figure { font-size: 1.75rem; font-weight: 700; font-variant-numeric: tabular-nums; }
.overview-list { list-style: none; margin: .25rem 0 0; padding: 0; }
.overview-list li { display: flex; gap: .6rem; align-items: baseline; padding: .45rem 0; border-top: 1px solid var(--border); font-size: .92rem; }
.overview-list li:first-child { border-top: none; }
.overview-date { flex: 0 0 3.2rem; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.overview-items { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); }
.overview-list .amount { white-space: nowrap; }
.scope-tabs { display: flex; flex-wrap: wrap; gap: .4rem; }
/* A quiet disclosure under a card ("Edit or remove"): compact under a mouse. */
.summary-small {
  min-height: 36px; display: flex; align-items: center; cursor: pointer;
  color: var(--text-muted); font-size: .9rem;
}

/*
 * D5 · A finger gets the full tap target; a mouse keeps the compact rows.
 *
 * The small controls above are 34px (38px for an assign box) because on a
 * desktop a row of 44px buttons is a row of slabs. Under a thumb that is a miss
 * waiting to happen, and docs/screens.md promises 44px. So whenever the primary
 * pointer is coarse, everything that set a smaller min-height is lifted to
 * --tap. Last in the sheet, so it outranks those rules at equal specificity.
 */
@media (pointer: coarse) {
  .button-small,
  .scope-switch a,
  .assign-cell input,
  .summary-small {
    min-height: var(--tap);
  }
}

/* ---------------------------------------------------------------------------
   REVIEW-1 · The review queue: one card per imported row, the one in hand
   marked by a border and a word for screen readers (aria-current), never by
   colour alone. Buttons keep the full tap target at 390px.
   REVIEW-3 · The import preview's counts.
   --------------------------------------------------------------------------- */
.queue { list-style: none; margin: 0; padding: 0; display: grid; gap: .75rem; }
.queue-item {
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-sm);
  padding: .9rem 1rem; outline: none; scroll-margin: 4rem;
}
.queue-item.is-current, .queue-item:focus-visible {
  border: 2px solid var(--accent); padding: calc(.9rem - 1px) calc(1rem - 1px);
}
.queue-amount { font-size: 1.15rem; white-space: nowrap; }
.queue-actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: .6rem; }
.queue-actions > * { flex: 1 1 7rem; min-height: var(--tap); }
.queue-envelope { margin: .6rem 0 0; }
.queue-envelope input { width: 100%; }
.queue-transfer { margin-top: .5rem; }
.queue-transfer select { margin: .4rem .5rem .4rem 0; max-width: 100%; }
.queue-filters { display: grid; gap: .25rem .75rem; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); margin-top: .75rem; }
.queue-pair { display: flex; gap: .5rem; }
.queue-pair > span { flex: 1; min-width: 0; }
.queue-pair input { width: 100%; }
.queue-keys kbd, .queue-item kbd, .queue-undo kbd {
  font: inherit; font-size: .75rem; padding: 0 .3rem; border: 1px solid var(--border-strong);
  border-radius: 4px; color: var(--text-muted, inherit);
}
@media (pointer: coarse) { .queue-item kbd, .queue-undo kbd, .queue-keys { display: none; } }
.preview-counts { list-style: none; margin: 0; padding: 0; display: grid; gap: .5rem; }
.preview-count { display: flex; gap: .75rem; align-items: baseline; padding: .4rem 0; border-top: 1px solid var(--border); }
.preview-count > strong { min-width: 3.5rem; font-size: 1.25rem; }
.preview-count > span { display: flex; flex-direction: column; }
.preview-warn > strong { color: var(--warning); }

/* ---------------------------------------------------------------------------
   PRINT-1 · Paper

   Browser print and save-as-PDF, for the screens people take to an accountant,
   a lender or a drawer: the tax estimate, the reports, the month close, the net
   worth statement, a loan's schedule. Every screen gets the same treatment; the
   printable ones also offer a button.

   What prints is the document, not the app. The navigation, the header, the
   banners, every control and every message about something just done are
   screen furniture, and on paper they are noise at best — a "Saved" toast on a
   tax estimate reads as a claim about the estimate.

   Black on white whatever the theme: a dark theme printed as it stands is a
   page of toner, and a browser that drops backgrounds prints light text on
   nothing. Charts are the exception to black: two series in black are one
   series, so they keep the light theme's colours, which were chosen to hold AA
   against white, and are told to print them.
   --------------------------------------------------------------------------- */
/* FAMILY-1 · The family handbook: one entry per thing held, its facts in a
   grid that folds to one column on a phone. */
.handbook-entry { padding: .7rem 0; border-top: 1px solid var(--border); }
.handbook-section h2 + .handbook-entry { border-top: 0; padding-top: .25rem; }
.handbook-facts {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr));
  gap: .3rem .9rem; margin: .45rem 0 0;
}
.handbook-facts dt { font-size: .78rem; color: var(--text-faint); }
.handbook-facts dd { margin: 0; overflow-wrap: anywhere; }
.handbook-holdings { margin: .45rem 0 0; padding-left: 1.1rem; }
.handbook-holdings li { display: flex; flex-wrap: wrap; gap: .25rem .6rem; justify-content: space-between; }
.handbook-holding { border: 1px solid var(--border); border-radius: 8px; padding: .5rem .75rem; margin: 0 0 .6rem; }

.print-footer { display: none; }
.print-bar { float: right; margin: 0 0 .5rem .75rem; }
.print-button[hidden] { display: none; }

@page {
  margin: 14mm 12mm 16mm;
  @bottom-right {
    content: "Page " counter(page) " of " counter(pages);
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    font-size: 8pt; color: #444;
  }
}

@media print {
  :root, :root[data-theme], :root:not([data-theme]) {
    color-scheme: light;
    --bg:            #ffffff;
    --surface:       #ffffff;
    --surface-2:     #f1f1f1;
    --border:        #b8b8b8;
    --border-strong: #808080;
    --text:          #000000;
    --text-muted:    #2b2b2b;
    --text-faint:    #4a4a4a;
    --accent:        #1d5b9e;
    --accent-text:   #ffffff;
    --accent-soft:   #ffffff;
    --positive:      #1a6b3c;
    --positive-bg:   #ffffff;
    --warning:       #855600;
    --warning-bg:    #ffffff;
    --danger:        #a82424;
    --danger-bg:     #ffffff;
    --info-bg:       #ffffff;
    --chart-1: #2f6db0;
    --chart-2: #2f9e6f;
    --chart-3: #c9700f;
    --chart-4: #9b3fb5;
    --chart-5: #c0324c;
    --chart-6: #0f8b8d;
    --chart-7: #8a6d1f;
    --chart-8: #5a6b7a;
    --chart-grid: #dddddd;
    --chrome:        #ffffff;
    --chrome-border: #b8b8b8;
    --shadow:        none;
  }

  html, body { background: #fff !important; color: #000; }
  body { font-size: 10.5pt; line-height: 1.4; padding: 0; }

  /* Screen furniture. The digest and the banners included: a demo banner is
     true of the screen, and the footer below says where the sheet came from. */
  .banner, .app-header, .sidebar, .bottom-nav, .skip-link, .no-print, .digest,
  dialog, main > .notice[role="status"], [data-status], .explain-link,
  button, .button, form:not(.print-keep), details:has(form:not(.print-keep)),
  .budget-switch, .scope-switch a:not([aria-current="true"]) {
    display: none !important;
  }

  /* Which scope the figures are for is part of the document, so the selected
     pill stays, as words. */
  .scope-tabs .button.button-primary, .scope-switch a[aria-current="true"] {
    display: inline !important; border: 0; background: none; color: #000;
    padding: 0; min-height: 0; font-weight: 600;
  }
  .scope-tabs .button.button-primary::before { content: "Showing: "; font-weight: 400; }

  .with-sidebar { display: block; max-width: none; margin: 0; }
  main, .with-sidebar main { padding: 0 !important; margin: 0; max-width: none; }

  a { color: inherit; text-decoration: none; }
  /* Only links that leave the app: an internal path means nothing on paper,
     and printing one after every row would bury the figures. */
  main a[href^="http"]::after {
    content: " (" attr(href) ")"; font-size: 8.5pt; color: #2b2b2b; word-break: break-all;
  }

  .card {
    background: #fff; border: 1px solid #b8b8b8; box-shadow: none;
    padding: .6rem .75rem; margin-bottom: .6rem;
  }
  /* A card short enough to keep whole is kept whole. One holding a table may
     run on — a 240-row schedule cannot fit a page — and breaks between rows;
     the tax inputs run on too, between fields, rather than leave most of the
     first sheet blank. */
  .card:not(:has(table)):not(.print-keep):not(.handbook-section), .notice, .chart-donut, .chart-wide, svg,
  tr, li, .row-between, .field, .print-footer, .handbook-entry {
    break-inside: avoid; page-break-inside: avoid;
  }
  h1, h2, h3, summary { break-after: avoid; page-break-after: avoid; }
  thead { display: table-header-group; }
  tfoot { display: table-footer-group; }

  .table-scroll { overflow: visible !important; max-height: none !important; background: none; }
  table { font-size: 9.5pt; }
  th { color: #000; }
  /* Figures line up on the right, the way an accountant reads a column. */
  td.amount, th.amount, td.numeric, th.numeric { text-align: right; font-variant-numeric: tabular-nums; }

  /* The two regimes side by side, as on a wide screen: one sheet compares them. */
  .cards-2 { display: grid; grid-template-columns: 1fr 1fr; gap: .6rem; }
  .cards-2 > .card { margin-bottom: 0; }
  .pill { border: 1px solid #000; border-radius: 999px; padding: 0 .4rem; font-size: 8.5pt; margin-left: .3rem; }
  th, td { padding: .3rem .45rem; }

  .notice { background: #fff !important; color: #000 !important; border: 1px solid #000; }
  .chip { background: #fff !important; color: #000 !important; border: 1px solid #808080; }
  .rta-bar { position: static; box-shadow: none; }

  svg { max-width: 100%; }
  .chart-wide > svg { height: auto; }
  svg, .chart-swatch, .chart-hbar-track, .chart-hbar-fill, .target-bar, .target-bar > span {
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }

  /* Disclosures print open (the client script opens them on beforeprint), and
     their summary is a heading rather than a control. */
  details > summary { list-style: none; cursor: auto; }
  .linkish { color: #000; text-decoration: none; font-weight: 600; }
  details > summary::-webkit-details-marker { display: none; }

  /* The tax estimate's inputs are the figures it is arithmetic on: on paper
     they read as values, not empty-looking boxes. */
  .print-keep input:not([type="checkbox"]):not([type="radio"]), .print-keep select {
    border: 0; border-bottom: 1px dotted #808080; border-radius: 0; background: none;
    padding: 0; min-height: 0; width: auto; font-weight: 600; color: #000;
  }
  .print-keep .field { margin-bottom: .5rem; }

  /* HARVEST-1 · The caveats belong with the figures they qualify: a sheet
     carrying "sell up to" without "not advice" beneath it is the wrong sheet. */
  .harvest-caveats { break-inside: avoid; page-break-inside: avoid; break-before: avoid; }
  .harvest .table-scroll { break-after: avoid; }

  .print-footer {
    display: block; margin-top: 1.25rem; padding-top: .4rem;
    border-top: 1px solid #000; font-size: 8.5pt; color: #2b2b2b;
  }
  .print-footer p { margin: 0; }
  .print-footer .print-caveat { color: #000; font-weight: 600; margin-top: .15rem; }
}

/* ---------------------------------------------------------------------------
   MOBILE-1 · The budget screen on a phone, and the chrome around it.

   Measured at 390px before this block: a 311px Ready to Assign card pinned
   under an 61px header and over a 49px bottom bar left room for about three
   envelopes; each envelope row was 120px; the demo banner was three lines; the
   amount boxes changed width row to row with the balance beside them. Every
   rule here is screen-only and phone-only (or touch-only), so desktop and
   paper are exactly what they were.
   --------------------------------------------------------------------------- */
.rta-narrow, .spent-inline, .banner-short, .member-initial { display: none; }
/* The wide card's right-hand column, as its inline styles used to set it. */
.rta-aside { text-align: right; }
.rta-aside .rta-chip { margin-bottom: .35rem; }
@media screen and (max-width: 759px) {
  .rta-wide, .spent-wide, .banner-long { display: none; }
  .rta-narrow { display: block; }
  .spent-inline, .banner-short { display: inline; }

  .banner-demo { padding: .35rem 1rem; font-size: .8rem; font-weight: 500; }

  /* The pinned part: the figure and its wording, nothing else. */
  .rta-bar { padding: .55rem 1rem; margin-bottom: .6rem; }
  .rta-bar .row-between { display: block; }
  .rta-figure { font-size: 1.6rem; line-height: 1.15; }
  .rta-bar .rta-secondary { margin-top: .15rem; }

  /* What used to be pinned with it now scrolls, left-aligned, one idea a line. */
  .rta-details { margin: 0 0 1rem; padding: 0 .25rem; }
  .rta-details .rta-chip { display: inline-flex; margin: 0 .35rem .35rem 0; }
  .rta-details .rta-secondary { margin: .3rem 0 0; }
  .rta-actions { display: grid; grid-template-columns: 1fr 1fr; gap: .5rem; margin-top: .75rem; }
  .rta-actions .button { width: 100%; min-height: var(--tap); justify-content: center; text-align: center; }

  /* One envelope: name and balance on a line, then its status beside a
     fixed-width amount box, so every box lines up down the page. */
  .category-row {
    grid-template-columns: minmax(0, 1fr) 7.5rem;
    grid-template-areas: "name balance" "meta assign";
    gap: .2rem .75rem; padding: .5rem 1rem;
  }
  .category-name { grid-area: name; min-width: 0; }
  .category-balance { grid-area: balance; }
  .category-meta { grid-area: meta; gap: .15rem .5rem; }
  .assign-cell { grid-area: assign; }
  .assign-cell input { width: 100%; }
  /* The chip and "₹x of ₹y" say what the bar says, in less room. */
  .category-meta .target-bar { display: none; }
  /* The balance is the figure a row is read for: full size, in the row's own
     colour (red when overspent), not the faint small print of an explain link. */
  .category-balance .explain-link { font-size: .95rem; color: inherit; }
  .rta-actions .button { font-size: .9rem; padding-left: .5rem; padding-right: .5rem; }

  .category-group { margin-bottom: .75rem; }
  .category-group > summary { flex-wrap: wrap; row-gap: .1rem; }
  .group-totals { gap: .75rem; }

  /* The scope switch already names the member; the account link is an initial. */
  .member-link { padding: 0 .2rem; }
  .member-name { display: none; }
  .member-initial {
    display: inline-flex; align-items: center; justify-content: center;
    width: 2rem; height: 2rem; border-radius: 50%;
    background: var(--accent-soft); color: var(--accent); font-weight: 700;
  }
}
@media screen and (max-width: 480px) {
  .card { padding: .75rem; }
  .overview-grid .card { margin-bottom: 0; }
  .overview-label { text-transform: none; letter-spacing: 0; }
}
/* A finger gets 44px on the links inside budget rows too, without making the
   rows taller: the padding is taken back by an equal negative margin. */
@media (pointer: coarse) {
  .category-name a,
  .category-balance .explain-link,
  .rta-bar .explain-link,
  .rta-details .rta-chip a {
    display: inline-block; padding: .75rem 0; margin: -.75rem 0;
  }
  /* The padding would carry a border-bottom 12px under the figure. */
  .category-balance .explain-link,
  .rta-bar .explain-link {
    border-bottom: none; text-decoration: underline dotted; text-underline-offset: 3px;
  }
  .budget-filter-toggle { min-height: var(--tap); }
  .budget-filter-toggle input { width: 1.25rem; height: 1.25rem; }
  .app-header .brand { min-width: var(--tap); min-height: var(--tap); justify-content: center; }
}
`;
