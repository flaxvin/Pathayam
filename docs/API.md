# API reference

This app is a **server-rendered web application first**. There is no separate
"API server": the same HTTP routes that render HTML also answer JSON, and a
**personal API token** lets your own scripts reach a safe subset of them.

This document describes that surface: how to authenticate, what a token can
and cannot reach, how responses are shaped, and which machine-readable
endpoints are best for scripts. It is generated from the code in
[`src/app.ts`](../src/app.ts), [`src/auth/tokens.ts`](../src/auth/tokens.ts),
and [`src/http/server.ts`](../src/http/server.ts). Where the code and this file
disagree, the code is correct; please open an issue.

- [Model at a glance](#model-at-a-glance)
- [Authentication](#authentication)
  - [Minting a token](#minting-a-token)
  - [Using a token](#using-a-token)
  - [Scopes](#scopes)
  - [What a token can never reach](#what-a-token-can-never-reach)
- [Rate limiting](#rate-limiting)
- [Requesting JSON](#requesting-json)
- [Idempotency](#idempotency)
- [Response & error shapes](#response--error-shapes)
- [Machine-readable endpoints](#machine-readable-endpoints)
  - [`GET /healthz`](#get-healthz)
  - [`GET /export.json`](#get-exportjson)
  - [`GET /export.csv`](#get-exportcsv)
  - [`GET /export/analysis.json`](#get-exportanalysisjson)
  - [Portfolio & net-worth CSVs](#portfolio--net-worth-csvs)
- [Worked examples](#worked-examples)
- [Full route reference](#full-route-reference)
- [Security notes](#security-notes)

---

## Model at a glance

| | |
|---|---|
| **Transport** | Plain HTTP/1.1. Behind a reverse proxy in production (TLS terminates there). |
| **Base URL** | Your deployment's origin: `http://localhost:8080` in dev, e.g. `https://pathayam.example.com` in prod. |
| **Two ways in** | A **session cookie** (`pathayam_session`, set by signing in through a browser) or a **bearer token** (`Authorization: Bearer bgt_…`, for scripts). |
| **Token precedence** | A bearer token is honoured **only when there is no session cookie** on the request. Send one or the other, not both. |
| **Identity** | A token acts *as the member who minted it*. Every write is attributed to that member and names the token in the event log (F30.5). |
| **Format** | Send `Accept: application/json` to get JSON back from any route; otherwise you get HTML (or a redirect). |
| **State** | Every mutation is an append-only event (R37), so anything a token does can be undone and shows up in "explain this number". |

There is **no OAuth, no API versioning path prefix, and no separate hostname**.
The API is the app itself, limited by what the token may reach.

---

## Authentication

### Minting a token

Tokens are created **from the web UI only**, never over the API (a token that
could mint tokens would turn one leak into permanent access, F30.6). Sign in as a
member and open **Settings → API tokens** (`/tokens`):

1. Give the token a name (e.g. `nightly-export`). This name appears in the
   event log next to everything it does.
2. Choose a scope: **read** or **read-write**.
3. Choose an expiry: 90 days, a year, or never. (The server takes a whole
   number of days from 1 to 3650, or none; anything else is refused with 422.)

The secret is shown **exactly once**, at creation, and cannot be retrieved
again. Only a SHA-256 hash is stored, so the database cannot give it back even
to the server (F30.4). Copy it straight away. If you lose it, revoke it and mint
a new one.

A view-only member cannot mint a token or connect an AI app. Making a member
view only revokes the tokens and AI connections they had and disconnects their
Gmail, and a token found in a viewer's name is refused.

A token looks like:

```
bgt_Xa3f9K2pLq7wYt0zR8sN1vB4cD6eF5gH2jK8mP0qRsT
```

The `bgt_` prefix helps you spot it in a config file. The secret itself is
32 random bytes, base64url-encoded.

### Using a token

Send it in the `Authorization` header on every request:

```bash
curl -sS https://pathayam.example.com/export.json \
  -H "Authorization: Bearer bgt_Xa3f9K2pLq7wYt0zR8sN1vB4cD6eF5gH2jK8mP0qRsT" \
  -H "Accept: application/json"
```

Revoked and expired tokens are rejected exactly like wrong ones, and the
server never tells you *which* it was. A token also stops working when its member is
removed from the household, as their sessions do, and none can be minted while
viewing as another member. Each accepted request updates the token's
`last_used_at`, which helps a household spot a token they forgot about
(shown in Settings → API tokens).

### Scopes

| Scope | GET (reads) | POST (writes) |
|---|---|---|
| `read` | ✅ | ❌ `403 { "error": "That token is read-only." }` (except `POST /mcp`, whose tools are reads for a read token; see [ai.md](ai.md)) |
| `read-write` | ✅ | ✅, except an AI connection's token (below) |

An **AI connection's token** (one made on Connect an AI, or the access token
of an app that signed in over OAuth) writes only through `POST /mcp`, whatever
its scope. Anywhere else a write is `403 { "error": "An AI connection's token
changes things only through /mcp, and only with its tools." }`. A read-write
one exists only where `AI_WRITE` allows changes and the member ticked "allow
changes" ([ai.md](ai.md#changes-an-ai-can-make)).

Scope is fixed at mint time. To change it, revoke and re-mint.

### Writes and the same-origin check

Every unsafe method (`POST`, and anything else that is not a read) must either
carry a **bearer token** or come from this app's own pages. Otherwise it is
refused with `403`. This stops another site from making a browser submit a
form on somebody's behalf with their cookie attached. Two checks apply, in
order:

1. **The host.** The request must be addressed to `BASE_URL`'s host and port,
   or to an IP literal or `localhost`. A DNS name is held to `BASE_URL`
   because another site can re-point its own name at this machine (DNS
   rebinding) and then its `Origin` and the `Host` agree. Behind a reverse
   proxy, either pass the original `Host` through, or set `TRUST_PROXY` and
   send `X-Forwarded-Host` (its right-most entry is used). Failure:
   `403 That request was addressed to a different host than BASE_URL.`
2. **The origin.** An `Origin` header belonging to the deployment (`BASE_URL`,
   or the host the request was addressed by). With no `Origin`, a `Referer`
   from the deployment is accepted instead; with neither, the request is
   refused.

**A token-authenticated call is exempt from both**, which is the case that
matters here: your scripts send `Authorization: Bearer …` and no cookie, so
there is no session for anybody to misuse. There is nothing extra to set. A request that
also carries a session cookie is held to both checks whatever else it carries.

A browser-side script using the session cookie instead does need to send an
`Origin` belonging to the deployment. `fetch` from a page of the app does this
automatically.

### What a token can never reach

Regardless of scope, a token is refused (`403`) on these path prefixes (F30.6,
enforced as a deny-list in [`tokenMayReach`](../src/auth/tokens.ts)):

| Prefix | Why it's blocked |
|---|---|
| `/tokens` | A token must not mint or revoke tokens, including itself. |
| `/members` | The household allow-list: `/members/invite` and `/members/:id/remove`. A token must not change who is allowed in. A settings sub-page for the same thing is denied alongside it, so it is covered before it exists. |
| `/impersonate` | Impersonation is a session-only, logged human action (R38.12). |
| `/auth` | Sign-in, SSO, and the dev-bypass state. |
| `/signout` | Nothing for a token to sign out of. |
| `/settings/password` | A password is a way in that does not need the token. A token that could set one would outlive its own revocation, and setting it signs the member's browsers out. |
| `/sessions` | Signing the member's devices out is a decision for a person to make, so scripts cannot do it. |
| `/gmail/connect`, `/gmail/callback`, `/gmail/disconnect`, `/gmail/keys` | Linking or unlinking a mailbox, or changing which Google client it consents to, changes what can reach the household. It does not change the budget itself. `/gmail/fetch` stays reachable. |
| `/forwarding/create`, `/forwarding/remove` | Making, replacing or turning off a forwarding address changes what mail can reach Review. `/forwarding/retry` stays reachable. |
| `/privacy/notice`, `/settings/privacy` | Hosted instances only. Accepting the privacy notice, withdrawing a consent and asking for erasure are the member's own decisions. |
| `/oauth` | Approving an AI app hands out a fresh token with its own refresh token; a token that could do that would outlive its own revocation. |

```json
// 403 on any forbidden prefix
{
  "error": "An API token cannot reach this. Tokens cannot sign in, impersonate, mint other tokens, or change who is allowed in."
}
```

### Connecting an AI app (OAuth)

claude.ai custom connectors, ChatGPT connectors, Gemini and other MCP clients
connect by URL: give them `${BASE_URL}/mcp` and they find the rest. Pathayam is
its own OAuth 2.1 authorization server for this, following the MCP
authorization spec (revision 2026-07-28); the code is
[`src/auth/oauth.ts`](../src/auth/oauth.ts).

1. `/mcp` without a usable token answers `401` with
   `WWW-Authenticate: Bearer resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource", scope="read"`.
2. The protected resource metadata (RFC 9728) names `${BASE_URL}/mcp` as the
   resource and `BASE_URL` as the authorization server; its metadata (RFC 8414)
   names the endpoints below.
3. The app registers itself (RFC 7591). Redirect URIs must be `https`, or
   `http` on `localhost`, `127.0.0.1` or `[::1]` (matched on any port, for
   native clients such as Claude Code and Gemini CLI). No fragments, no
   credentials, at most 10. Public clients only (`token_endpoint_auth_method`
   is always `none`).
4. The member, signed in, approves on `/oauth/authorize`. PKCE `S256` is
   required, `resource` must be `${BASE_URL}/mcp` when given, and every
   redirect back carries `iss` (RFC 9207).
5. The app trades the code at `/oauth/token` for an access token and a
   refresh token.

The access token **is an ordinary API token**: `bgt_`, scope `read`, one hour
long, named after the app ("Claude (connector)"). Where `AI_WRITE` is
`standard` or `full`, the metadata also offers `budget:write`; the consent page
then shows an "allow changes" box, never ticked for the member whatever the app
asked, and a connection approved with it gets `read-write` access tokens (the
token response's `scope` is `read budget:write`). Whether it may write is read
again at every refresh, so turning `AI_WRITE` off makes it read-only within the
hour. Either way the token is an AI connection's: it writes only through
`/mcp`, and like any read token it can also read every GET route here
(`/export.json` and the rest). Those reads are answered in full, whatever the
connection chose about masking (only `/export/analysis.json` is masked for it),
and they are not in the AI access log, which records `/mcp`. The consent page
and Connect an AI say so when the key is made. Everything above applies to it
unchanged: the deny-list, the rate limit, revocation and member removal. Refresh tokens last 90 days and rotate on every
use; presenting an old one again ends the connection, with one exception: for
30 seconds after a refresh, the token it replaced is accepted once more if
nothing was done with the new pair (an app retrying a refresh whose answer it
never received); it gets another new pair and the unheard one stops working.
Using a code twice, with its PKCE verifier both times, ends the connection too;
a used code offered without the verifier is only refused. Errors are RFC 6749 JSON (`invalid_grant`, `invalid_client`, …).

More → Connect an AI (`/tokens/ai`) lists each approval, and so does the API
tokens page (`/tokens`) under **Connected AI apps**;
**Revoke** there (or revoking the access token itself) ends the access token
and the refresh token together. Approving and disconnecting are recorded in
the activity log.

| Method | Path | Scope | Purpose |
|---|---|---|---|
| GET | `/.well-known/oauth-protected-resource` · `/.well-known/oauth-protected-resource/mcp` | public | RFC 9728 protected resource metadata. CORS-open. |
| GET | `/.well-known/oauth-authorization-server` | public | RFC 8414 authorization server metadata. CORS-open. |
| POST | `/oauth/register` | public | RFC 7591 registration, JSON in and out. 20 an hour per address; at most 200 clients; one nobody approved within a day is removed. |
| GET/POST | `/oauth/authorize` | session only | The consent page and its answer. Refused while viewing as another member and on the demo. |
| POST | `/oauth/token` | public | `authorization_code` and `refresh_token` grants, form-encoded. |
| POST | `/oauth/revoke` | public | RFC 7009. Ends the connection the token belongs to; answers `200` whatever it was. |
| POST | `/tokens/connections/:id/revoke` | session only | Disconnect an AI app (Settings → API tokens). |
| POST | `/mcp` | bearer, `read` is enough | The MCP endpoint itself. Bearer only: a session cookie is not looked at. `GET` and `DELETE` are `405`. Tools, masking and the protocol versions served are in [ai.md](ai.md). The change tools are listed only to a read-write AI connection where `AI_WRITE` allows them ([ai.md](ai.md#changes-an-ai-can-make)). |
| GET/POST | `/tokens/ai` | session only | Connect an AI: the address to give an app, tokens with set-up commands (read-only unless "allow changes" is ticked where `AI_WRITE` allows it), connected apps, which can make changes, and what they have read. |
| POST | `/tokens/ai/undo-today` | session only | Undo every change one of the member's AI connections made today (`connection_id`). When somebody has changed those records since, it answers a page listing what would be discarded; `force=1` undoes anyway. |

---

### Modules that are switched off

An instance may run with modules switched off (`PLAN` and `FEATURE_*`, see
[operations.md](operations.md#plans-and-modules)). Every route of a module
that is off answers **404**, the same as a route that never existed, whichever
way the request authenticates. With `FEATURE_API_TOKENS` off, every bearer
token answers **403** `{"error":"API tokens are not available on this
instance."}` except on `/mcp`, which `FEATURE_AI` governs. With `FEATURE_AI`
off, an AI connection's token (made on Connect an AI, or an app's OAuth access
token) answers **403** `{"error":"AI connections are not available on this
instance."}` on every route. The token is kept,
and it works again once the module is back on. The Health screen names the plan
and every module that is off.

## Rate limiting

Each token gets a **fixed window of 120 requests per 60 seconds**, counted
independently of any browser session (F30.7), so a runaway script cannot lock the
household out of their own budget.

When you exceed it:

```
HTTP/1.1 429 Too Many Requests
Retry-After: 37
```
```json
{ "error": "That token is going too fast. Try again shortly." }
```

The `Retry-After` header is the whole number of seconds until the window resets.
The limiter is in-process (the deployment is a single process on one box), so it
resets if the server restarts.

---

## Requesting JSON

Content negotiation uses the **`Accept` header** only. If it contains
`application/json`, you get JSON; otherwise you get HTML.

```bash
# JSON
curl -H "Accept: application/json" .../move -X POST ...
# HTML (default browser behaviour)
curl .../move -X POST ...
```

This applies to *every* route, whether or not it is a machine endpoint. A `POST` you'd
normally make from a form returns, in JSON mode, the redirect target and a
human message instead of a `303` (see below).

---

## Idempotency

Any mutation (`POST`) accepts an **`Idempotency-Key`** header (R36). Replaying a
request with the same key, member, method, path and payload returns the original
outcome instead of performing the action twice. This is the safe way to retry
after a dropped connection.

```bash
curl -sS .../add -X POST \
  -H "Authorization: Bearer bgt_…" \
  -H "Accept: application/json" \
  -H "Idempotency-Key: 6f1c2e9a-2b7d-4c11-9f3e-8a5b1d0c7e42" \
  --data 'account_id=…&amount=450&direction=out&payee=Chai&category_id=…'
```

- **Same key, same payload** → the stored result is replayed; nothing new
  happens.
- **Same key, *different* payload** → refused with `422`
  `{ "error": "This idempotency key was already used for a different request." }`
  and nothing is written. Use a fresh key for a genuinely new action.
- **Same key while the first attempt is still running** → `409`
  `{ "error": "That request is still being processed." }`. Retry with the same
  key a moment later.

Generate a UUID per logical action. Reusing a key across unrelated writes will
mask the second one.

Routes that ask a question before writing (the "Already reconciled"
confirmation on an edit, delete or undo, and the preview before applying a rule
to history) answer the question afresh; only the write behind it is keyed. A
repeated reconcile shows the same checkpoint again rather than recording another.

---

## Response & error shapes

**Successful mutation (JSON mode):** a `200` with the redirect the browser
*would* have followed, and a message:

```json
{ "redirect": "/", "message": "Saved ₹450.", "location": "/?notice=Saved%20%E2%82%B9450.&ns=…" }
```

`location` is `redirect` with the message signed into its query, which is what
the app's own pages navigate to; a script can ignore it.

**Redirect (JSON mode):** the same, for plain redirects:

```json
{ "redirect": "/review" }
```

**Reads:** routes that render a page return HTML even in JSON mode, unless the
route explicitly emits JSON. The endpoints under
[Machine-readable endpoints](#machine-readable-endpoints) are the ones designed
to be consumed as data.

**Errors:** in JSON mode every error is `{ "error": "…" }` with the right
status code (without `Accept: application/json` the same message comes back as
an HTML page):

| Origin | Status |
|---|---|
| The auth / token layer | `401`, `403`, `429` |
| A handler's answer | `400` malformed input · `404` an id, in the URL or a form field, that does not exist or is not yours · `409` the first attempt with this idempotency key is still running · `422` the app refuses what was asked, and says why (an idempotency key reused for a different request included) |
| An unexpected server fault | `500`, `Something went wrong on the server. Nothing you typed has been lost.` (details go to the structured log, never the response) |

So a script should branch on the **status code** and show `.error` to a
person. A financial value is never placed in a log line or an error body (S7).

Common statuses: `200` OK · `204` No Content · `303` See Other (HTML redirect) ·
`400` bad input · `401` not authenticated · `403` forbidden / read-only / out of
a token's reach · `404` not found · `405` method not allowed · `409`
the same idempotency key is still being processed · `422` refused, with the reason · `429` rate-limited · `500` server fault · `503` health
check failing (from `/healthz`).

---

## Machine-readable endpoints

These are the routes built to be scripted. All are `GET`, all are reachable by a
`read` token, and all but the signed-out answer of `/healthz` require
authentication.

### `GET /healthz`

A liveness probe for external monitoring (F27.3). Returns `200` while the
instance can serve (the database answers) and `503` when it cannot. Nothing
recorded in the past (a failed request, a missed backup) changes the status
code.

Signed out, it says nothing else, because the full diagnosis names counts,
backup gaps and build details that are private to the household.

```bash
curl -sS https://pathayam.example.com/healthz
```
```json
{ "status": "ok", "serving": true, "version": "1.0.0" }
```

With a session or a `read` token it adds every check:

```bash
curl -sS -H "Authorization: Bearer $TOKEN" https://pathayam.example.com/healthz
```
```json
{
  "status": "healthy",
  "serving": true,
  "version": "1.0.0",
  "checks": [
    { "group": "Backups", "name": "Last backup", "state": "healthy", "reason": "…" },
    { "group": "Backups", "name": "Restore verification", "state": "healthy", "reason": "…" },
    { "group": "Prices", "name": "Price feed", "state": "degraded", "reason": "…" }
  ]
}
```

Authenticated, `status` is the worst of the individual `state` values
(`healthy` / `degraded` / `failed`) and is diagnostic only: `serving` decides
the HTTP status.

### `GET /export.json`

The **entire budget** as a single JSON document (F15), the same export used for
backups. Served as a download.

```bash
curl -sS https://pathayam.example.com/export.json \
  -H "Authorization: Bearer bgt_…" -H "Accept: application/json" \
  -o budget-$(date +%F).json
```

> **Note:** the export deliberately excludes statement identity (PAN / DOB /
> mobile) and Gmail refresh tokens. That data is never exported and never
> leaves the instance (F15).

### `GET /export.csv`

Every transaction as CSV, for a spreadsheet. Settings → Export and Health both
link to it.

| Column | Contents |
|---|---|
| `date` | `YYYY-MM-DD`. |
| `account`, `payee`, `category` | Names. `category` is the envelope; empty for a transfer, unfiled spending or money in. |
| `amount` | **Rupees with two decimals**, signed: `-450.00` is ₹450 spent. (In a budget kept in another currency, that currency with its own decimals.) |
| `memo`, `cleared`, `owner`, `source` | As recorded. `source` is `opening` on an opening-balance row. |
| `raw_payee`, `raw_amount`, `raw_date`, `raw_narration` | What the statement or alert said, untouched. |

- **A split transaction is one row per envelope line**, each with that line's
  `category` and `amount` (and the line's memo, or the transaction's when the
  line has none). The rows add up to the transaction.
- **Each account's opening balance is a row**, before the transactions: its
  opening date, the account, memo `Opening balance`, source `opening`. So the
  `amount` column summed per account is the balance the app shows.
- With anything in another currency, four more columns follow: `currency` (what
  `amount` is in), `account_currency`, `account_amount` (the bank's figure, in
  decimals of that currency) and `fx_rate`.

Up to and including 7.0.0 `amount` was integer paise (`-45000`), a split was one row with no
category, and there were no opening rows. A script that divided by 100 or
summed the file must be changed.

```bash
curl -sS https://pathayam.example.com/export.csv \
  -H "Authorization: Bearer bgt_…" -o transactions.csv
```

### `GET /export/analysis.json`

A **summary** of the member's figures, meant for pasting into an AI tool or
loading into a spreadsheet: the overview, each budget's current month and the
last `months` months (default 12, 1 to 36), spending by envelope and the top
20 payees per month (10 for months more than a year back), loans, portfolio, net worth, the next 30 days' cashflow,
goals, insurance, the family handbook's gaps (`family_handbook`: what has no
nominee, or nowhere recorded for its papers or a contact; the whole book is
the MCP `family_handbook` tool) and this financial year's tax estimate. Amounts are rupees
(two decimals), dates `YYYY-MM-DD`, and `currency` is stated once at the top.

It contains what the member sees on screen and nothing more: another member's
private accounts, loans, policies and personal budget are left out, including
from totals. It is not a backup, and there is no transaction list. A section
whose feature is switched off reads `{ "enabled": false }`. Read-only, so a
read token reaches it.

```bash
curl -sS "https://pathayam.example.com/export/analysis.json?months=24" \
  -H "Authorization: Bearer bgt_…" -o analysis.json
```

### Portfolio & net-worth CSVs

Available when the assets feature is enabled. One shape each (F19.13):

| Endpoint | Contents |
|---|---|
| `GET /portfolio/holdings.csv` | Current holdings: units, average cost, price, value, gain. |
| `GET /portfolio/lots.csv` | Individual FIFO lots with acquisition dates and costs. |
| `GET /portfolio/prices.csv` | Price history per instrument. |
| `GET /net-worth.csv` | The dated net-worth history. |

```bash
for f in holdings lots prices; do
  curl -sS "https://pathayam.example.com/portfolio/$f.csv" \
    -H "Authorization: Bearer bgt_…" -o "$f.csv"
done
curl -sS https://pathayam.example.com/net-worth.csv \
  -H "Authorization: Bearer bgt_…" -o net-worth.csv
```

Each download's filename carries the current IST date, e.g.
`holdings-2026-08-28.csv`.

**Cells that would run as a formula are escaped** in `/export.csv`,
`/query.csv`, the portfolio CSVs and `/net-worth.csv` (one cell function,
`src/core/csv.ts`). A payee or narration comes from whoever sent the statement
or alert, so a cell starting with `=`, `+`, `-`, `@`, tab or carriage return is
prefixed with `'` and opens as text. A plain number such as `-1250.5` is left
alone so amounts still sum. A script reading these files should strip that
leading `'` if it wants the original text.

---

### The mail receiver's hand-off: `POST /inbound/email`

Not for scripts: this is how the mail receiver (`src/mx`, see
[forwarding.md](forwarding.md)) passes a forwarded message to the app. It is
answered before sessions, tokens and the same-origin rule, and only when
`FEATURE_FORWARDING` is on. The body is the raw message (`message/rfc822`);
`X-Pathayam-Recipient` names the address, and `X-Pathayam-Signature` is
`t=<unix seconds>,v1=<hex HMAC-SHA256>` over `<t>.<recipient>.` and the body,
keyed with `INBOUND_SECRET` and at most five minutes old.

| Status | Meaning |
|---|---|
| `202` | Taken: imported, or logged and dropped (not a bank, no valid bank signature). |
| `401` | The signature is missing, wrong or stale. A missing, malformed or stale header is refused before the body is read. |
| `404` | No such address on this instance. The receiver refuses the message. |
| `413` | Over 26 MiB. |
| `503` | `INBOUND_DOMAIN` or `INBOUND_SECRET` is not set; or four hand-offs are already being read (with `Retry-After`), and the receiver tells the sender to retry. |

### The mail receiver's address check: `POST /inbound/check`

Also not for scripts: the receiver asks this before it takes a message, so mail
to an address nobody has is refused at once. No body; `X-Pathayam-Recipient`
names the address, and `X-Pathayam-Signature` is `t=<unix seconds>,v1=<hex
HMAC-SHA256>` over `check.<t>.<recipient>.`, keyed with `INBOUND_SECRET` and at
most five minutes old.

| Status | Meaning |
|---|---|
| `200` | `{"known": true}` for an address in use on this instance, `{"known": false}` otherwise. |
| `401` | The signature is missing, wrong or stale. Nothing is said about the address. |
| `503` | `INBOUND_DOMAIN` or `INBOUND_SECRET` is not set. |

## Worked examples

**A nightly backup, verifying it isn't empty:**

```bash
#!/usr/bin/env bash
set -euo pipefail
TOKEN="bgt_…"                       # a read-scoped token
BASE="https://pathayam.example.com"

# Fail fast if the app is unhealthy.
curl -fsS "$BASE/healthz" >/dev/null

out="budget-$(date +%F).json"
curl -fsS "$BASE/export.json" \
  -H "Authorization: Bearer $TOKEN" -H "Accept: application/json" \
  -o "$out"

# A trivial sanity check before trusting the file.
bytes=$(wc -c < "$out")
[ "$bytes" -gt 1000 ] || { echo "export suspiciously small ($bytes bytes)"; exit 1; }
echo "saved $out ($bytes bytes)"
```

**Adding a transaction safely (read-write token, idempotent):**

```bash
KEY=$(uuidgen)
curl -fsS "$BASE/add" -X POST \
  -H "Authorization: Bearer $RW_TOKEN" \
  -H "Accept: application/json" \
  -H "Idempotency-Key: $KEY" \
  --data-urlencode "account_id=$ACCOUNT" \
  --data-urlencode "amount=450" \
  --data-urlencode "direction=out" \
  --data-urlencode "payee=Chai" \
  --data-urlencode "category_id=$CATEGORY"
# → { "redirect": "/", "message": "Saved ₹450.", "location": "/?notice=…" }
# Retrying with the same $KEY is a no-op.
```

An amount posted to a route is **rupees, as a person types them on the form**
(`450`, `1,250.50`), never paise: `amount=45000` records ₹45,000. Its sign is
ignored; `direction` (`out`, the default, or `in`) says which way the money
went. In an account kept in another currency it is an amount of that currency.
`/export.json` is the other way round: it gives **integer paise**
(`-45000` = −₹450.00), as the database holds them. `/export.csv` is for a
spreadsheet and gives rupees with two decimals (`-450.00`). See
[`docs/02-*`](README.md) for the money model.

---

## Full route reference

Every route below is served by [`src/app.ts`](../src/app.ts). "Token" shows
whether a **read** token (R), a **read-write** token (W), or **no token** (—,
session-only, because the path is in the forbidden list) can reach it. All
routes require authentication except `/signin`, `/auth/*`, `/healthz`,
`/privacy`, `/terms` and `/demo/enter`.

Legend: **R** = any token · **W** = read-write token only · **—** = session
only (out of a token's reach).

### Budget & money

| Method | Path | Token | Purpose |
|---|---|---|---|
| GET | `/` | R | The month budget grid. |
| POST | `/assign` | W | Assign to a category. |
| GET/POST | `/move` | R/W | Move between envelopes. |
| GET/POST | `/hold` | R/W | Hold income for next month. |
| GET/POST | `/auto-assign` | R/W | Fund-to-target, with preview, for one budget (`?budget=`, else the last one viewed), from that budget's Ready to Assign. |
| GET | `/overview` | R | Runway, due-soon bills, the month at a glance. |
| POST | `/budgets/personal` | W | Create your own personal budget, if you do not have one (`15` §2). |
| POST | `/budgets/:id/currency` | W | Set a budget's currency (`currency`, an ISO code) while it has no transactions, opening balances or assignments. Targets, goals, schedules, held money and card limits already typed keep the same figure in the new currency (no conversion), and the budget's accounts with nothing recorded move to it; refused with a sentence naming the figure when one has more decimal places than the new currency keeps. Only with `FEATURE_MULTI_CURRENCY` on; 404 otherwise. With the module on, `/budgets/personal` also takes `currency`. |
| GET | `/more` | R | The hub of everything not in the primary nav. |
| POST | `/copy-last-month` | W | Copy last month's assignments into this one. |
| GET | `/explain/ready-to-assign` | R | Why RTA is what it is. |
| GET | `/explain/category/:id` | R | Explain a category's number. |

### Accounts & transactions

| Method | Path | Token | Purpose |
|---|---|---|---|
| GET | `/accounts` | R | All accounts and balances. |
| GET/POST | `/accounts/new` | R/W | Create an account. With `FEATURE_MULTI_CURRENCY` on it also takes `currency` (the account's own; default its budget's) and `opening_rate` (blank uses the stored rate for the opening date); the opening balance is then in that currency. Off, any `currency` but the base is a 400. |
| GET | `/accounts/:id` | R | One account's register. |
| POST | `/accounts/:id/edit` · `/accounts/:id/close` · `/accounts/:id/reopen` | W | Rename, close (never delete) and reopen an account. |
| POST | `/accounts/:id/deposit` | W | Set or change a deposit's terms (`deposit_kind` `fd`/`rd`/`ppf`/`epf`/`other`, `deposit_principal`, `deposit_instalment`, `deposit_rate` as a percentage (empty on a `ppf` or `epf` to follow the government's rate), `deposit_compounding`, `deposit_start_date`, `deposit_maturity_date`, `deposit_payout` `cumulative`/`periodic`, `deposit_payer` `bank` (a bank, co-operative bank or post office; the default) or `company` (an NBFC or housing finance company), for an `fd` or `rd`; left out, a deposit keeps what it had). A fixed deposit, recurring deposit or other-asset tracking account only. `/accounts/new` takes the same fields. |
| POST | `/accounts/:id/deposit/remove` | W | Take a deposit's terms off; it is worth its balance again. |
| POST | `/accounts/:id/deposit/epf-ids` | W | EPF-2 · Add a member ID to an EPF (`member_id`, `uan` of 12 digits, `employer`, `joined`, `left`, `transferred`, and the passbook's `employee_share`, `employer_share`, `pension_share` with `shares_as_of`). Refused on an account whose terms are not EPF. |
| POST | `/accounts/:id/deposit/epf-ids/:mid/transferred` · `/accounts/:id/deposit/epf-ids/:mid/delete` | W | Mark a member ID transferred (`transferred` = `1` or `0`), or remove it. A member ID not on that account is 404. Undone from Activity. |
| POST | `/accounts/:id/deposit/epf-settings` | W | Whether the EPF's register is the member's own share (`register_own_share`) and whether no employer contributes (`no_employer_contribution`), for the tax note on PF interest over ₹2,50,000 / ₹5,00,000. |
| POST | `/accounts/:id/residence` | W | NRI-1 · Tag a savings, current or deposit account `nre`, `nro` or `fcnr` (`tag`; empty clears it). Tax module. Undone from Activity. |
| GET/POST | `/accounts/:id/statement` | R/W | Record a card statement: amount, date, due date, minimum. |
| POST | `/accounts/:id/billing-cycle` | W | Change a card's billing cycle from a date: new statement day, optional new due day, `from` (YYYY-MM-DD). Cycles before the date keep the old day. Undoable. |
| GET | `/accounts/:id/cards` | R | Cards on one account, including add-ons. |
| POST | `/accounts/:id/cards` | W | Add a card to the account (`label`, optional `last4` and `holder_member_id`). |
| POST | `/accounts/:id/cards/:cardId/close` | W | Close an add-on card. |
| GET | `/cards` | R | Every credit card in due-date order, with what is unfunded. |
| GET/POST | `/accounts/:id/reconcile` | R/W | Reconcile to a statement balance. An account in another currency than its budget's is reconciled in its own currency. |
| POST | `/accounts/:id/revalue` | W | Settle a foreign account's exchange-rate difference into Ready to Assign, at `rate` or the stored rate for today. Only with `FEATURE_MULTI_CURRENCY` on; 404 otherwise. |
| POST | `/accounts/:id/currency` | W | Change an account's currency (`currency`, an ISO code) while it has no opening balance and nothing recorded in it (transactions, deleted ones included, schedules, statements, reconciliations, valuations, imported rows). 422 otherwise. Only with `FEATURE_MULTI_CURRENCY` on; 404 otherwise. |
| GET/POST | `/add` | R/W | Create a transaction, with its envelope lines (`split_category_N` / `split_amount_N`; the first carries no amount and takes the remainder). In an account in another currency than its budget's, the amounts are in the account's currency, and `fx_rate` or `budget_amount` may be given (else the stored rate for the date). Either field is a 400 with `FEATURE_MULTI_CURRENCY` off. |
| GET | `/transfer` | R | The transfer form. Accounts whose value is derived (loans, family loans) are not offered. |
| POST | `/transfer` | W | Transfer between accounts. `amount` is what arrived, in the destination's currency; between accounts in two currencies `from_amount` (what left, in the source's) is required and the rate is implied. Optional `fx_rate` (the budget's currency for one unit of the destination account's) or `budget_amount` (what the transfer came to in the budget's currency) apply only when neither account is in the budget's currency, where the budget's figure otherwise comes from the stored rate for the date and the transfer is a 422 if there is none; sent on any other transfer they are a 422. `from_amount`, `fx_rate` and `budget_amount` are a 400 with `FEATURE_MULTI_CURRENCY` off. |
| GET | `/transaction/:id` | R | Transaction detail, splits, history. |
| POST | `/transaction/:id` | W | Edit a transaction, including its envelope lines (same fields as `/add`). A legacy `category_id` is still read when no lines are sent; an *empty* one on an already-split transaction means "not mentioned", not "file it nowhere". **Partial edits:** a field you do not send keeps its stored value (`amount`, `direction`, `date`, `payee`, `memo`, `tags`, `owner_member_id`, the envelope lines, `cleared` and `reimbursable`), so `date=07-09-2026` alone moves only the date. A field you *do* send is applied: an empty `memo` clears it, an empty `payee` removes it, an empty `tags` removes them all, an empty `owner_member_id` makes it the household's; a blank `amount` is refused and a blank `date` keeps the old one. For the two flags, `cleared=1` / `reimbursable=1` sets and any other value (e.g. `0`) unsets. The web form also sends `cleared_present=1` and `reimbursable_present=1`, because an unticked checkbox sends nothing: a marker with no flag means "unticked", no marker and no flag means "not mentioned". A new `amount` on the money behind a loan instalment, prepayment or settlement is refused (undo the payment and record it again), and so is a change to the credit an EMI conversion put on a card (undo the conversion). |
| POST | `/transaction/:id/delete` | W | Delete (undoable). |
| POST | `/transaction/:id/categorise` | W | File one transaction into an envelope. Also the learning signal (B100). |
| POST | `/transaction/:id/settled` | W | Mark a reimbursable transaction as repaid. |
| POST | `/transaction/:id/attach` | W | Attach a receipt. |
| GET | `/attachment/:id` | R | Fetch a receipt's bytes. |
| POST | `/attachment/:id/delete` | W | Remove a receipt. |

### Review, import & rules

| Method | Path | Token | Purpose |
|---|---|---|---|
| GET | `/review` | R | The review queue. Imported rows 200 at a time: `?page=N`. |
| POST | `/review/approve` · `/review/reject` · `/review/merge` | W | Act on one staged item (`staged_id`); an optional `page` redirects back to that page of Review. |
| POST | `/review/ai/:id/approve` · `/review/ai/:id/reject` | W | Decide on a change one of the member's own AI connections suggested (`AI_WRITE=standard`). Approving makes it as the member; another member's is 404. Not reachable by an AI connection's token. |
| GET | `/review/queue` | R | The review queue one row at a time, 200 a page: filters `account`, `source` (`csv`, `pdf`, `email`, `sms`, `api`), `payee`, `min`, `max` (rupees, either sign), `direction` (`out`, `in`), `from`, `to` (`YYYY-MM-DD`), `page`, and `at` (the row to start on). |
| POST | `/review/queue/act` | W | `staged_id` and `action`: `accept` or `split` (with `envelope`, an envelope's name), `transfer` (with `transfer_account`), `merge`, `keep`, `dismiss`. Filter fields as `f_<name>` return to the same filtered queue. |
| POST | `/review/queue/undo` | W | `key`: undo the member's last queue action (a whole batch approval at once). Another member's key is 404; rows changed since are a 422 pointing to Activity. |
| POST | `/review/bulk` | W | Approve the filtered set (`f_<name>` filters, optional `category_id`). Without `confirm=1` it answers a confirmation page and writes nothing; with `confirm=1` and `ids` (at most 200) it approves those rows still eligible. |
| GET/POST | `/import` | R/W | CSV paste import. At most 20,000 rows per import (2,000 on the demo); a larger file is a 422 and nothing is staged. With `preview=1` the file is kept as a preview and the answer redirects to it; nothing is imported. |
| POST | `/import/pdf` | W | Statement-PDF upload. `preview=1` as for `/import`. |
| POST | `/import/map` | W | Save a column mapping. With `preview=1` the mapping is saved when the preview is confirmed. |
| GET | `/import/preview/:id` | R | What importing the previewed file would do: counts and its first rows, worked out by running the import and rolling it back. The uploader's only; anyone else's is 404. |
| POST | `/import/preview/:id/confirm` · `/import/preview/:id/discard` | W | Import the previewed file, or let it go. |
| POST | `/import/budget-app` | W | Import a YNAB or Actual Budget export: `csv`, `account_<n>` (an account id or `skip`, one per account in the file, in order), and `date_order` when every date reads both ways. Transactions only. |
| POST | `/import/undo` | W | Undo an import batch. |
| POST | `/import/profiles/:id/delete` | W | Delete a saved mapping. |
| GET | `/rules` | R | Rules list. |
| POST | `/rules/test` · `/rules/new` · `/rules/:id/apply` · `/rules/:id/delete` · `/rules/confirm` · `/rules/dismiss` | W | Manage rules. |
| GET | `/payees` | R | Payees. |
| POST | `/payees/merge` | W | Merge two payees. |
| GET | `/household` | R | What each member has committed to the shared budget this month. |
| GET | `/members/:id/remove` | — | What removing a member does, and how the balance between you can end. Session only. |
| POST | `/members/:id/remove` | — | Remove a member, settling what is outstanding first (`15` §6A). Their sessions, tokens, AI connections, password and forwarding address end, and their Gmail connection and their own Google keys are deleted. Session only. |
| POST | `/members/:id/role` | — | `role=viewer` makes another member view only (net worth, investments and the family handbook; every change refused); `role=member` gives them full access again. Not for yourself, and refused when it would leave nobody with full access. Making somebody a viewer revokes their API tokens, AI connections and forwarding address, and deletes their Gmail connection and their own Google keys. Session only. |
| POST | `/members/:id/password-link` | — | A one-time link that sets another member's first password, shown once on the page it returns. Refused (422) for yourself, a member with a password, one who has signed in before, or one holding records you cannot see. For those, run `npm run password-link` on the server. Session only. |
| POST | `/household/pick-up` | W | Commit more, taking on what the household is behind by. |
| POST | `/household/call-it-even` | W | Close part of a balance by agreement; it becomes spending on the giving side. |
| GET | `/categories` | R | Categories, for the budget being viewed (`?budget=`). |
| POST | `/groups/new` · `/groups/:id/rename` · `/groups/:id/delete` | W | Add, rename or remove a category group. A group must be empty to be deleted. |
| POST | `/categories/new` · `/categories/:id/rename` · `/categories/:id/hide` · `/categories/:id/delete` | W | Manage categories. |
| GET/POST | `/tax` | R/W | Income tax estimate for the signed-in member and one financial year (`fy`). POST saves gross income, deductions, TDS (`tds`) and an optional own figure for home loan interest under section 24(b) (`s24b`; blank uses the interest accrued on loans marked as for a self-occupied house). `deposit_interest` is an own figure for FD/RD interest in the year, income from other sources (blank uses the interest projected from the deposits' terms; not used for a year with an AIS imported). `tds_salary_only=1` saves `tds` plus the TDS projected on the member's deposits for the year (worked out by the server; nothing is added for a year with an AIS imported or with no TDS projected). Refuses a year whose rates the app does not have. |
| POST | `/tax/ais` · `/tax/ais/delete` | W | Read the signed-in member's own Annual Information Statement from its PDF (multipart: `statement`, `fy`, optional `password`; without one, the password is worked out from the saved PAN and date of birth) and keep its figures for that year, replacing any earlier import; or forget them (`fy`). Refuses another PAN than the member's saved one, a file for a year other than `fy`, and a year whose rates the app does not have; reading one (`/tax/ais`) is also refused on the demo, while forgetting (`/tax/ais/delete`) is not. `GET /tax?fy=…&from=ais` offers its TDS and income into the form; without an AIS, `?from=deposit-tds` offers the TDS projected on deposit interest (TAX-61). |
| POST | `/tax/foreign-income` | W | The signed-in member's choices for `fy`: `add_perquisite` (off by default, since Form 16 normally has it) and `add_dividends` (foreign dividends, on by default), as `1` or absent. |
| POST | `/tax/payments` · `/tax/payments/:id/delete` | W | Record (`fy`, `kind` = `advance` or `self-assessment`, `date`, `amount`, `note`) or remove a tax payment of the signed-in member's own. Advance tax must be dated inside its financial year. Another member's payment is not found. |
| POST | `/tax/losses` · `/tax/losses/delete` | W | LOSSES-1 · Save (`fy`, `origin_fy`, `stcl`, `ltcl`) or remove (`fy`, `origin_fy`) the signed-in member's own figure for a capital loss brought into `fy` from `origin_fy`. Refused for a year not earlier, or more than eight back. |
| POST | `/tax/filing-date` | W | TAX-5 · Save (`fy`, `date` DD-MM-YYYY, empty to clear) the day the return was or will be filed, for 234A and 234B. Refused with no declaration saved for the year. |
| POST | `/tax/form121` · `/tax/form121/payer` | W | FORM121-1 · Mark (`filed` = `1`) or unmark a Form 121 given for `fy` on one deposit (`account_id`) or every deposit at one bank (`payer`). Only deposits the signed-in member holds; another member's is not found. Each changed deposit logs one `deposit-terms` event (action `form121`, before/after `form121_fy`), undoable (TAX-62). |
| GET | `/tax/residence` | R | NRI-2 · The signed-in member's days in India and the section 6 residence result, year by year. |
| POST | `/tax/residence` | W | Save the answers the tests read (`citizen`, `citizen_or_pio`, `employment_abroad`, `left_for_job_fy` = the tax year left for that job, its first calendar year, `visiting`, `income_over_15l`, `taxed_elsewhere`, `fema_outside_india`, `before_log` = `india` or `abroad`). The member's own. |
| POST | `/tax/residence/stays` · `/tax/residence/stays/:id/delete` | W | Add a stay in India (`arrived`, `left` blank while still here; overlaps refused; refused on the demo) or remove one of the member's own. |
| GET | `/categories/:id/merge` | R | The merge page for one category: every other category in its budget it can be merged into. |
| POST | `/categories/:id/merge` | W | Merge this category into `winner_id`: assignments are summed month by month, history and targets move across, and this one is deleted. Refuses a payment category and a merge across budgets. |
| POST | `/categories/:id/target` | W | Set or clear a category's target: `amount`, `kind` (`monthly` or `refill`; omitted keeps a stored refill) and optional `target_date` (makes it by-date). |
| POST | `/categories/:id/reorder` · `/groups/:id/reorder` | W | Move a category or group up or down. |

### Schedules, goals & loans

| Method | Path | Token | Purpose |
|---|---|---|---|
| GET | `/schedules` | R | Recurring items & cashflow calendar. |
| GET | `/schedules/new` | R | The form for a new schedule. |
| GET | `/forecast` | R | The cash-flow forecast: each Budget account's balance day by day for `months` (3, 6 or 12; anything else is 3), its lowest point, and the first day below zero or below `floor` (rupees). `scenario` lays one of the member's saved what-ifs (or a shared one) over it and compares. `budget` as elsewhere. Only with schedules on. |
| POST | `/forecast/scenarios` · `/forecast/scenarios/:id/edit` · `/forecast/scenarios/:id/delete` | W | Start a what-if (`name`), rename it or share it (`visibility`: `private` or `household`), or remove it (undoable from Activity). A shared what-if may not name anything private to anybody. Another member's private what-if answers 404. Never writes to the ledger. |
| POST | `/forecast/scenarios/:id/changes` · `/forecast/scenarios/:id/remove-change` | W | Add a change to a what-if, or take one out (`change`, its id). `kind` is `one-off` (`amount`, `direction` in/out, `date`, `account_id`), `recurring` (plus `every`: weekly, fortnightly, monthly, quarterly, yearly, and `until`), `remove` (`item` as `kind:id` of a forecast item, optional `date` from), `change-amount` (`schedule_id`, new `amount` and `direction`, `date` from), `prepayment` (`loan_id`, `amount`, `date`, `mode` tenure or emi) or `new-loan` (`amount`, `rate`, `months`, `first_instalment`, optional `disbursed_on`, `account_id`). |
| POST | `/schedules/new` · `/schedules/confirm` · `/schedules/dismiss` · `/schedules/:id/paid` · `/schedules/:id/skip` | W | Manage schedules. A schedule may be money in or money out; `/schedules/new` takes envelope lines like `/add`. `recurrence` must be one of the eight the app knows. An unrecognised value is refused, and is never treated as monthly. With `monthly-nth-weekday`, `recurrence_ordinal` (1–4, or −1 for last) and `recurrence_weekday` (0 = Sunday) say which one, and `next_due` is moved to the first such day on or after it. |
| POST | `/schedules/:id/edit` · `/schedules/:id/delete` | W | Change or remove a schedule, including its envelope lines (`split_category_N` / `split_amount_N`; the first carries no amount and takes the remainder). A new amount with no line fields re-files the stored lines the same way, or is refused when the other lines leave nothing for the first. Removing leaves everything it already recorded. |
| GET | `/goals` | R | Savings goals. |
| POST | `/goals/new` · `/goals/:id/complete` · `/goals/:id/edit` · `/goals/:id/delete` | W | Manage goals. |
| GET | `/loans` · `/loans/:id` | R | Loans and one loan's detail. |
| GET/POST | `/loans/new` | R/W | Create a loan. |
| GET/POST | `/loans/what-if` | R/W | Prepayment / rate what-if. |
| POST | `/loans/:id/disburse` | W | Record a tranche drawdown. |
| GET/POST | `/loans/:id/pay` | R/W | Record an instalment. |
| GET/POST | `/loans/:id/prepay` | R/W | Record a prepayment. |
| POST | `/loans/:id/payments/:paymentId/remove` | W | Remove one recorded payment (instalment, prepayment, settlement payment) with the money it moved and any GST line recorded with it, at any age. It is the payment's undo without the 30-day window; a fee or GST line on its own answers 422. A refused edit or delete of a loan payment's transaction carries `link: { href, label }` beside `error`, pointing at the loan's page. |
| GET/POST | `/loans/:id/rate` | R/W | Record a rate reset. |
| POST | `/loans/:id/holder` | W | Change whose loan it is and whether it is private (H2, H2.2). |
| POST | `/loans/:id/property` | W | Say what the house the loan paid for is used for (`property_use` = `self-occupied`, `let-out`, or empty for neither). A self-occupied house's accrued interest is carried into its holder's tax estimate (TAX-1). Undoable from the activity log. |
| POST | `/loans/:id/close` | W | File away a paid-off loan (R21). |
| POST | `/loans/:id/settle` | W | Settle a loan early, recording the lender's foreclosure charge (R19.5). |
| POST | `/transaction/:id/convert-to-emi` | W | Convert a card purchase to an instalment plan (`06` §7.4, F8.5). |
| GET | `/loans/:id/statement` | R | The form for recording a lender's statement against one loan. |
| POST | `/loans/:id/statement` | W | Record a lender's statement: `lender_outstanding` (required, not negative), and optionally `interest_paid_ytd` and `instalments_remaining`. The difference from the app's own figure is reported as drift. |
| GET | `/loans/:id/schedule.csv` | R | Amortisation schedule as CSV. |

### Family lending

| Method | Path | Token | Purpose |
|---|---|---|---|
| GET | `/family` · `/family/:id` | R | Lent/borrowed and one arrangement. |
| POST | `/family/new` · `/family/:id/advance` · `/family/:id/repayment` · `/family/:id/write-off` · `/family/:id/close` | W | Manage family loans. |

### Insurance

| Method | Path | Token | Purpose |
|---|---|---|---|
| GET | `/insurance` · `/insurance/:id` | R | The policy register, and one policy. A private policy answers 404 to anyone but its holder. |
| POST | `/insurance/new` · `/insurance/:id/edit` | W | Record or change a policy. `policy_number` keeps only its last four characters. |
| POST | `/insurance/:id/paid` | W | Move the next due date on by the premium frequency. Posts no transaction. Optional `back` (a path) to return to. |
| GET | `/handbook` | R | The family handbook: every account, investment, deposit, loan and active policy the member can see, with holder, nominee, where the papers are and whom to contact, and a count of what has no nominee. Printable. |
| GET/POST | `/handbook/account/:id` | R/W | One account's `nominee`, `papers_kept` and `contact`, and each of its holdings' `holding_nominee_<id>` and `holding_papers_<id>`. A field not sent is left as it is; an empty one is cleared. At most 300 characters each. A private account answers 404 to anyone but its holder. |
| POST | `/handbook/note` | W | The member's own `note` to the family (at most 4,000 characters; empty removes it). Every member reads it. |
| POST | `/insurance/:id/status` | W | `status` = `lapsed`, `ended` or `active`. A lapsed or ended policy is kept. |
| POST | `/insurance/:id/delete` | W | Remove a policy recorded by mistake (undoable from Activity). |
| GET | `/portfolio/jewellery` · `/portfolio/jewellery/:id` | R | Gold jewellery and the day's gold rate, and one piece. A piece in a private account answers 404 to anyone but its owner. |
| POST | `/portfolio/jewellery/rate` | W | `rate` (rupees a gram of 24-carat gold), `as_of`. Revalues every piece. |
| POST | `/portfolio/jewellery/new` · `/portfolio/jewellery/:id/edit` | W | `name`, `karat` (24, 22, 18 or 14), `gross` and `net` (grams), `kept` (`home`, `locker`, `pledged`), `pledged_loan_id`, `note`; on new also `purchase_date`, `cost`, `making_charges`, `from_account_id`. Net weight and karat cannot change. |
| POST | `/portfolio/jewellery/:id/sell` · `/portfolio/jewellery/:id/delete` | W | Sell (`date`, `amount`, `to_account_id`) through the portfolio's sale, or remove a piece recorded by mistake (undoable). |
| GET | `/ledgers` | R | The ledgers this deployment offers. |
| GET | `/ledgers/chits` · `/ledgers/chits/:id` | R | Chit funds, and one chit month by month with its cost or return a year. |
| POST | `/ledgers/chits/new` · `/ledgers/chits/:id/edit` · `/ledgers/chits/:id/delete` | W | `name`, `foreman`, `chit_value`, `members_count`, `months`, `instalment`, `start_month` (YYYY-MM), `commission_pct`. |
| POST | `/ledgers/chits/:id/month` | W | `month_no`, then `discount` (works out the dividend) or `dividend`, `paid`, `paid_on`. |
| POST | `/ledgers/chits/:id/win` | W | `month_no`, `bid_discount`, `prize_received`, `prize_date`; `clear=1` removes the win. |
| POST | `/ledgers/chits/:id/prize` | W | After a win: `account_id`, `amount`, `date`. Records the prize as money in to that account, once. |
| GET | `/ledgers/help` · `/ledgers/help/:id` | R | Domestic help, and one person's ledger and balance. |
| POST | `/ledgers/help/new` · `/ledgers/help/:id/edit` · `/ledgers/help/:id/delete` | W | `name`, `role`, `monthly_pay` (new only), `pay_day`, `started_on`, `ended_on`, `payee_id`. |
| POST | `/ledgers/help/:id/entry` · `/ledgers/help/:id/entry/:entry/delete` | W | `kind` (`rate`, `paid`, `advance`, `recovery`, `bonus`, `deduction`), `amount`, `date`, `note`. |
| POST | `/ledgers/help/:id/bring-in` | W | `transaction_id`: a payment to the person's payee, added as pay handed over. |
| GET | `/ledgers/gifts` · `/ledgers/gifts/:id` | R | Gifts by family and every gift; `q` searches person, family and occasion. |
| POST | `/ledgers/gifts/new` · `/ledgers/gifts/:id/edit` · `/ledgers/gifts/:id/delete` | W | `direction` (`given`, `received`), `person`, `family`, `occasion`, `date`, `amount` and/or `item`, `transaction_id`. |

### Portfolio, assets & net worth

| Method | Path | Token | Purpose |
|---|---|---|---|
| GET | `/portfolio` | R | Holdings, XIRR, other assets, and (tax on) the signed-in member's unused s112A exemption this year, linking to the Tax page's card. |
| GET | `/portfolio/:id` | R | One instrument. |
| GET/POST | `/portfolio/add` | R/W | Add a holding. `?instrument=<id>` (where "Choose" on a searched scheme lands) buys that instrument; the POST takes `instrument_id` for it. The purchase is `unit_price` with `amount` (units worked out from the price) or `units`; a share, an ETF unit or a REIT or InvIT unit (`kind` `equity`, `etf`, `business-trust`) needs `units` and is a 422 without, and `amount` is ignored for it. Optional `fund_type` (`equity`, `debt`, `hybrid`, `gold`) sets the asset class of a mutual fund or ETF that has none (an ETF: before anything is held in it). A purchase dated on or before a sale already recorded on the same holding is not saved without `confirm_trade_order=1`: a browser gets a page that asks and re-posts the form, a JSON caller a 422 with the sentence. With `from_account_id` and a trade date before that account's opening date, the POST answers with a page asking whether the money is already in the opening balance; send `paid_before_opening=record` to record the payment, or leave `from_account_id` out. |
| GET/POST | `/portfolio/:id/sell` | R/W | Record a sale. For an instrument in another currency, optional `fx_rate`; blank takes SBI's TT buying rate for the last day of the month before the sale when one is entered, else the stored reference rate for the sale date. A sale dated before a sale already recorded on the holding is not saved without `confirm_trade_order=1`, as above. |
| GET/POST | `/portfolio/cas` | R/W | Import a CDSL or NSDL CAS: funds, shares, NPS and bank deposits. `account_id` is optional when only NPS and deposits are to be imported. |
| POST | `/portfolio/cas/confirm` | W | Confirm a parsed CAS. `scheme`, `nps` and `deposit` name the ticked lines; `nps_target_<i>` (an account id or `new`) and `nps_sector_<i>` (`non-government` or `government`) go with each NPS line. |
| GET/POST | `/portfolio/safegold` | R/W | Import a SafeGold statement (digital gold). A SafeGold PDF posted to `/import/pdf` lands on the same review. |
| GET | `/portfolio/safegold/review` | R | The review of a SafeGold plan a Gmail fetch read, by its `token`. |
| POST | `/portfolio/safegold/confirm` | W | Confirm a parsed SafeGold statement; `accept_mismatch=1` imports one whose rows miss its closing balance. |
| GET | `/portfolio/allocation` | R | Allocation by class/region/currency. |
| GET | `/portfolio/equity` | R | Employer shares (RSU-1): RSU, ESOP and ESPP grants in accounts the member can see, each with its schedule, vests, unvested units and their value (never in net worth). |
| POST | `/portfolio/equity` | W | Add a grant: `kind` (`rsu`, `esop`, `espp`), `employer`, `account_id` (an investment account), `instrument_id` or a new share's `share_name`, `symbol`, `currency`; `units`, `grant_date`, `vest_start`, `cliff_months`, `every_months`, `total_months`, `exercise_price`. |
| GET · POST | `/portfolio/equity/:id/vest` | R · W | Check (GET, writes nothing) or record (POST) a vest: `date`, `units`, `fmv` (per unit, in the share's currency), optional `rate` (rupees a unit; blank is SBI's TT buying rate for the last day of the month before, else the reference rate), `cover_units`, `cover_price`. Writes a lot at the FMV and a sale of the units sold to cover. |
| POST | `/portfolio/equity/:id/cancel` · `/portfolio/equity/:id/delete` · `/portfolio/equity/vest/:id/delete` | W | Forfeit a grant's unvested units; delete a grant with no vests; delete a vest whose lot is untouched. A grant in an account the member cannot see is not found. |
| GET · POST | `/portfolio/rates/sbi` · `/portfolio/rates/sbi/delete` | R · W | SBI TT buying rates: list; save one (`currency`, `as_of`, `rate`) or a pasted list (`paste`, one `date, rate` per line); delete one (`currency`, `as_of`). |
| GET · POST | `/portfolio/:id/foreign-dividend` | R · W | A foreign share's dividend: `date`, `gross` and `withheld` in its currency, optional `rate`, optional `to_account_id`. |
| GET | `/portfolio/schedule-fa` | R | Schedule FA helper for the signed-in member and a calendar year (`year`, default the last complete one): each foreign holding's initial, peak and closing value, dividends and proceeds, foreign accounts' peak and closing balance, and what is missing. Printable. |
| POST | `/portfolio/instrument/:id/classify` | W | Set an instrument's class. |
| POST | `/portfolio/instrument/:id/listed` | W | Say whether a bond is listed on an exchange. |
| POST | `/portfolio/instrument/:id/identifier` | W | Set a share's or ETF's `isin` and `symbol` (NSE symbol or BSE scrip code); blank clears. |
| POST | `/portfolio/instrument/:id/grandfathered` | W | For units bought before 1 February 2018: `gf_price` (the highest price quoted on 31-01-2018, or the NAV for a fund) and `gf_price_date` (default 2018-01-31; the trading day before when there was no trade); blank `gf_price` clears. |
| POST | `/portfolio/refresh` | W | Refresh prices (at most once every five minutes; fetches nothing on the demo). |
| GET | `/net-worth` | R | Net-worth decomposition & history. |
| GET | `/fire` | R | Financial-independence projection from trailing spending. |
| POST | `/net-worth/snapshot` | W | Take a dated snapshot. |
| GET/POST | `/portfolio/asset/new` | R/W | Add a hand-valued asset. |
| GET/POST | `/portfolio/asset/:id/add` | W | Buy more of a hand-valued asset: records the payment leaving an account and the new stated value. |
| GET/POST | `/portfolio/asset/:id/dispose` | W | Record that a hand-valued asset is gone, and optionally the money arriving. Values it at zero on the date and closes the account; the dated history stays. |
| GET/POST | `/portfolio/asset/:id/revalue` | R/W | Say what one asset is worth today. |
| GET/POST | `/portfolio/valuations` | R/W | Update every hand-valued asset in one sitting. |
| GET/POST | `/portfolio/:id/price` | R/W | Record a price for one instrument. |
| POST | `/portfolio/:id/sgb` | R/W | Mark a holding as a Sovereign Gold Bond bought at issue or on the exchange, or clear the mark. Only a bond bought at issue and held to maturity is exempt on redemption. |
| GET/POST | `/portfolio/:id/split` | R/W | Record a stock split or bonus issue. It applies to every open holding of the instrument; the same action on the same date is refused a second time. |
| GET/POST | `/portfolio/:id/merge` | R/W | Record a merger or scheme amalgamation (R28). Cost and purchase dates carry forward, so nothing is realised. |
| GET | `/portfolio/holdings.csv` · `/portfolio/lots.csv` · `/portfolio/prices.csv` · `/net-worth.csv` | R | CSV exports. |

### Months, reports & query

| Method | Path | Token | Purpose |
|---|---|---|---|
| GET | `/months` · `/months/:month/close` | R | Month-close ritual & history. |
| POST | `/months/:month/close` · `/months/:month/reopen` | W | Close / reopen a month. |
| GET | `/reports` | R | Income vs spend (spend as envelope spending, card purchases included), trends, loan interest. |
| GET | `/query` · `/search` | R | Filterable table. |
| GET | `/query.csv` | R | Query results as CSV. |

### Settings, health & data

| Method | Path | Token | Purpose |
|---|---|---|---|
| GET | `/settings` | R | Household settings. |
| POST | `/settings/theme` · `/settings/learning` · `/settings/overspend-model` · `/settings/identity` · `/settings/digest` | W | Change settings. |
| POST | `/settings/theme-toggle` | W | Flip between light and dark (`seen` says what a "system" theme shows; `return_to` a path to go back to). The no-JavaScript fallback for the header control. |
| GET | `/activity` | R | Every change ever made, with its undo. `?entity=` narrows to one kind of record; `?source=ai` to what AI connections changed (or a member approved from one). |
| POST | `/activity/:id/undo` | W | Undo one recorded event (30 days, R37.8). |
| GET | `/health` | R | Health dashboard (HTML). |
| POST | `/health/backup` · `/health/verify` | W | Run a backup (none taken within ten minutes of the newest) / verify a restore. |
| POST | `/gmail/fetch` | W | Fetch from the connected mailbox now. (`/gmail/disconnect` is session only.) |
| POST | `/gmail/card-digits` | W | Save a card account's last four to eight digits (`account_id`, `card_digits`), offered after a fetch left its statement locked for want of them. Never echoed; the notice shows the last two. |
| POST | `/forwarding/retry` | W | Try the member's locked forwarded statements again with the statement details on file; each that opens is imported and deleted. |
| POST | `/forwarding/held/:id/delete` | W | Delete one locked forwarded statement. |
| GET | `/export.json` · `/export.csv` | R | Full data exports. |
| GET | `/export/analysis.json` | R | A summary of the member's figures for AI tools and spreadsheets (`months`, 1–36). |
| GET | `/healthz` | R (public) | Machine health probe. |

### Session-only (out of a token's reach)

These return `403` to any token. Use a browser session instead.

| Method | Path | Why |
|---|---|---|
| GET/POST | `/tokens` | Listing and minting tokens (F30.6). |
| POST | `/tokens/:id/revoke` | Revoking a token (F30.6). |
| POST | `/members/invite` | The household allow-list. |
| GET/POST | `/members/:id/remove` | Removing a member changes who is allowed in. |
| POST | `/members/:id/password-link` | A link that sets somebody's password is a way in. |
| POST | `/members/:id/role` | Changing what a member may do. |
| POST | `/gmail/disconnect` | Unlinking a mailbox. |
| POST | `/gmail/keys` | Saving or removing your own, or the household's, Google OAuth client. |
| POST | `/forwarding/create` · `/forwarding/remove` | Making, replacing or turning off a forwarding address. |
| POST | `/impersonate/start` · `/impersonate/writes` · `/impersonate/exit` | Impersonation (R38.12). |
| POST | `/sessions/revoke` | Session management. |
| GET | `/auth/google` · `/auth/google/callback` · `/auth/oidc` · `/auth/oidc/callback` · `/gmail/connect` · `/gmail/callback` | OAuth and OIDC flows (interactive). |
| POST | `/auth/dev` · `/signout` | Sign-in / sign-out. |
| GET/POST | `/auth/first-run` | The first password on a household with no members. 404 unless `LOCAL_LOGIN` is set, and 404 once any member exists. |
| GET/POST | `/auth/setup/:token` | A one-time password link, opened signed out: set a first password (and, optionally, the member's `name`) and be signed in. Works once, for 72 hours; every unusable link answers the same 410. Rate limited. |
| POST | `/auth/password` | Password sign-in (F1.6). 404 unless `LOCAL_LOGIN` is set or a password already exists. |
| GET/POST | `/settings/password` | Set or change your own password. Changing one requires the current password. |
| GET | `/privacy/notice` · POST `/privacy/notice/accept` | Hosted only (404 otherwise): the privacy notice, and accepting it. Every page sends a member here until they have accepted the current version. |
| GET | `/settings/privacy` | Hosted only: each consent with its own way to withdraw it, and erasure requests. |
| POST | `/settings/privacy/erasure` · `/settings/privacy/erasure/:id/cancel` | Hosted only: ask for your own or the household's erasure (`scope`, `confirm=1`, `resolution` when a balance is outstanding), runs after 48 hours; or cancel one. A view-only member may ask for, and cancel, only their own; the household's is refused to them. |

### Public and first-run pages

Not API endpoints, listed so the reference is complete. The first four need no
session.

| Method | Path | Purpose |
|---|---|---|
| GET | `/signin` | The sign-in page. |
| GET | `/privacy` · `/terms` | The privacy policy and terms of service. |
| POST | `/demo/enter` | Sign in to the demo household, as `member_id` or its oldest member. 404 unless `DEMO_MODE` is set. |
| GET/POST | `/setup` | First run for a signed-in member: a starting set of categories from monthly income and a few yes/no questions. |
| POST | `/setup/blank` | First run with no starting categories. |

> This table is a snapshot; the authoritative list is the router in
> [`src/app.ts`](../src/app.ts) and the deny-list in
> [`src/auth/tokens.ts`](../src/auth/tokens.ts).

---

## Security notes

- **The secret is shown once.** Store it in a secrets manager or an env var,
  never in the repo. If it leaks, revoke it in Settings → API tokens; revocation
  is immediate.
- **Prefer `read` scope.** Most automation (backups, dashboards, monitoring)
  never needs to write. A read token that leaks cannot change your budget.
- **Set an expiry** for tokens tied to a specific task.
- **A token is narrower than a session by design.** It cannot authenticate a
  person, impersonate, mint tokens, or change the household allow-list, whatever
  its scope. This is enforced by a deny-list of path prefixes: any route under
  a listed prefix, including one added later, is refused to tokens.
- **Everything a token does is logged and can be undone.** Each change is
  attributed to the member, names the token (F30.5) and is stored as an
  append-only event (R37).
- **Never send identity or credentials over the API.** Statement identity and
  Gmail tokens are not exportable and not returned by any endpoint.
