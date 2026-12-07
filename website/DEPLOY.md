# Deploying the website

The site is static: HTML, three shared stylesheets (`tokens.css`, `base.css`
and `style.css`, linked in that order) plus one per page, one script, images and fonts. Any
static host serves it. Nothing here needs a build step.

```
pathayam.app         →  this directory, on a static host
demo.pathayam.app    →  the application itself, in DEMO_MODE
```

---

## 1 · Make the request button live

Until this is done, the button shows a message and sends nothing: `site.js`
checks `WAITLIST_ENDPOINT` and says *"Requests are not connected yet, so
nothing was sent."* This is deliberate, so an address is never lost without
the person knowing.

The button says *Request an instance*. Requests are reviewed, and the instance
is provisioned once the plan is agreed. The identifiers in the code still say `waitlist` (the
sheet, its columns and `WAITLIST_ENDPOINT`) on purpose, so the existing
sheet keeps working and no row already collected is orphaned by a rename.

The whole backend is a Google Sheet plus a bound Apps Script
([`waitlist.gs`](waitlist.gs)). No server, no database, no form service holding
the list.

1. **Create the sheet.** A new Google Sheet. Rename the first tab to exactly
   `Waitlist`. The script looks for that name and will create it if missing,
   but matching it keeps the setup clear.

2. **Add the script.** In that sheet: **Extensions → Apps Script**. Delete the
   placeholder `myFunction`, paste the entire contents of
   [`waitlist.gs`](waitlist.gs), and save.

3. **Run `setUpSheet` once.** Choose it in the function dropdown and press Run.
   Google asks for permission the first time; grant it. This writes the bold,
   frozen header row: `Joined (IST) · Email · Tier · Page · Source`. Skipping
   this still works, but the columns arrive unlabelled.

4. **Deploy as a web app.** **Deploy → New deployment → Web app**.

   | Setting | Value | Why |
   |---|---|---|
   | Execute as | **Me** | The script writes to *your* sheet. |
   | Who has access | **Anyone** | The browser posts without a Google account. |

   Copy the `/exec` URL it gives you. It ends in `/exec`, not `/dev`. The
   `/dev` URL only works while you are signed in, which is the usual reason a
   deployment appears to work for you and for nobody else.

5. **Put the URL in the site.** In [`site.js`](site.js), set:

   ```js
   var WAITLIST_ENDPOINT = "https://script.google.com/macros/s/AKfy…/exec";
   ```

   Republish the site.

### Checking it worked

Submit a real address on the live site, then look at the sheet. A row should
appear within a second or two.

Two things to know before you rely on what the page tells you:

- The request is sent `mode: "no-cors"`, because Apps Script sends no CORS
  headers. The response is therefore **opaque**: the page says "You are on the
  list" when the request *left the browser*, not when the row was written.
  Check the sheet, not the message.
- A submission whose hidden `company` field is filled is dropped silently. That
  field is a bot trap no human sees, so anything filling it is not a person.

### Re-deploying after an edit

Apps Script serves the **deployed** version, not the saved one. After editing
`waitlist.gs`: **Deploy → Manage deployments → edit → Version: New version →
Deploy**. Editing without redeploying is the usual reason a change appears to
do nothing.

### What the sheet holds

An email address, the tier the person was looking at, the page they submitted
from, and an IST timestamp. Nothing that identifies a device: no IP, no
cookie. Duplicate addresses are updated in place rather than appended, so the
sheet stays a list of people rather than a log of clicks. This matches what
[`privacy.html`](privacy.html) promises; if you change the script to store
more, change that page too.

---

## 2 · Before the site goes public

### Fill in the legal placeholders

[`privacy.html`](privacy.html) and [`terms.html`](terms.html) carry facts only
you can supply. Each is wrapped in a dashed gold `TODO` chip, so they are
easy to spot on the rendered page. Search both files for `class="todo"`:

