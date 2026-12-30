# Running Pathayam

Pathayam runs as one container with one SQLite file, and needs no external
service.

## Requirements

- Node 24 or newer, or Docker.
- A public origin for Google sign-in. The intended topology is a tunnel
  (Cloudflare Tunnel or equivalent) in front of a machine on a home network.

## From source

```bash
npm install
npm run dev
```

`npm run dev` runs the TypeScript sources directly with type stripping and
restarts on change. Without `BASE_URL` the origin defaults to
`http://localhost:$PORT`.

```bash
npm run typecheck    # tsc --noEmit
npm test             # the whole suite
npm run build        # compile to dist/
npm start            # build, then run dist/
```

### Demo data

```bash
DATA_DIR=./demo-data npm run demo
DATA_DIR=./demo-data DEMO_MODE=1 FEATURE_MULTI_CURRENCY=true npm run dev
```

Generates 36 months of a household of four using the same simulation the test
suite runs ([testing.md](testing.md)). `DEMO_MODE` adds a member picker to the
sign-in page. The household has a dollar account, a dirham account and a
Singapore savings account, so the demo image and demo.pathayam.app run with
`FEATURE_MULTI_CURRENCY=true`; without it those accounts keep their figures but
the currency controls are hidden. The seed also connects one AI app for the
signed-in member, read-only, so the Connect an AI page has a connection to show;
its tokens are discarded at seeding, so it cannot be used. It also fills in
the December features: the family handbook, a fifth person added view only
(pick Arjun at sign-in to see the app as a viewer does), employer shares with
vests and a foreign dividend, EPF member IDs, an NRE deposit with days in
India and a Form 121 hint, capital losses brought forward, a saved what-if,
gold jewellery, a chit fund, domestic help and a gift register. Everything in
it is invented.

The seeder refuses to run against a database that already contains accounts.

The demo image (`docker build --target demo`) bakes a seeded copy and restores
it on every boot, so nothing a visitor types outlives the machine. While it runs,
the database stops growing at `DEMO_DB_MAX_MB` (200 MB unless set), so a
visitor storing large text in a loop cannot fill the disk; past it every write
is refused with "The demo is full for now; it resets soon" until the next boot. The seed's
dates end on the day it ran, so on the first boot in a new IST month the
container seeds again before it starts (about twenty seconds, once) and keeps
that copy for the rest of the month. This step, `src/demo-boot.ts`, refuses to
run unless `DEMO_MODE` is on and the database has its pristine copy beside it
(`demo.sqlite` and `demo.seed.sqlite`), so it can never reach a household's own
database.

The hosted demo at demo.pathayam.app bakes this seed into its image and copies
it back over the database on every boot, so it resets whenever it wakes from
idle. The deploy workflow also rebuilds it every Wednesday at 04:00 IST, so the
seed's dates stay current between releases.

## Docker Compose

[`compose.yaml`](../compose.yaml) is the intended deployment. Put the settings
in a `.env` beside it:

```bash
BASE_URL=https://budget.example.com
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
SECRETS_KEY=...            # openssl rand -base64 32, once; keep it
HEARTBEAT_URL=https://hc-ping.com/...
```

```bash
docker compose up -d                  # production
docker compose --profile dev up       # development, with the login bypass
docker compose --profile seed up seed # a development household
docker compose --profile test up test # the suite and the typecheck
```

The production service binds to **loopback** (the tunnel reaches it, the LAN
does not), sets `TRUST_PROXY` (unless `.env` sets it otherwise), and mounts a named volume at `/data`. `BASE_URL`
is required and the stack refuses to come up without it.

The image builds in four stages: `deps`, `dev`, `build`, `runtime`. The
development login module exists in `dev` only. The `build` stage compiles, then
deletes both the compiled module and its source, then asserts the compiled file
is absent.

The container runs unprivileged, `/data` is the only writable path, and
`/healthz` doubles as the Docker health check.

Two variables are read by **compose**, not by the app: `PORT` chooses the host
port the production service publishes, and `DEV_PORT` does the same for the dev
profile (and sets its `BASE_URL`).

### Without compose

```bash
docker build -t pathayam .
docker run -d --name pathayam \
  -p 127.0.0.1:8080:8080 \
  -v pathayam-data:/data \
  -e BASE_URL=https://budget.example.com \
  -e GOOGLE_CLIENT_ID=... -e GOOGLE_CLIENT_SECRET=... \
  -e SECRETS_KEY="$(cat /path/to/secrets-key)" \
  -e TRUST_PROXY=true -e HEARTBEAT_URL=https://hc-ping.com/... \
  pathayam
```

### HTTPS without a proxy

Behind a Cloudflare Tunnel or a reverse proxy, HTTPS ends in front of the app
and none of this applies. A box that faces the internet directly can serve
HTTPS itself, with a Let's Encrypt certificate it gets and renews on its own:

```bash
BASE_URL=https://budget.example.com
TLS_ACME_DOMAIN=budget.example.com
TRUST_PROXY=false              # nothing is in front, so no proxy headers to believe
CLOUDFLARE_API_TOKEN=...       # Cloudflare token: Zone · DNS · Edit, this zone only
ACME_EMAIL=you@example.com     # optional
```

All four go in `.env`. In `compose.yaml`, uncomment the `443:8443` and
`80:8080` lines; nothing else in that file changes. `TRUST_PROXY=false` matters:
the app refuses to start with `TLS_ACME_DOMAIN` and `TRUST_PROXY` both on, and
says so in `docker compose logs pathayam`. With its own HTTPS the app is what
the internet connects to, so a forwarded-for header would be whatever the
caller typed, and the sign-in limit and the security log would believe it.
Without compose, leave `-e TRUST_PROXY=true` out of the `docker run` line.

The app proves the domain with a `_acme-challenge`
TXT record made through the Cloudflare API (the domain's DNS has to be on
Cloudflare; port 80 is not used for it), keeps the account key and certificate
in `/data/acme` (0600), checks every 12 hours and renews when fewer than 30
days are left. A renewed certificate is used for new connections at once;
nothing restarts and no connection is dropped. If a renewal fails it keeps the
current certificate, logs `tls renewal failed` with the days left, and tries
again with backoff.

Until the first certificate arrives (usually under a minute), the plain port
serves the app as before. After that it answers `/healthz` (the container's
health check) and the mail receiver's signed hand-offs (`/inbound/email` and
`/inbound/check`, which it sends to `http://pathayam:8080`), and redirects
everything else to `BASE_URL`.

Checks: `docker compose logs pathayam` shows `https listening`;
`curl -sI http://budget.example.com/` answers `308` with `Location: https://…`;
`openssl s_client -connect budget.example.com:443 -servername budget.example.com -brief </dev/null`
shows `Verification: OK`. Try it first with `ACME_DIRECTORY=staging`, then
empty it.

### On Fly.io

Settings go in as Fly secrets, which the app reads as environment variables.
Set `SECRETS_KEY` once per app, before anyone saves Google keys, and never
rotate it casually:

