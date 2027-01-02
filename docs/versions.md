# Versions

Pathayam has two long-lived branches:

- **`dev`** is where pull requests merge. Nothing deploys from it.
- **`main`** is production. A push to it deploys the demo (`fly.yml`) and the website (`pages.yml`). It moves only by merging `dev` into it (a release), or by an urgent fix.

A release to `main` gets a new version only if it changes **the app itself**: the code under `src/` (tests and test data aside), `assets/`, the `Dockerfile`, `compose.yaml`, `.env.example`, `tsconfig.json`, and the dependencies in `package.json` and `package-lock.json`. A release that only changes the docs, the README, the website, workflows, tooling or tests ships without a new version. Versions follow [Semantic Versioning](https://semver.org/), counted from the app changes since the last version:

- **Patch** for fixes.
- **Minor** for backward-compatible features, settings or behaviour.
- **Major** for a change that breaks the HTTP API ([API.md](API.md)), the configuration ([operations.md](operations.md)) or the database migrations. Refusing a request that used to be accepted counts as breaking.

Each version has a [release](https://github.com/flaxvin/Pathayam/releases) tagged at its merge commit, and its own section in [CHANGELOG.md](../CHANGELOG.md). Versions 1.0.1 to 2.9.2 were numbered on 05-12-2026, after their merges, so those builds still report 1.0.0 from `/healthz`. 2.9.3 is the first build to report its own version. Up to 2.9.3 every merge to `main` had a version, docs-only merges included.

## A pull request into dev

1. Branch from `dev` and open the pull request against `dev`.
2. Leave the version alone.
3. If it changes the app, add a line under **Unreleased** at the top of [CHANGELOG.md](../CHANGELOG.md), in the style of the sections below it. Docs, README, website, workflow, tooling and test changes need no line.

The **PR checks** workflow runs the tests and `tools/release-check.mjs`, which refuses a version change and an app change without a changelog line.

## A release: dev into main

Both branches are protected: every change, a release included, lands through a pull request.

1. Open a pull request from `dev` to `main`. The **PR checks** workflow lists the app files it changes.
2. If it lists none, merge it as it is: the version stays.
3. If it lists any, make a `release-X.Y.Z` branch from `dev` with one commit, and open the release pull request from that branch into `main` instead:
   - picks the new version from the **Unreleased** lines (patch, minor or major, as above);
   - sets it in `package.json`, `package-lock.json` (both root entries), `src/version.ts` and the README banner;
   - moves the **Unreleased** lines into a new `## X.Y.Z · DD-MM-YYYY` section just below the heading, which stays, empty;
   - adds a row for it at the bottom of the table below.
4. Merge with a merge commit, not a squash, so `dev` and `main` keep one history.
5. Fill the row's merge commit and date on `dev` with the next change, and create the release `vX.Y.Z` at the merge commit with the version's CHANGELOG section as its notes.
6. Bring `dev` level with `main` with a pull request from `main` into `dev`, merged with a merge commit. Its release check flags the version change; that is expected for this pull request only.

An urgent fix can go straight to `main` by the same steps 3 to 6, with its own pull request instead of `dev`.

`src/version.test.ts` checks that the last row of the table, `package.json`, `src/version.ts`, the README banner and the newest CHANGELOG version section all name the same version, and that **Unreleased** is on top. `tools/release-check.mjs` checks that a release with app changes raises the version and empties **Unreleased**, and that one without keeps the version.

| Version | Bump | Pull request | Merge commit | Merged (IST) | What |
|---|---|---|---|---|---|
| 1.0.0 | first | [#12](https://github.com/flaxvin/Pathayam/pull/12) | [`129ad4c`](https://github.com/flaxvin/Pathayam/commit/129ad4c) | 25-10-2026 | Release 1.0.0: production-ready |
| 1.0.1 | patch | [#13](https://github.com/flaxvin/Pathayam/pull/13) | [`f700107`](https://github.com/flaxvin/Pathayam/commit/f700107) | 29-10-2026 | Fresh-eyes debug pass: 17 fixes across security, imports, engine and UI |
| 1.1.0 | minor | [#14](https://github.com/flaxvin/Pathayam/pull/14) | [`129c129`](https://github.com/flaxvin/Pathayam/commit/129c129) | 07-11-2026 | Weekly fresh-eyes pass 04-11-2026: 19 fixes, 24 recommended changes, real-statement readers |
| 1.1.1 | patch | [#16](https://github.com/flaxvin/Pathayam/pull/16) | [`0e190c9`](https://github.com/flaxvin/Pathayam/commit/0e190c9) | 07-11-2026 | TEST-2: fix flaky card-digits echo check that blocked the #14 deploy |
| 1.2.0 | minor | [#15](https://github.com/flaxvin/Pathayam/pull/15) | [`f20a4d9`](https://github.com/flaxvin/Pathayam/commit/f20a4d9) | 08-11-2026 | Connect an AI: read-only MCP server, OAuth for Claude/ChatGPT/Gemini, masking, access log, analysis export |
| 1.2.1 | patch | [#18](https://github.com/flaxvin/Pathayam/pull/18) | [`8b52b0e`](https://github.com/flaxvin/Pathayam/commit/8b52b0e) | 08-11-2026 | Website: every page covers Connect an AI and the latest features |
| 1.3.0 | minor | [#17](https://github.com/flaxvin/Pathayam/pull/17) | [`714250d`](https://github.com/flaxvin/Pathayam/commit/714250d) | 08-11-2026 | Plans and modules: PLAN preset, 18 FEATURE_* flags, MAX_MEMBERS, BACKUP_RETENTION_DAYS, every combination walked |
| 1.3.1 | patch | [#19](https://github.com/flaxvin/Pathayam/pull/19) | [`580a7c7`](https://github.com/flaxvin/Pathayam/commit/580a7c7) | 08-11-2026 | Pricing page: customised plans are available |
| 1.4.0 | minor | [#20](https://github.com/flaxvin/Pathayam/pull/20) | [`86f40e8`](https://github.com/flaxvin/Pathayam/commit/86f40e8) | 08-11-2026 | AI connections can make changes the member allows (AI_WRITE: off / standard / full) |
| 1.5.0 | minor | [#22](https://github.com/flaxvin/Pathayam/pull/22) | [`3e23dab`](https://github.com/flaxvin/Pathayam/commit/3e23dab) | 08-11-2026 | Gmail on every plan with your own (or the household's) Google keys |
| 1.5.1 | patch | [#24](https://github.com/flaxvin/Pathayam/pull/24), [#21](https://github.com/flaxvin/Pathayam/pull/21) | [`0cd96a6`](https://github.com/flaxvin/Pathayam/commit/0cd96a6) | 09-11-2026 | Website, README and docs in a professional company voice |
| 1.6.0 | minor | [#23](https://github.com/flaxvin/Pathayam/pull/23) | [`d08a954`](https://github.com/flaxvin/Pathayam/commit/d08a954) | 09-11-2026 | Forwarding address: forwarded bank mail lands in Review |
| 1.6.1 | patch | [#25](https://github.com/flaxvin/Pathayam/pull/25) | [`8d783b8`](https://github.com/flaxvin/Pathayam/commit/8d783b8) | 09-11-2026 | Docs: hosted volume is encrypted at rest; say what the audit log records |
| 1.7.0 | minor | [#26](https://github.com/flaxvin/Pathayam/pull/26) | [`b572ab6`](https://github.com/flaxvin/Pathayam/commit/b572ab6) | 12-11-2026 | Weekly pass 11-11-2026: 23 fixes, plus Let's Encrypt, mail receiver limits, 87A relief, income without borrowings |
| 2.0.0 | major | [#27](https://github.com/flaxvin/Pathayam/pull/27) | [`c499598`](https://github.com/flaxvin/Pathayam/commit/c499598) | 15-11-2026 | Top-down pass 13-11-2026: 31 fixes and the owner's decisions 1-10 |
| 2.1.0 | minor | [#28](https://github.com/flaxvin/Pathayam/pull/28) | [`3b094d4`](https://github.com/flaxvin/Pathayam/commit/3b094d4) | 15-11-2026 | Tax-free gains hint, AIS import, keyless NSE/BSE share prices |
| 2.1.1 | patch | [#29](https://github.com/flaxvin/Pathayam/pull/29) | [`f7ced6e`](https://github.com/flaxvin/Pathayam/commit/f7ced6e) | 15-11-2026 | Website, guides, READMEs and demo seed for #27 and #28 |
| 2.1.2 | patch | [#31](https://github.com/flaxvin/Pathayam/pull/31) | [`4f03362`](https://github.com/flaxvin/Pathayam/commit/4f03362) | 17-11-2026 | Demo always-on for launch week (17-11 to 24-11-2026) |
| 2.1.3 | patch | [#30](https://github.com/flaxvin/Pathayam/pull/30) | [`783d366`](https://github.com/flaxvin/Pathayam/commit/783d366) | 22-11-2026 | Remove test counts from README, website, changelog and docs |
| 2.1.4 | patch | [#32](https://github.com/flaxvin/Pathayam/pull/32) | [`35c52d2`](https://github.com/flaxvin/Pathayam/commit/35c52d2) | 22-11-2026 | Weekly fresh-eyes pass 18-11-2026: regex rule and long-narration stalls, exchange price match, 4 more fixes |
| 2.2.0 | minor | [#33](https://github.com/flaxvin/Pathayam/pull/33) | [`c850882`](https://github.com/flaxvin/Pathayam/commit/c850882) | 22-11-2026 | Decisions 1-6 from the 18-11 pass: AIS deductions, Reports spending, EMI fee cost, backup and refresh limits, nightly prices, split ISIN note |
| 2.2.1 | patch | [#34](https://github.com/flaxvin/Pathayam/pull/34) | [`34fd7b9`](https://github.com/flaxvin/Pathayam/commit/34fd7b9) | 22-11-2026 | Website, guides, README and changelog cover the 18-11 pass and decisions 1-6 |
| 2.2.2 | patch | [#36](https://github.com/flaxvin/Pathayam/pull/36) | [`760d8ac`](https://github.com/flaxvin/Pathayam/commit/760d8ac) | 25-11-2026 | Demo: end launch-week always-on |
| 2.2.3 | patch | [#37](https://github.com/flaxvin/Pathayam/pull/37) | [`ecfac84`](https://github.com/flaxvin/Pathayam/commit/ecfac84) | 26-11-2026 | Website redesign: one shared system across all nine pages |
| 2.3.0 | minor | [#35](https://github.com/flaxvin/Pathayam/pull/35) | [`c3493dc`](https://github.com/flaxvin/Pathayam/commit/c3493dc) | 26-11-2026 | Weekly fresh-eyes pass 25-11-2026: 4 slow-input holds, evening price refresh, AI tax lines, review/explain figures |
| 2.3.1 | patch | [#38](https://github.com/flaxvin/Pathayam/pull/38) | [`4b63d2e`](https://github.com/flaxvin/Pathayam/commit/4b63d2e) | 02-12-2026 | Top-down debug pass 01-12: demo sign-out fix, mail/rule DoS fixes, tax, perf, docs |
| 2.4.0 | minor | [#39](https://github.com/flaxvin/Pathayam/pull/39) | [`7130960`](https://github.com/flaxvin/Pathayam/commit/7130960) | 03-12-2026 | Weekly pass 02-12: 4 money fixes + import cap, backup dir guard, past-start loans, refunds/SIP basis |
| 2.5.0 | minor | [#41](https://github.com/flaxvin/Pathayam/pull/41) | [`35fabd6`](https://github.com/flaxvin/Pathayam/commit/35fabd6) | 03-12-2026 | Build 02-12: multi-currency accounts and budgets, daily FX rates, and the 01-12 recommendations |
| 2.6.0 | minor | [#40](https://github.com/flaxvin/Pathayam/pull/40) | [`49e5712`](https://github.com/flaxvin/Pathayam/commit/49e5712) | 03-12-2026 | Regulatory changes 2025-26: tax year, CAS NPS and deposits, rates, cards, DPDP |
| 2.6.1 | patch | [#42](https://github.com/flaxvin/Pathayam/pull/42) | [`c3bacbc`](https://github.com/flaxvin/Pathayam/commit/c3bacbc) | 03-12-2026 | Site, README and guides for multi-currency and the 2026-27 regulatory changes |
| 2.7.0 | minor | [#43](https://github.com/flaxvin/Pathayam/pull/43) | [`284180f`](https://github.com/flaxvin/Pathayam/commit/284180f) | 05-12-2026 | Top-down debug 03-12-2026: 12 fixes, the owner's 15 decisions, demo reseed |
| 2.8.0 | minor | [#44](https://github.com/flaxvin/Pathayam/pull/44) | [`e835aa4`](https://github.com/flaxvin/Pathayam/commit/e835aa4) | 05-12-2026 | Family handbook, tax losses and 234 interest, RSUs and Schedule FA, forecast, NRI, ledgers, faster review |
| 2.8.1 | patch | [#45](https://github.com/flaxvin/Pathayam/pull/45) | [`58ff653`](https://github.com/flaxvin/Pathayam/commit/58ff653) | 05-12-2026 | Guides, site and README for the December features; demo seeded with all of them |
| 2.9.0 | minor | [#46](https://github.com/flaxvin/Pathayam/pull/46) | [`117490c`](https://github.com/flaxvin/Pathayam/commit/117490c) | 05-12-2026 | View-only members can erase their own data; in-app privacy page covers the December data |
| 2.9.1 | patch | [#47](https://github.com/flaxvin/Pathayam/pull/47) | [`245e87e`](https://github.com/flaxvin/Pathayam/commit/245e87e) | 05-12-2026 | Site and docs brought up to date after #46; WAKE_URLS setup documented |
| 2.9.2 | patch | [#48](https://github.com/flaxvin/Pathayam/pull/48) | [`c4b319e`](https://github.com/flaxvin/Pathayam/commit/c4b319e) | 05-12-2026 | ISS-01..11: loan rate preview no longer records the change, plus Gmail, token, env fixes |
| 2.9.3 | patch | [#49](https://github.com/flaxvin/Pathayam/pull/49) | [`6d07693`](https://github.com/flaxvin/Pathayam/commit/6d07693) | 05-12-2026 | Version 2.9.3: a semver version for every merge since 1.0.0 |
| 2.10.0 | minor | [#51](https://github.com/flaxvin/Pathayam/pull/51), [#52](https://github.com/flaxvin/Pathayam/pull/52) | [`3928237`](https://github.com/flaxvin/Pathayam/commit/3928237) | 06-12-2026 | Settings shows the version; 8 fixes from the 06-12 top-down pass |
| 3.0.0 | major | [#55](https://github.com/flaxvin/Pathayam/pull/55), [#56](https://github.com/flaxvin/Pathayam/pull/56), [#57](https://github.com/flaxvin/Pathayam/pull/57) | [`077d2c0`](https://github.com/flaxvin/Pathayam/commit/077d2c0) | 07-12-2026 | Breaking refusals of input that gave wrong figures; 13 top-down decisions, multi-currency fixes, EPF to the 2026 Scheme, pre-release fixes |
| 4.0.0 | major | [#65](https://github.com/flaxvin/Pathayam/pull/65), [#66](https://github.com/flaxvin/Pathayam/pull/66), [#67](https://github.com/flaxvin/Pathayam/pull/67) | [`7a9c52c`](https://github.com/flaxvin/Pathayam/commit/7a9c52c) | 11-12-2026 | Weekly pass 09-12 (14 fixes, refused undos on closed loans and arrangements), AI summary size, bank alert emails from more banks |
| 5.0.0 | major | [#69](https://github.com/flaxvin/Pathayam/pull/69) | [`e284b05`](https://github.com/flaxvin/Pathayam/commit/e284b05) | 11-12-2026 | Decisions 2-11 of the 09-12 pass: prepay from Ready to Assign, 31-01-2018 high, deposit interest on /tax, foreign asset currency, demo size cap, restore from JSON, closed-account undo guard |
| 6.0.0 | major | [#73](https://github.com/flaxvin/Pathayam/pull/73) | [`5044130`](https://github.com/flaxvin/Pathayam/commit/5044130) | 20-12-2026 | Weekly pass 16-12: 6 fixes and all 20 recommendations (REIT/InvIT units, card billing-cycle forecast, hold and backdated-prepay limits, view-only and help-pay privacy, deposit TDS and 80TTB) |
| 7.0.0 | major | [#79](https://github.com/flaxvin/Pathayam/pull/79), [#83](https://github.com/flaxvin/Pathayam/pull/83) | [`1951972`](https://github.com/flaxvin/Pathayam/commit/1951972) | 31-12-2026 | Weekly passes 23-12 and 30-12: 22 fixes (refused edits of loan payment and card EMI money, foreign-currency loan accounts, bonus undo, goal figures, CAS rows, foreign prices, AI undo scope, restore into a new folder) |
| 8.0.0 | major | [#87](https://github.com/flaxvin/Pathayam/pull/87), [#88](https://github.com/flaxvin/Pathayam/pull/88) | pending | 02-01-2027 | Top-down pass 31-12 (18 fixes) and the 49 open recommendations of 23-12, 30-12 and 31-12: tax set-offs and surcharge relief, bank or company deposits, loan payment removal, card EMI in the forecast, statement readers, OAuth retries, CSV export in rupees; refusals for foreign-currency cash legs |