| Placeholder | Needed for |
|---|---|
| `[LEGAL ENTITY NAME]`, `[REGISTERED ADDRESS]` | Both pages. Who the contract is with. |
| `[GRIEVANCE OFFICER NAME]` | Required under the DPDP Act and the IT Rules. |
| `[HOSTING PROVIDER]`, `[HOSTING PROVIDER AND REGION]`, `[N]` days | Privacy: sub-processors and log retention. |
| `[PAYMENT PROCESSOR]` | Both pages. |
| `[INCLUSIVE / EXCLUSIVE]` of GST | Terms: pricing. |
| `[CITY]` | Terms: jurisdiction. |
| `[LINK TO THE PUBLIC REPOSITORY]` | Terms: where the licence text lives, once the repository is public. |

Have a lawyer read both pages before taking any payment. They are written
to be accurate about what the software does (the part that is hard to
get right), but they are not legal advice, and taking money for a service in
India brings in consumer protection, GST and the DPDP Act all at once.

### Set up the domains

| Host | Serves | Notes |
|---|---|---|
| `pathayam.app` | this directory | Static. Redirect `www` to the apex. |
| `demo.pathayam.app` | the app, `DEMO_MODE=1` | Resets on every wake from idle; re-seeded every Wednesday 04:00 IST. The data is public. |

Serve both over HTTPS and redirect HTTP. `BASE_URL` on the demo must be exactly
`https://demo.pathayam.app`, because sign-in redirects and cookie scoping depend
on it.

Every app instance, the demo and each hosted household alike, needs its own
`SECRETS_KEY`, set once as a Fly secret:

```bash
fly secrets set SECRETS_KEY="$(openssl rand -base64 32)" -a <app>
fly secrets list -a <app>   # SECRETS_KEY is listed
```