```bash
fly secrets set SECRETS_KEY="$(openssl rand -base64 32)" -a <app>
fly secrets list -a <app>        # check: SECRETS_KEY is listed
```

Fly ends HTTPS at its edge, so `TLS_ACME_DOMAIN` stays unset there. The forwarding address's mail receiver is the exception: it gets its own certificate ([forwarding.md](forwarding.md#tls-for-the-receiver)).

Set `kill_timeout = '15s'` at the top of each app's `fly.toml`, as the demo's
has. Fly kills a machine five seconds after asking it to stop unless told
otherwise, and the app allows requests under way eight seconds to finish
before it closes the database ([Updating](#updating)). Check:
`fly config show -a <app>` lists `kill_timeout`.

Setting a secret restarts the app's machines once. To take it back,
`fly secrets unset SECRETS_KEY -a <app>`; stored Google secrets and sealed
refresh tokens then cannot be opened, so members re-enter their keys and
reconnect Gmail. No budget data depends on it. Each hosted instance gets its
own key. The public demo (`pathayam-demo`) has one too, though `DEMO_MODE`
refuses Gmail regardless.

#### Waking on-demand instances

Every scheduled job is a timer inside the app's process: the backup and its
restore verification, price and exchange-rate refreshes, and on a hosted
instance the hourly privacy run that carries out due erasures. A machine Fly
has stopped for being idle (`auto_stop_machines`) runs none of them. So
[`.github/workflows/wake.yml`](../.github/workflows/wake.yml) asks each
on-demand instance for `/healthz` once an hour, and a second time about 100
seconds later. Fly's proxy starts the machine for the first request;
housekeeping (the backup and its restore check) runs a minute after start and
the privacy run ninety seconds after. The second request keeps the machine
from being counted idle before those have run. Fly stops it again some
minutes after the last request.

To confirm it on an instance, open its Health page a few minutes after a run:
the last restore verification should be no more than about seven hours old
(one is due every six, and a wake comes every hour).

**Set it up once, and again whenever an on-demand instance is added or
removed.** The workflow wakes nothing until `WAKE_URLS` is set: each hourly run
then ends with the warning "WAKE_URLS is empty, so no instance was woken."

1. In the GitHub repository, open **Settings → Secrets and variables →
   Actions**, stay on the **Secrets** tab, and choose **New repository
   secret** (or edit the existing `WAKE_URLS`).
2. Name it `WAKE_URLS`. As its value, give one base address per line, with no
   path: every on-demand hosted instance, and the demo, which is on demand too:

   ```
   https://household-name.pathayam.app
   https://demo.pathayam.app
   ```

   Spaces or commas between addresses also work, and a trailing slash is
   dropped. Always-on instances never stop and need no entry.
3. Run the workflow once from the **Actions** tab (*Wake on-demand instances*
   → *Run workflow*) rather than wait for the next hour.

It must be a **secret, never a repository variable**: an address can name a
household, and a variable is readable by everyone with access to the
repository. For the same reason the run log names each instance only by its
place in the list. Check: the run shows "instance N answered" and, about 100
seconds later, "instance N answered again" for every entry. An instance that
does not answer within a minute (one retry) is reported as an error naming its
entry number, and the others are still woken. A run takes a little over 100
seconds however many instances are listed. GitHub can
start a scheduled run some minutes late, and turns schedules off in a
repository with no activity for 60 days; turn it back on from the Actions tab
if that happens.

## Signing in

Three ways, and you need at least one:

| | Set | Notes |
|---|---|---|
| Password | `LOCAL_LOGIN=1` | No external service. On a household with no members, `/auth/first-run` creates the first one and sets their password; it 404s from then on. Members added later get theirs through a [password link](#password-links). |
| Any OIDC provider | `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | Authelia, Authentik, Keycloak, Zitadel. One issuer URL; the endpoints are discovered from it. `OIDC_LABEL` names the button. |
| Google | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Below. Also the deployment's own Gmail client when `FEATURE_GMAIL` is on. Not needed for Gmail when members bring their own keys (`FEATURE_GMAIL_BYO`). |

They can be on at once, and a member may have more than one. Passwords are scrypt
(`node:crypto`, no dependency added), stored in `member_passwords`, which is
in `NEVER_EXPORTED`, so a hash never travels in an export. Eight wrong guesses
locks that credential for fifteen minutes. The lock is per credential rather
than per IP, because a determined attacker can use more than one address.

`LOCAL_LOGIN` turning off does **not** disable a password that already exists.
Otherwise one environment variable would lock a household out of its own
ledger.

Change or set your own password at `/settings/password`. Changing an existing
one requires the current one, so a borrowed session is not a permanent
takeover, and signs out every other device the member is signed in on; the one
that made the change stays signed in.

### Password links

Somebody added to a household that signs in with passwords alone has no
password yet, and neither does somebody added back (removal clears it). On
Settings, beside each such member, **Make a password link** shows a one-time
link to send them: it opens signed out, lets them choose a password, and signs
them in. It works once and expires after 72 hours; making another replaces it.
The button is offered whenever password sign-in is (`LOCAL_LOGIN`, or any
password already set) and the member has none. With Google or OIDC on as well,
it gives them a second way in that does not depend on that service.

Two cases need whoever runs the server instead, and the button says so when it
refuses: a member who keeps private records (a private account, a personal
budget with anything in it, saved statement details, a connected mailbox, tax
figures), because whoever sets their password could read them; and a member
who has forgotten the password they have. Why is in
[security](security.md#password-links).

```bash
npm run password-link -- priya@example.com                     # dry run: who, and what would happen
npm run password-link -- priya@example.com --execute           # make the link and print it
npm run password-link -- priya@example.com --execute --reset   # forgotten password: clear it first
```

In the Docker image, `docker compose exec pathayam node dist/password-link.js
priya@example.com …` with the same flags.

It reads the same configuration as the app (`DATABASE_PATH` or `DATA_DIR`, and
`BASE_URL` for the link it prints) and can run while the app does. Without
`--execute` it changes nothing: it prints the member, whether they have a
password, their unused links, their sessions and what they keep privately, and
what it would do. With `--execute` it prints the same before and after, and the
link (once; only its hash is stored). For a member who has a password,
`--execute` alone is refused: `--reset` is what asks for that password to be
cleared, and it signs them out on every device too (their API tokens are left
alone; revoke those from their Settings if the password was compromised rather
than forgotten). Exit status: 0 done or dry run, 1 refused (no such member,
removed, a password without `--reset`), 2 a usage mistake.

## Single sign-on

Set `OIDC_ISSUER` to the provider's issuer URL. Everything else is read from
`{issuer}/.well-known/openid-configuration`, because pasting four endpoints into
environment variables makes a mistake more likely, and the resulting error
appears mid-redirect where it is hard to read. Register
`{BASE_URL}/auth/oidc/callback` as the redirect URI, and grant the `openid`,
`email` and `profile` scopes; members are matched by email address, so an
account with no email cannot sign in.

The ID token's issuer, audience and expiry are checked. Its **signature is
not**: the code is exchanged over TLS directly with the provider, so the
response came from it by construction, and verifying the signature would defend
only against somebody who can already MITM that connection. Because this is a
deliberate trade-off, it is documented here and in `auth/oidc.ts` rather than
left implicit.

## Google sign-in

1. Google Cloud console → APIs & Services → Credentials → OAuth 2.0 Client ID →
   **Web application**.
2. Authorised redirect URI: `https://your-origin/auth/google/callback`, exactly,
   including the scheme.
3. Put the client id and secret in the environment, and `BASE_URL` to match.

The first person to sign in becomes the household's first member. After that,
members are invited from Settings; an email that has not been invited is turned
away and the attempt is recorded. A member invited without a name is called by
the name the provider gives at their first sign-in.

Gmail ingestion is a **separate, later grant** with `gmail.readonly`, asked for
only when you turn it on and revocable from Settings.

### Gmail with your own Google keys

With `FEATURE_GMAIL_BYO` (on in every preset), a member pastes the client ID
and secret of a Google Cloud OAuth client they own into Settings → Gmail, for
themselves or for the whole household. A new connection uses, in order: the
member's own keys, the household's, then `GOOGLE_CLIENT_ID` when
`FEATURE_GMAIL` is on. A connection remembers which client issued its refresh
token and always renews under that one; if those keys are replaced or
removed, the fetch asks the member to reconnect.

The secret is sealed with AES-256-GCM under `SECRETS_KEY` and stored in
`gmail_clients`, which is in `NEVER_EXPORTED`. With `SECRETS_KEY` set, Gmail
refresh tokens are sealed too; a token stored before the key was set stays
readable and is sealed on the next connect. Without `SECRETS_KEY`, the
Settings form is replaced by a sentence asking the operator to set one, and
nothing is stored. Changing the key makes every sealed secret unreadable: the
household re-enters its keys and reconnects, and no budget data is affected.

The client needs `${BASE_URL}` as an authorised JavaScript origin and
`${BASE_URL}/gmail/callback` as an authorised redirect URI (Settings shows
both). Its consent screen must be **In production**; while it says *Testing*,
Google expires refresh tokens after seven days. The member-facing steps are
in the guide: <https://pathayam.app/guides.html#gmail-keys>.

## Configuration

Everything the app reads, and nothing it does not:

| Variable | Default | Notes |
|---|---|---|
| `BASE_URL` | `http://localhost:$PORT` | The public origin, exactly. OAuth redirects, cookie scoping and the same-origin write check all depend on it. A write addressed to any other hostname (or this hostname on another port) is refused with 403 (only an IP address or `localhost` is accepted besides), so a reverse proxy must pass the original `Host` through, or set `X-Forwarded-Host` with `TRUST_PROXY`. |
| `GOOGLE_CLIENT_ID` | None | Required for Google sign-in. |
| `GOOGLE_CLIENT_SECRET` | None | |
| `SECRETS_KEY` | None | Seals stored credentials: a member's or the household's own Google client secret, and Gmail refresh tokens. At least 32 characters (`openssl rand -base64 32`); shorter refuses to start. Keep it outside the data volume (a Fly secret). Unset, own Google keys cannot be saved. |
| `INBOUND_DOMAIN` | None | The forwarding address's domain, for example `in.example.com`: what the mail receiver answers for. A value that is not a mail domain stops startup. See [forwarding.md](forwarding.md). |
| `INBOUND_ROUTE` | None | This household's prefix on a receiver shared by several (`hh1` makes `hh1.<token>@…`). Empty when the receiver serves this instance alone. Letters and digits, at most 32. |
| `INBOUND_SECRET` | None | Signs each hand-off from the receiver; the receiver's `MX_ROUTES` entry carries the same value. At least 32 characters (`openssl rand -base64 32`). Without it and `INBOUND_DOMAIN`, Settings says forwarding is not set up. |
| `PORT` | `8080` | |
| `TLS_ACME_DOMAIN` | None | Serve HTTPS with a Let's Encrypt certificate for this name, got and renewed by the app ([HTTPS without a proxy](#https-without-a-proxy)). Off unless set; `BASE_URL` must then be `https://` and `TRUST_PROXY` off, or the app refuses to start. |
| `HTTPS_PORT` | `443` | Where HTTPS listens when `TLS_ACME_DOMAIN` is set. Compose uses `8443` and publishes it as 443, because the container runs unprivileged. |
| `CLOUDFLARE_API_TOKEN` | None | Required with `TLS_ACME_DOMAIN` (and the mail receiver's `MX_TLS_ACME_DOMAIN`): a Cloudflare API token with *Zone · DNS · Edit* for the zone. A Fly secret or `.env`, never committed. |
| `CLOUDFLARE_ZONE_ID` | found by name | |
| `ACME_EMAIL` | None | Where Let's Encrypt writes about the certificate. |
| `ACME_DIRECTORY` | `production` | `production`, `staging` (untrusted certificates, for a first try) or an ACME directory URL. |
| `ACME_DIR` | `$DATA_DIR/acme` | The ACME account key and the certificates, each file 0600. |
| `HOST` | `0.0.0.0` | |
| `DATA_DIR` | `./data` | Where the database, backups and attachments live. |
| `DATABASE_PATH` | `$DATA_DIR/pathayam.sqlite` | |
| `BACKUP_DIR` | `$DATA_DIR/backups` | A folder of its own: the app refuses to start if it is the folder that holds the database (or one above it). Only the `budget-*.sqlite` files the app writes count as backups; anything else there is left alone. |
| `ATTACHMENT_DIR` | `$DATA_DIR/attachments` | |
| `SESSION_DAYS` | `30` | How long a session lasts from sign-in (absolute, not extended by use). 1 to 3650; anything else stops startup. |
| `LOG_LEVEL` | `info` in production | `debug`, `info`, `warn` or `error` (any case); anything else refuses to start. No financial value is ever logged. |
| `TRUST_PROXY` | `false` | Read the client IP and forwarded host from proxy headers. Set it behind a tunnel. The IP is the right-most `X-Forwarded-For` entry, so exactly one proxy hop is assumed (see security.md). `compose.yaml` turns it on unless `.env` sets it; from source and with `docker run` it is off unless set. Not together with `TLS_ACME_DOMAIN`: the app refuses to start with both. |
| `HEARTBEAT_URL` | None | **Set this.** Pinged on a *successful* verified restore. |
| `BACKUP_WEBHOOK_URL` | None | Alerted when a backup or its verification fails. |
| `ALPHA_VANTAGE_KEY` | None | Only for foreign shares, or an Indian one the exchange files cannot price; mutual funds and Indian shares and ETFs use keyless sources. |
| `BHAVCOPY_PRICES` | `true` | Price Indian shares and ETFs from NSE's and BSE's public end-of-day files. `false` makes no request to either exchange. |
| `PLAN`, `FEATURE_*`, `MAX_MEMBERS`, `BACKUP_RETENTION_DAYS` | `selfhost` | Which modules this instance offers and its limits. See [Plans and modules](#plans-and-modules). |
| `HOSTED` | on with a hosted `PLAN`, else off | Flaxvin runs this instance for a household and is its Data Fiduciary: the privacy notice, purpose consents, erasure requests and the security log switch on. `true`/`false`; anything else stops startup, and so does `true` with `DEMO_MODE`. See [Hosted instances and the DPDP Rules](#hosted-instances-and-the-dpdp-rules). |
| `GRIEVANCE_NAME` | `Grievance Officer, Flaxvin Technologies` | Who answers privacy questions and grievances, named on the notice. Hosted only. |
| `GRIEVANCE_EMAIL` | `privacy@pathayam.app` | Their address. Not an address stops startup. Hosted only. |
| `SECURITY_LOG_DAYS` | `365` | How long the security log keeps a row. 365 to 3650; below a year stops startup. Hosted only. |
| `AI_WRITE` | `off` | Whether an AI connection may change anything: `off`, `standard` or `full` (any case); anything else stops startup. See [Letting an AI make changes](#letting-an-ai-make-changes). |
| `MCP_ALLOWED_ORIGINS` | None | Comma-separated browser origins, besides `BASE_URL`'s, allowed to call `/mcp`. Connectors call from their servers and need none (ai.md). |
| `ADMIN_DEBUG` | `false` | Enables view-as-another-member, read-only by default, bannered. |
| `DEMO_MODE` | `false` | Bypasses authentication. Refuses to start alongside `DEV_LOGIN`, Google or OIDC credentials, or `LOCAL_LOGIN`, and against a database with passwords, linked Google accounts, a connected mailbox or a statement identity. |
| `DEMO_DB_MAX_MB` | `200` with `DEMO_MODE`, unset otherwise | The most the demo's database may grow to, in megabytes (`PRAGMA max_page_count` on the app's connection). A write that would pass it is refused with "The demo is full for now; it resets soon" (a 503 page, or `{"error": ...}` as JSON) instead of a server error, and nothing of it is kept. `0` or `off` removes the cap. Ignored without `DEMO_MODE`: a household's own database is never capped. |
| `DEV_LOGIN` | `false` | Local auth bypass. Absent from the production image; the app refuses to start with it in a production-shaped environment (production `NODE_ENV`, a public `BASE_URL`, Google or OIDC credentials, `LOCAL_LOGIN`). |

A disabled feature module **keeps its data**. Re-enabling restores it intact.

## Plans and modules

`PLAN` picks a preset. Each variable below that is set wins over the preset,
so `PLAN=solo` with `FEATURE_LOANS=true` is Solo with loans. Leave `PLAN`
unset and an instance is self-hosted: every module on except multi-currency,
and no limits. That is how every install before plans existed behaves, and
how the public demo runs.

A value the app cannot read stops it at startup with a message naming the
variable. That covers `PLAN=family`, `FEATURE_LOANS=flase` and
`MAX_MEMBERS=five`. A misspelt flag must not quietly switch a paid module on
or off. Flags take `true`/`false`, `1`/`0`, `yes`/`no` or `on`/`off`, in
any case.

### Limits

| Variable | selfhost | solo | household | power | Notes |
|---|---|---|---|---|---|
| `MAX_MEMBERS` | unlimited | 1 | 5 | unlimited | A whole number from 1 to 1000, or `unlimited` (or `0`). Adding a member, or adding back a removed one, is refused at the limit, and Settings shows no form to try. A household already over the limit, because its plan changed under it, keeps everyone and can only not add. A view-only member counts. |
| `BACKUP_RETENTION_DAYS` | 14 newest | 30 | 90 | 365 | Days, 1 to 3650, or `unlimited` (no age limit: the newest of each day is kept for good). Every backup from the last two days is kept, then the newest of each IST day back to the limit. The newest backup is never removed, however old. Unset on selfhost, the newest 14 backups are kept whatever their age (3.5 days at the six-hourly cadence). |

### Modules

| Variable | selfhost | solo | household | power | What switching it off removes |
|---|---|---|---|---|---|
| `FEATURE_LOANS` | on | off | on | on | `/loans`, the prepayment calculator, converting a card purchase to EMI, loan interest on Reports, the MCP `loans` and `loan_schedule` tools. |
| `FEATURE_FAMILY_LOANS` | on | off | on | on | `/family`, lending within the family. |
| `FEATURE_ASSETS` | on | off | on | on | `/portfolio` (CAS and SafeGold imports, gold jewellery, employer shares, SBI rates and the Schedule FA helper, valuations, allocation), `/net-worth`, `/fire`, the net-worth tile on Overview, price refreshes (no outbound calls at all), and the MCP `portfolio`, `realised_gains`, `net_worth` and `financial_independence` tools. |
| `FEATURE_DEPOSITS` | on | on | on | on | Deposit terms on accounts (`/accounts/:id/deposit`), maturities on Overview. A deposit is then worth its balance. |
| `FEATURE_INSURANCE` | on | on | on | on | `/insurance`, renewals on Overview, the 80C/80D suggestion on Tax, the MCP `insurance` tool. |
| `FEATURE_GOALS` | on | on | on | on | `/goals`, the MCP `goals` tool. |
| `FEATURE_TAX` | on | on | on | on | `/tax` (with Days in India at `/tax/residence`), an account's NRE, NRO or FCNR tag, the MCP `tax_estimate` tool. |
| `FEATURE_REPORTS` | on | on | on | on | `/reports`, `/query` and `/query.csv`. Search stays, at `/search`, without the CSV. |
| `FEATURE_SCHEDULES` | on | on | on | on | `/schedules`, `/forecast` and its what-ifs, "Will you make it?" and schedules due on Overview, the MCP `cashflow` and `forecast` tools. |
| `FEATURE_RULES` | on | on | on | on | `/rules` and the rule suggestions on Review. Rules already saved still categorise imports. |
| `FEATURE_ATTACHMENTS` | on | on | on | on | Receipts on a transaction. |
| `FEATURE_IMPORT_CSV` | on | on | on | on | Bank CSV import. |
| `FEATURE_IMPORT_PDF` | on | on | on | on | Statement PDF upload. |
| `FEATURE_IMPORT_BUDGET_APP` | on | on | on | on | YNAB and Actual Budget exports. `/import` itself goes only when all three import flags are off. |
| `FEATURE_GMAIL` | on | off | off | off | Connecting a mailbox with the deployment's own Google client (`GOOGLE_CLIENT_ID`). The hosted service never asks Google for mailbox access under its own name (privacy.html). |
| `FEATURE_GMAIL_BYO` | on | on | on | on | Connecting a mailbox with a Google client the member or household brings (Settings → Gmail, needs `SECRETS_KEY`). With `FEATURE_GMAIL` also off, `/gmail/*` and the card-digit prompts go. |
| `FEATURE_API_TOKENS` | on | off | on | on | `/tokens`. A token minted earlier gets 403 everywhere except `/mcp`, and works again when the flag comes back on. |
| `FEATURE_AI` | on | off | on | on | AI connections: `/mcp`, signing in from an AI app (`/oauth/*`, the `.well-known` metadata), Connect an AI (`/tokens/ai`) and `/export/analysis.json`. Existing connections stop answering. `/export.json` stays. |
| `FEATURE_FORWARDING` | on | off | off | off | The forwarding address (Settings → Forwarding address) and the receiver's hand-off, `/inbound/email`. A paid add-on on every hosted tier: set it to `true` for a household that bought it. Needs `INBOUND_*` and a receiver ([forwarding.md](forwarding.md)). |
| `FEATURE_CHIT_FUNDS` | on | on | on | on | `/ledgers/chits`. A chit's position stays in net worth with the flag off. |
| `FEATURE_DOMESTIC_HELP` | on | on | on | on | `/ledgers/help`. |
| `FEATURE_GIFT_REGISTER` | on | on | on | on | `/ledgers/gifts`, and "Record this as a gift" on a transaction. `/ledgers` goes when all three ledger flags are off. |
| `FEATURE_MULTI_CURRENCY` | off | off | off | off | A currency per budget, and accounts in another currency than their budget's ([accounts.md](accounts.md), Accounts in another currency). Off on every preset. Off, the currency pickers, Settings › Currencies, `/budgets/:id/currency`, `/accounts/:id/currency` and `/accounts/:id/revalue` go, a non-base currency is refused on every form, and pages and files are as they were. Turning it off after use leaves foreign accounts' frozen figures in the budget untouched. |

A module that is off **disappears**, as F28.2 requires. Its pages answer 404,
and nothing on any page links to them: the nav, the More page, the command
palette, dashboards and forms are all covered. Its data stays in the database,
untouched, and comes back when the flag does. The budget, accounts, cards,
transactions, Review, month close, reconciliation, search, the export, Health
and Settings are never gated.

Every combination is tested by walking the whole app with a simulated
three-year household that used every module (`src/web/plan-*.test.ts`). The
walks cover each preset, every module on, every module off, each flag off on
its own, and a pairwise covering array, so every pair of flags is walked in all
four on/off states. A walk fails on any 500, any page of a module that is off
answering anything but 404, any link or form pointing at a page that is off,
and any MCP tool listed for a module that is off.

### Letting an AI make changes

`AI_WRITE` is not a module and no preset sets it: every plan is read-only for
AI connections until an operator sets it on its own. It matters only with
`FEATURE_AI` on; with AI connections off everything under them is a 404
anyway.

| `AI_WRITE` | What a connection the member allowed to make changes may do |
|---|---|
| `off` (default) | Nothing. Every connection is read-only, the change tools are not listed, and the consent page and Connect an AI offer no "allow changes" box. |
| `standard` | File, split and write memos on transactions, and propose a payee's usual envelope (a rule waiting in Review). Adding a transaction, assigning money and recording a transfer leave a suggestion in Review that the member approves or rejects. |
| `full` | The same, and adding a transaction, assigning money and recording a transfer are made directly. |

A member still has to tick "allow changes" for each connection; without it a
connection is read-only whatever `AI_WRITE` says. Turning `AI_WRITE` back to
`off` makes every connection read-only at once (an app that signed in gets a
read-only token at its next hourly refresh; until then the tools are not
offered). Nothing is deleted. What a connection may and may not change, the
caps, and undoing are in [ai.md](ai.md#changes-an-ai-can-make).

## Backups, and being able to restore

The whole dataset is one SQLite file in an open format the `sqlite3` CLI reads
without this application. Copy it out whenever you like.

The scheduled job runs a minute after the app starts and every six hours
after that. A start within six hours of a verified backup skips it, so a
machine that is woken often (see [Waking on-demand instances](#waking-on-demand-instances))
does not pile up copies; a failed one is retried at the next start.

The scheduled job performs a restore **verification**: it restores the most
recent backup into a scratch database, opened read-only so the live database
cannot be affected, and compares record counts and magnitude totals across every
durable table. `src/ops/coverage.test.ts` asserts that every durable table is
included in that comparison.

- The result appears on the **health page**, which can also take a backup or
  run a verification on demand. A manual backup prunes as the job does, and is
  not taken within ten minutes of the newest backup: the notice says when that
  one was taken and when another can be, so repeated presses neither push out
  earlier days nor pile up copies. On the demo (`DEMO_MODE`) both buttons are refused: every visitor is
  signed in, and each is a full-database copy on a disk the reset never clears.
- A failure fires `BACKUP_WEBHOOK_URL`.
- A success pings `HEARTBEAT_URL`. Every other alert originates from the
  deployment, so a deployment that is down cannot raise one. Point
  `HEARTBEAT_URL` at a dead-man's-switch service that alerts on the ping's
  absence, with an expected interval of the schedule plus slack.

### Restoring

Stop the app, then:

```bash
docker compose exec pathayam node dist/restore.js --list
docker compose exec pathayam node dist/restore.js --latest
```

On a machine whose data folder does not exist yet (a new host restoring from
off-site copies), it makes the folder first.

It keeps the database it replaced as `pathayam.sqlite.replaced-<timestamp>`,
reads the restored copy back, and prints the control totals. After a crash the
last writes live only in the `-wal`; with `--force` that journal moves with the
kept copy and is folded into it, so the `.replaced` file holds everything up to
the crash. If the fold fails it says so, and the kept `-wal`/`-shm` stay beside
it. Keep the three together.

> **Do not copy a backup over the database file directly.** SQLite maintains
> `-wal` and `-shm` sidecar files, which persist after a crash. Replacing the
> database while they remain produces `database disk image is malformed` on the
> next query. `restore.ts` moves them aside with the replaced copy, in the correct order.

### Restoring from a JSON export

A household JSON export (`"format": "pathayam-export"`, with no `scope`) can be
loaded into an **empty** database instead of a SQLite backup. Make one from
the live database with `--to-json` (safe while the app runs; it never
overwrites a file). A member's own download from Settings is one member's view
and is refused here.

```bash
docker compose exec pathayam node dist/restore.js --to-json /data/household-export.json
docker compose exec pathayam node dist/restore.js --from-json /data/household-export.json
```

The rows load under the schema version the file records (`schemaVersion`;
older files load at this build's) and are then migrated forward, as a backup
would be. Before anything is kept, the loaded rows are checked against the
file's own `controlTotals` and for rows that point at records the file does not
hold; any difference and nothing is written (the work happens in a scratch file
beside the database). It refuses:

- **a member's own export** (`/export.json`, which carries a `scope`): it leaves
  out every other member's private accounts and budgets;
- **a database that already holds a household**: point `DATABASE_PATH` at a new
  file, or move the old one aside. An empty database the app created on a first
  start is kept as `<database>.replaced-<timestamp>`;
- **a database the app may still have open**: a non-empty `<database>-wal`, the
  same check as the SQLite restore. Stop the app first; `--force` overrides;
- a file from a newer schema than this build, or one whose tables or columns
  this build does not have.

Passwords, sessions, API tokens, statement identities and Gmail or forwarding
connections are never in an export, so each member signs in again with a
[password link](#password-links) or single sign-on.

## Updating

Take a backup first: **Back up now** on the health page, or let the scheduled
job run, and check that it verified. There is no way down: an older build
refuses a database a newer one has migrated, so going back a version means
restoring that backup (see [Restoring](#restoring)) and running the older
build against it. Anything entered after the backup is lost.

```bash
git pull
docker compose build pathayam
docker compose up -d pathayam
```

Stopping is bounded. On `SIGTERM` or `SIGINT` (what `docker compose up -d`,
`docker stop` and Fly send) the app takes no new connections and lets requests
under way finish. After eight seconds it closes any connection still open, for
example an upload from a phone that lost its signal, then closes the database
and exits. A second signal exits at once. The platform has to wait longer than
those eight seconds before it kills the process: `compose.yaml` sets
`stop_grace_period: 15s` (Docker's default of ten would also do), and
`fly.toml` sets `kill_timeout = '15s'` because Fly's default is five. With
`docker run`, the default ten seconds is enough.

Migrations run at startup, in order, inside transactions, each applied once.
There is no manual migration step. The app **refuses to start** against a
database written by a newer build rather than guessing at a schema it does not
know.

### Upgrading to 6.0.0

6.0.0 is a major release because some requests that 5.0.0 accepted are now
refused. The upgrade itself is the usual one above (take a backup first);
migration 0097 runs on its own at startup and rebuilds the `instruments` table
to allow the new holding kind *REIT or InvIT unit*. Some figures move after
it: AIS dividends bear at most 15% surcharge, a deposit closed during the year
counts its interest up to the day it closed, a senior citizen's projected
deposit interest takes 80TTB under the old regime, a loan prepayment no longer
counts toward the loan envelope's instalment target, and "Will you make it?"
and the forecast pay a card by its billing cycle and keep a bill missed in the
last few days as overdue. What is refused now, and what to do:

- **Holding money for next month above Ready to Assign plus what is already
  held**, with "Ready to Assign holds ₹…; hold that or less". Hold the figure
  it names, or assign less elsewhere first. Lowering a hold is always allowed.
- **A backdated loan prepayment from Ready to Assign** when any month from its
  date to the current one holds less than it needs, naming that month ("Ready
  to Assign in … has ₹…"). Assign the money in that month first, or pick an
  envelope that holds it.
- **Undoing the removal of a domestic-help pay entry** whose bank payment has
  since been brought in again. The payment is already counted once; leave the
  undo.
- **`restore.js --from-json` while the database's `-wal` is not empty**, the
  same check as the SQLite restore, since the app is most likely still running.
  Stop the app first; `--force` overrides.
- **The jewellery register, employer shares and Schedule FA for a view-only
  member.** These pages opened to viewers without anybody deciding it; a
  viewer still sees net worth, the portfolio and each holding.

A REIT or InvIT unit entered earlier as an ETF or "other" keeps its old tax
treatment, because an instrument's kind cannot be changed. Add it again under
*REIT or InvIT unit* to have it taxed under 111A/112A; see
[limitations.md](limitations.md).

### Upgrading to 5.0.0

5.0.0 is a major release because some requests that 4.0.0 accepted are now
refused. The upgrade itself is the usual one above (take a backup first);
migrations 0095 and 0096 run on their own at startup. Some figures move after
it: the tax estimate counts the FD and RD interest projected from a deposit's
terms (until an AIS is imported for the year), the financial independence
target leaves a loan prepayment out of the spending it is built on, and a card
statement is no longer marked paid by converting a later purchase to EMI.
What is refused now, and what to do:

- **A loan prepayment "from Ready to Assign" that holds less than the
  amount.** The prepayment is now assigned to the loan's envelope first, so it
  is refused with "Ready to Assign has ₹…, less than the ₹… this prepayment
  needs". Assign the money first, or pick an envelope that holds it.
- **Any undo that would move money on an account closed since**, whatever is
  being undone, with "Reopen it (or undo the close) first, then this." (for a
  loan, "Undo the close first"). Reopen the account, undo, then close it again.
- **s112A grandfathering from a stored 31-01-2018 price alone.** A share
  bought before 1 February 2018 is costed from the "Highest price on
  31-01-2018" entered on its holding page (the day's high, not its close).
  Until that is entered, its gain is listed as unplaced on the Tax page rather
  than taxed. A fund's stored NAV for that day still counts. See
  [limitations.md](limitations.md).
- **The demo's database past `DEMO_DB_MAX_MB`** (200 MB with `DEMO_MODE`,
  never capped otherwise): writes are refused with "The demo is full for now;
  it resets soon" until the next boot. A household's own instance is
  unaffected.

New in this release for operators: [restoring from a JSON
export](#restoring-from-a-json-export) (`restore.js --from-json` and
`--to-json`).

### Upgrading to 4.0.0

4.0.0 is a major release because some requests that 3.0.0 accepted are now
refused, since each gave wrong figures. No migration is added; the upgrade is
the usual one above (take a backup first). What is refused now, and what to
do:

- **Undo of a draw or a re-anchor on a loan closed since**, as an instalment
  already was. Undo the close first.
- **Undo of an advance or a repayment on a family arrangement closed since.**
  Reopen the arrangement first.
- **"Add to" on a hand-valued asset kept in another currency** with no
  exchange rate stored for the day and no new value typed. Type the asset's
  new value in its own currency, or let the daily rate refresh run first.

4.0.0 also reads many more bank alert emails, from Gmail and from the
forwarding address: see [money-in.md](money-in.md#gmail).

### Upgrading to 3.0.0

3.0.0 is a major release because some input that 2.10.0 accepted is now
refused: each of these gave wrong figures. The upgrade itself is the usual one
above (take a backup first); migration 0094 runs on its own at startup. Some
figures move a little after it, such as an EPF balance entered on the 1st of a
month, which now earns that month. What is refused now, and what to do:

- **Built-in HTTPS with `TRUST_PROXY` on.** A server with `TLS_ACME_DOMAIN`
  set and `TRUST_PROXY` on no longer starts, and says why in
  `docker compose logs pathayam`. Before upgrading, add `TRUST_PROXY=false` to
  `.env` (with `docker run`, leave out `-e TRUST_PROXY=true`). If a tunnel or
  reverse proxy in front ends HTTPS, empty `TLS_ACME_DOMAIN` instead and keep
  `TRUST_PROXY` on. See [HTTPS without a proxy](#https-without-a-proxy).
- **`/query.csv` with multi-currency on.** Once any row is in another currency
  the file gains `currency`, `own_amount` and `own_currency` columns, and
  `amount` for such a row is the base-currency figure at today's stored rate
  (empty when no rate is stored). A script that reads the file should find
  columns by their header names, and take the bank's own figure from
  `own_amount`. With `FEATURE_MULTI_CURRENCY` off the file is as before.
- **Import: a named empty file with pasted text.** A form post to `/import`
  that carries pasted text in `csv` and also a `csv_file` part with a file name
  and no bytes is refused, because a chosen file is what the form uses. A
  script posting pasted text should leave the `csv_file` part out. A chosen
  file that is not a CSV (a PDF, a picture, a workbook, a zip) is refused on
  the form too, naming what it is.
- **A split or bonus dated on or before a recorded sale** of the same
  instrument is refused, naming the sale. Record splits and bonuses before the
  sales that follow them; where a sale is already in the way, see
  [loans-and-assets.md](loans-and-assets.md#portfolio).
- **A merger dated before every lot in the holding** is refused as a likely
  wrong date. Check the date on the fund house's notice and record it again.
- **Changing a budget's currency** is refused when a figure typed in it has
  more decimal places than the new currency keeps (₹10.50 into yen; round it
  first), or when a balance between it and another budget has been called even
  (the currency is then fixed). Undo in Activity of a target, money held, a
  goal, an assignment, a schedule's amount or a card's limit recorded before
  the change is refused too: type the figure again instead.
- **A rate on a transfer that needs none.** `fx_rate` or `budget_amount` sent
  to `/transfer` when either account is in the budget's currency is a 422.
  Send them only for a transfer between two accounts that are both in another
  currency than the budget.
- **Above ₹100 crore with multi-currency on.** One transfer or foreign-account
  entry that comes to more than ₹100 crore in the budget's currency is refused,
  as it already was with the module off. Check the amount; it is in rupees,
  not paise.

The full list of changes is in the [changelog](../CHANGELOG.md).

## Price refreshes

With `FEATURE_ASSETS` on, prices are refreshed by three things, all inside the
running process:

- **The six-hourly housekeeping tick**, which fetches each class only once it
  is due: once a day each, funds after 23:00 IST, shares after 18:00 and
  currencies after 19:00.
- **A run at 00:00 IST every night**, on every instance including the demo,
  which refreshes every held price. It keeps the same ceilings as any other
  refresh: twelve downloads per exchange per day and each provider's daily
  cap. Each run is recorded in `job_runs` as `price-refresh` and logged. A
  process that is not running at midnight (an auto-stopped machine, say) does
  not make that night's run up; the six-hourly tick still runs once it is back.
- **The Refresh prices button**, at most once every five minutes per
  instance. The limit is read from the event log as well as memory, so a
  restart does not reset it. With `DEMO_MODE` on, the button fetches nothing
  and says the prices are the seed's, brought forward by the scheduled runs
  while the machine is awake (the demo restores its seed on every start).

With `FEATURE_ASSETS` off none of these makes an outbound request. Details,
sources and ceilings: [loans-and-assets.md](loans-and-assets.md).

## Small-savings and EPF rates

A PPF or EPF set to follow the government's rate reads the table in
`src/deposits/government-rates.ts`. It is data, and it changes only by a
release: nothing is fetched. The next update is due around **31-12-2026**, when
the Ministry of Finance announces the rates for January to March 2027.

To add a quarter:

1. Read the Department of Posts SB Order (India Post, "SB Orders") or the
   Ministry of Finance office memorandum for the quarter. Most quarters say the
   rates "shall remain unchanged"; a quarter that changes one gives the full
   table.
2. Add one line at the end of `SMALL_SAVINGS_QUARTERS`. An unchanged quarter is
   `quarter("2026-27 Q4", SINCE_Q4_2023_24, unchanged("DoP SB Order NN/2026 (DD-12-2026), <where read>", "<date read>")),`
   and the quarter's first and last day follow from its name. A quarter that
   changes a rate gets a new rates object above the list (basis points: 7.1% is
   710), as `SINCE_Q4_2023_24` does. Never add a quarter before its order is out.
3. For the EPF, add one entry to `EPF_YEARS` once EPFO's rate for a year is
   recommended by its Central Board of Trustees (around February) or ratified.
4. Run `node --test --experimental-strip-types src/deposits/government-rates.test.ts`.
   It checks the quarters run on without a gap. Add a line to CHANGELOG.md.

Until a quarter is added, months after the table use the last known rate and
the account page says so; a PPF's page also says the table has run out. The
deposit form always says how far the known rates reach ("known up to October
to December 2026"), read from the table's last line.

## Exchange rates

Exchange rates are fetched from Frankfurter (the European Central Bank's daily
reference rates) **once a day at 04:00 IST**, by a timer inside the running
process. By then the previous working day's rate is published, and nothing
later that morning changes it.

- **What it fetches.** Every currency the household uses, against the base
  currency: foreign holdings and hand-valued foreign assets whenever
  `FEATURE_ASSETS` is on, and budgets and their accounts as well when
  `FEATURE_MULTI_CURRENCY` is on. If nothing is in another currency it does
  nothing and makes no request.
- **One at a time.** A run that starts while another is still going joins it.
  Each request is given ten seconds, and a failed one is tried twice more with
  the same exponential backoff as prices. A rate that still fails keeps the
  last one stored, shown with its date and marked stale after five days.
  A fetched rate more than 20% away from the last one stored for its pair
  (while that one is under five days old) is not stored either: the run is
  marked failed on Health with the reason, and the old rate is kept. The first
  rate for a pair is always taken, and once the last one is stale a large
  genuine move is taken as the new level.
- **Where the ECB stops.** The ECB does not publish AED, SAR, QAR, BHD, OMR or
  KWD. The first five are fixed to the US dollar (3.6725, 3.75, 3.64, 0.376 and
  0.3845 to the dollar, `USD_PEGS` in `src/core/currency.ts`), so each is the
  morning's USD rate divided by its peg, stored with `source = 'peg'`. KWD is
  pegged to an undisclosed basket, so it is read from the community
  exchange-api (github.com/fawazahmed0/exchange-api, CC0, keyless, updated
  daily), from jsDelivr with Cloudflare Pages as the fallback, stored with
  `source = 'currency-api'`. The ECB stopped publishing BGN when Bulgaria
  took the euro (01-01-2026); the lev is fixed at 1.95583 to the euro
  (`EUR_PEGS`), so it is the morning's EUR rate divided by that, also stored
  with `source = 'peg'`.
- **The demo** asks for every ECB currency in a single request, with no
  retries, and each of the others once.
- **Catching up.** If no run has succeeded since the last 04:00 (the process
  was not running, or that run failed for a currency), it runs a minute after
  it starts instead of waiting for the next day.

Each run is recorded in `job_runs` as `fx-rates` and logged. A rate can also
be typed on any entry that needs one; the job only fills `fx_rates`.

## Health

`/health` reports the last backup and its verification, the schema version,
whether the development bypass is absent, stale price and valuation inputs, and
the state of any Gmail grant. `/healthz` is the container's health check: signed
out it answers only `{status, serving, version}`: 200 while the database
answers, 503 when it does not, never failed by anything recorded in the past.
With a session or an API token it adds every check, the machine-readable
version of `/health`.

## Hosted instances and the DPDP Rules

On an instance Flaxvin Technologies runs for a household (`HOSTED`, on by
default with `PLAN=solo`, `household` or `power`), Flaxvin is the Data
Fiduciary under the Digital Personal Data Protection Act, 2023. The Rules
(G.S.R. 846(E), notified 13-11-2025) bring the notice, security, breach and
erasure duties into force on 13-05-2027 (Rule 1(4)). A self-hosted household
is its own fiduciary, and nothing here runs unless its operator sets
`HOSTED=true`. What the app does is in [privacy.md](privacy.md#hosted-instances).

### Processors

| Who | For | Sees |
|---|---|---|
| Fly.io | Running the app, its volume (encrypted at rest) and the forwarding mail receiver (`pathayam-mx`) | Everything stored. Singapore by default for an instance; the receiver runs in `iad`. |
| Cloudflare | DNS and the proxy in front of our domains; DNS-01 for the receiver's certificate | Requests to the domains. |
| Razorpay | Payment | Name, email and the payment instrument. |
| Flaxvin Technologies (flaxvin.tech) | The privacy and grievance mailbox (`privacy@pathayam.app`) | What a member writes to it. Run by us, not a third party. |
| Google | Sign-in with Google, and Gmail when a household connects it with its own keys | Only when used. |
| The AI app a member connects | Answering that member | What its questions return. A recipient the member chooses, not our processor. |

Rule 6(1)(f) asks for a contract with each processor that requires reasonable
security safeguards. Keep a copy of each one's current terms and data
processing addendum with the date accepted.

### The security log

`security_log` records sign-ins (route and client address), failed password
sign-ins (`sign-in-failed`) and lockouts (`locked`) with the client address
and no member or email, sign-outs, the notice accepted, consents given and
withdrawn, exports (`/export.json`, `/export/analysis.json` and every CSV
download, by path without its query string), erasure requests and
their outcome, and AI connections made and ended. It does **not** record which
pages a member reads; nothing does. Rows older than `SECURITY_LOG_DAYS` are
pruned hourly. It is not in any export. Read it with:

```bash
fly ssh console -a <app> -C "sqlite3 /data/pathayam.sqlite \
  \"SELECT at, kind, member_id, detail, ip_hint FROM security_log ORDER BY id DESC LIMIT 50\""
```

### Erasure requests

A member asks from Settings → Your privacy, for themselves or, as a full
member, for the whole household (a view-only member only for themselves). A household request needs the member's password, or a sign-in in
the last 10 minutes for a member without one. A request waits 48 hours, during
which every member sees a banner on every page for a household request and any
full member can cancel it; then the hourly job runs it. Each member is also emailed about a
household request when the app is given a mail sender (`AppDeps.mail`); the
app has no outbound mail transport of its own, so without one the email is
skipped and `security_log` shows `erasure-notified … mail not configured`. Rule 8(2)'s
48-hour notice applies by law only to the large platforms in its Third
Schedule; we use the same period as a cancel window.

A household erasure empties every table except `erasure_requests` and
`security_log`, vacuums, and answers every page with 410 "This household has
been erased". After that, delete the instance:

1. Check: `fly ssh console -a <app> -C "sqlite3 /data/pathayam.sqlite 'SELECT id, completed_at FROM erasure_requests WHERE scope = \"household\"'"` shows a `completed_at`.
2. Keep the evidence first (rollback point): copy the two kept tables out with
   `sqlite3 /data/pathayam.sqlite ".dump erasure_requests security_log" > /tmp/evidence.sql`, `fly ssh sftp get` it, and store it with the customer record.
   Check: the file opens and lists the request.
3. Destroy: `fly apps destroy <app>`. This removes the volume and the backups on it. Check: `fly apps list` no longer shows it.
4. Fly's daily volume snapshots are kept for the volume's retention (5 days by default, 1 to 60) and can outlive the volume ([docs.fly.io/volumes/snapshots](https://docs.fly.io/volumes/snapshots), read 02-12-2026). Every hosted volume keeps snapshots for exactly five days, to match the published five days: create it with `fly volumes create ... --snapshot-retention 5`, or set `fly volumes update <id> --snapshot-retention 5` on an existing one. Check: `fly volumes show <id>` reports a snapshot retention of 5. Do this when the instance is set up, not at deletion, so nothing older than five days exists to outlive it.

A member erasure keeps the household's ledger and renames them "Former
member" ([privacy.md](privacy.md#hosted-instances)). Backups are never
edited: they age out on `BACKUP_RETENTION_DAYS`. `restore.js` carries every
erasure request and the security log across from the database it replaces and
runs completed erasures again, and prints `carried N erasure request(s)
across`. Check that line after any restore.

### Breach response

Rule 7: tell each affected person without delay, through their account or a
registered contact, and the Data Protection Board without delay, with a
detailed report within 72 hours of becoming aware. Each step has its check.

1. **Record the time you became aware.** The 72 hours run from here. Check: the
   time is written in the incident note.
2. **Contain without destroying evidence.** Rollback point first: `fly volumes
   snapshots create <volume-id>` and note its id. Then rotate what leaked:
   `fly secrets set SECRETS_KEY=...` (members then reconnect Gmail and re-enter
   Google keys), revoke sessions (`UPDATE sessions SET revoked_at = ...`), or
   scale to zero (`fly scale count 0 -a <app>`). Check: the snapshot is listed
   and the leaked credential no longer works.
3. **Work out the scope** from `security_log` (sign-ins and addresses, exports,
   AI connections), the AI access log and Fly's logs. Check: a list of affected
   members and of which data, kept with the incident note.
4. **Tell the Board without delay**: the nature, extent, timing, location and
   likely impact, as known. Check: the time sent is recorded.
5. **Tell each affected member without delay**, by email from the grievance
   address and in the app: what happened, when, the likely consequences for
   them, what we have done, what they can do (change their password, disconnect
   Gmail and AI apps from Settings → Your privacy), and the grievance contact.
   Check: one sent message per affected member.
6. **Within 72 hours, the detailed report to the Board**: updated facts, the
   events and reasons that led to it, mitigation, any findings on who caused
   it, the remedial steps, and a report of the notices sent in step 5. If more
   time is needed, ask the Board in writing before the 72 hours end. Check:
   the time sent is recorded and is within 72 hours of step 1.
7. **Restore only if needed**, from the snapshot in step 2 or a backup, with
   `restore.js` (it re-runs erasures). Check: the health page's control totals.

Source for Rules 1, 3, 6, 7, 8, 9 and 14: the Rules as published,
https://dpdpa.com/DPDP_Rules_2025_English_only.pdf, read 02-12-2026.