It seals stored Google client secrets and Gmail refresh tokens (Gmail on every
plan with the household's own Google keys). The demo has one; `DEMO_MODE`
refuses Gmail regardless. See [docs/operations.md](../docs/operations.md#on-flyio).

An instance that stops when idle wakes only when someone opens it, so the
hourly wake workflow (`.github/workflows/wake.yml`) calls each one's
`/healthz` to let its scheduled work run. It reads the `WAKE_URLS` repository
secret (Settings → Secrets and variables → Actions → Secrets → New repository
secret, never a variable): one base address per line, each hosted household
and `https://demo.pathayam.app` included. Until it is set, the workflow wakes
nothing and logs a warning. See
[docs/operations.md](../docs/operations.md#waking-on-demand-instances).

Recommended response headers for the static site:

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://script.google.com; form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: same-origin
Strict-Transport-Security: max-age=31536000; includeSubDomains
```

`connect-src` has to allow `script.google.com` once requests are live: the
form is submitted with `fetch`, so that directive is the one that governs it.
Without it the browser blocks the request and the page reports a failure it
cannot explain.

### Submit the sitemap

[`sitemap.xml`](sitemap.xml) lists every page at its canonical URL, and
[`robots.txt`](robots.txt) points at it. That is how a crawler finds the list
without being told, and how new pages get picked up between submissions.

In [Google Search Console](https://search.google.com/search-console): add
`pathayam.app` as a **Domain** property (verified by a DNS TXT record, so it
covers `https`, `http` and every subdomain at once), then **Sitemaps** →
enter `sitemap.xml` → Submit. Once only; after that the file is re-read on
Google's own schedule.

Both files are plain static assets in this directory, so they deploy with
everything else. `src/web/sitemap.test.ts` fails if a page is added, renamed or
removed without the sitemap following. Otherwise nothing would report the
problem, and the first sign would be a page that never appears in search.

### Link previews

Every page has a canonical link, Open Graph and Twitter card tags, and one
shared preview image, [`img/og.png`](img/og.png) (1200 by 630: the headline
beside the budget screen). The tags use absolute `https://pathayam.app/` URLs,
because a chat app or Product Hunt fetches them from outside the site. A new
page needs the same block in its head; `src/web/website.test.ts` fails until
it has one. To check a page once it is live, paste its address into a chat or
the [LinkedIn Post Inspector](https://www.linkedin.com/post-inspector/).

### Check nothing leaks

The site loads no third-party resource: fonts are served from
[`fonts/`](fonts/) and there is no analytics, no tag manager and no embed. Keep
it that way: `privacy.html` states this explicitly. To confirm after a
change, open any page and run:

```js
performance.getEntriesByType("resource").filter(r => !r.name.startsWith(location.origin))
```

An empty array is the expected answer.

### It will not be empty: Cloudflare's analytics

**Cloudflare Web Analytics is on, deliberately.** It injects

```
https://static.cloudflareinsights.com/beacon.min.js/…
```

into HTML at the edge, so it appears in no file here and the workflow's
third-party guard cannot see it. It is also served **only to real browsers**:
every `curl` check passes, including one sent with a browser's User-Agent.

That is why it is documented here: nothing in this repository, and no
check that fetches a page with a script, will tell you it is there. A headless
browser collecting console errors is what found it.

What it means in practice:

| | |
|---|---|
| **pathayam.app** | No CSP, so the beacon runs. Visits are counted. Disclosed in [`privacy.html`](privacy.html#website). |
| **demo.pathayam.app**, and any hosted instance | The app sends `script-src 'self'`, so the same injected script is **blocked before it executes**. Nothing is sent. It does log two console errors per page, which is the visible cost of leaving it on. |

To remove it, turn it off in the Cloudflare dashboard for the zone
(**Web Analytics**, the automatic or "Browser Insights" setup) and put back
the "no analytics" wording in `privacy.html`. Do not instead add the host to
the app's CSP: that would let it run on the pages holding somebody's money,
which is the one place it is currently guaranteed not to.

### Also on: Cloudflare JavaScript Detections

Bot Management's **JavaScript Detections** is on for the zone, deliberately
(the owner, 02-12-2026). Like the analytics beacon it is injected at the edge, and it
may set the `cf_clearance` cookie. [`privacy.html`](privacy.html#website) and
[`terms.html`](terms.html#site) disclose it. If it is ever turned off, remove
those sentences.

---

## 3 · Publishing

The site publishes itself from GitHub. `.github/workflows/pages.yml` copies this
directory to GitHub Pages on every push to `main` that touches it.

**One-time setup, and it is not optional:** in the repository,
**Settings → Pages → Source → GitHub Actions**.

While the source is set to a branch, GitHub runs its own Jekyll build of the
repository root on every push, *in addition to* this workflow, and the Jekyll
build is what gets served. The symptom is that the site renders `README.md` as
its home page while this workflow reports success. Changing the source to GitHub Actions stops the
Jekyll build and serves the artifact this workflow uploads.

The workflow refuses to publish if either check fails:

- any legal page still contains a `TODO` placeholder;
- any file references a third-party host, which `privacy.html` promises it does
  not.

It first publishes at `https://flaxvin.github.io/Pathayam/`. Relative links
throughout mean the sub-path works as-is.

### Moving it to pathayam.app

1. At your DNS provider, for the apex `pathayam.app`:

   ```
   A     @   185.199.108.153
   A     @   185.199.109.153
   A     @   185.199.110.153
   A     @   185.199.111.153
   AAAA  @   2606:50c0:8000::153
   AAAA  @   2606:50c0:8001::153
   AAAA  @   2606:50c0:8002::153
   AAAA  @   2606:50c0:8003::153
   CNAME www flaxvin.github.io.
   ```

2. In **Settings → Pages**, set the custom domain and tick **Enforce HTTPS**
   once the certificate is issued. Setting it there makes GitHub commit a
   `CNAME` file to the repository root.

**`website/CNAME` has to exist as well.** This workflow uploads `website/` as
the artifact, and Pages reads `CNAME` from the artifact it serves. A file at
the repository root is not in it. Both files are committed and must stay in
step; changing the domain means changing both.

`demo.pathayam.app` is a separate host: the application itself, not this
directory. Point it at wherever the app runs and leave it out of DNS for Pages.

Re-run these after any change to the markup or the stylesheet: the
accessibility and contrast audit, and the horizontal-overflow sweep across
widths. Both live outside the repository; what they check is contrast against
actual backgrounds, tap-target size, heading order, duplicate ids, alt text,
and that no page scrolls sideways between 320px and 1920px.
