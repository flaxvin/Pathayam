# Testing

Tests use `node:test`. No test framework, no mocking
library, no fixture database.

```bash
npm test                                              # everything
npm run typecheck                                     # tsc --noEmit
node --experimental-strip-types --test src/engine/engine.test.ts
npm test -- --test-name-pattern="identity"
```

Tests build their own databases in memory via `freshDb()` and drive the HTTP
surface through `startTestApp()`, which starts the real application on an
ephemeral port.

## Verification by invariant

Three properties can be checked without anybody asserting an expected value.

### The accounting identity

```
Σ budget-account balances  +  due from other budgets
    =  Σ category balances  +  Ready to Assign  +  held for next month
       +  Σ future assignments  −  unfunded credit absorbed
```

`identityResidual(state)` must be `0` for every month in every budget. The
top-down simulation asserts it after each month as history is built, so a
failure identifies the month in which it began.

### Cache against ledger

Every month is computed twice (`useRollup: true` and `useRollup: false`) and
the results compared. Ready to Assign and every envelope balance must agree.

### Statement reconciliation

Where a bank statement prints both an opening and a closing balance,
`opening + Σ parsed amounts − closing` must be zero. This validates the PDF
parser against a figure it did not derive.

## The top-down simulation

`src/sim/scenario.ts` simulates a household of four over 36 months:

- four members, one household budget and two personal budgets;
- salaries, rent, groceries, utilities, cards, transfers, cash;
- quarterly CSV statement imports producing real duplicates in the review queue;
- loans taken, paid, rate-changed, prepaid and closed; an EMI conversion;
- a portfolio with purchases, a sale, a dividend, a split, a merger, a return of
  capital, and hand-valued accounts including one in a foreign currency;
- goals, schedules, tags, splits, attachments, reconciliations, month closes;
- rules proposed at month 12, confirmed, and applied to later imports;
- two members removed at month 24; one restored at month 30;
- the December features: the family handbook's nominees, papers and a note,
  and a fifth person added view only; RSU vests with sell-to-cover and a
  foreign dividend; EPF member IDs from two employers; an NRE deposit, stays
  in India and residence answers; capital losses brought forward and a filing
  date; a saved what-if; gold jewellery and a gold rate; a chit fund; domestic
  help with pay, a bonus and an advance; a gift register.

`SCENARIO_MONTHS = 36`, `DEPARTURE_AT = 23`, `RETURN_AT = 29`,
`SIGNED_IN_AS = "ravi"`.

The same function seeds the demo database, so the demo and the test subject are
the same artefact.

### What the scenario test asserts

| Assertion | Detail |
|---|---|
| Identity | Zero residual after every month in every budget. |
| Cache | Rollup and ledger agree for every month. |
| Coverage | Every exported mutating function in `src/domain/` and `src/import/` is called, or listed in `REACHED_INDIRECTLY` with the reason and the test that drives it. The list is read from the source at test time. |
| Production | `rule_applications`, `transaction_splits` and `transaction_tags` are non-empty, and splits sum to their transactions. |
| Household shape | Removal preserves authorship; restoration finds the same member; the signed-in member is present at the end. |
| Multi-currency | A foreign-currency account is converted at the dated rate, and allocation shares sum to 1. |
| Second seed | The identity closes for a different generated household. |

## Structural tests

Tests that constrain the code rather than its behaviour.

| File | Rule |
|---|---|
| `web/privacy-sweep.test.ts` | No screen shows one member another's private data. |
| `web/viewer-required.test.ts` | Every function accepting a viewer is passed one, or is listed with a reason. |
| `web/privacy-by-id.test.ts` | Every parameterised route answers 404 for another member's private entity. |
| `web/privacy-by-url.test.ts` | Private loans and arrangements are unreachable by URL and absent from totals. |
| `web/view-only.test.ts`, `view-only-erasure.test.ts` | A view-only member reaches only the allow-listed reads, and every POST route but the allowed few answers 403; they may erase only their own data. |
| `web/redirect-safety.test.ts` | No request-supplied redirect target reaches a response unfiltered. |
| `web/cross-site-writes.test.ts` | A write without a same-origin `Origin` or `Referer` is refused and changes nothing. |
| `web/dns-rebinding.test.ts` | A write addressed to a host other than `BASE_URL`'s (or an IP literal or `localhost`) is refused, so a rebound page cannot post to the app. |
| `web/api-docs.test.ts` | `docs/API.md` documents every route, and documents no route that does not exist. |
| `web/link-coverage.test.ts`, `route-reachability.test.ts` | Every route is reachable by a link. |
| `web/mobile-reachability.test.ts`, `mobile-layout.test.ts` | Everything reachable on desktop is reachable below 900px. |
| `web/budget-scoped-screens.test.ts` | Screens that mean "one budget's money" honour the switcher. |
| `web/concurrent-writers.test.ts` | Interleaved writes from two members lose nothing and leave the cache correct. |
| `web/print-layout.test.ts` | The print rules stay in the stylesheet, and the screens taken to paper carry a Print button. |
| `web/templates.test.ts`, `client.test.ts` | No backtick inside a template literal's own comments; the client script parses. |
| `ops/coverage.test.ts` | Every durable table is included in backup verification. |

## Unit coverage by area

| Area | Files |
|---|---|
| Engine | `engine.test.ts`, `identity.test.ts`, `rollover.test.ts`, `targets.test.ts`, `rollup.test.ts` |
| Domain | one per module: accounts, budget, transactions, loans, assets, goals, schedules, reconciliation, month-close, departure, commitments, family-loans, insights, networth, deposits, insurance, home-loan-interest, tax-paid, handbook, forecast, equity-comp, ledgers, epf, nri-accounts, residency, deposit-tds, tax-losses, tax-interest, tax-residence, tax-surcharge-relief; capital gains in `capital-gains-*.test.ts` (tax, FY 2024-25 split, bonds, listed units, foreign, grandfathering, owner) |
| Deposits | `deposits/accrual.test.ts` |
| Import | `csv.test.ts`, `pdf-statements.test.ts`, `pieced-statement.test.ts`, `statement-passwords.test.ts`, `dedupe.test.ts`, `rules.test.ts`, `learning.test.ts`, `pipeline.test.ts`, `cas.test.ts`, `email-alerts.test.ts`, `cross-account-identity.test.ts`, `missing-detail.test.ts` |
| PDF | `reader.test.ts`, `rc4.test.ts` |
| Auth | `sessions.test.ts`, `tokens.test.ts`, `google.test.ts` |
| Ops | `backup.test.ts`, `restore.test.ts` |
| Web | page rendering, charts, routes, accessibility, demo sign-in, installability; the offline Add queue in `offline-queue.test.ts` and `outbox.test.ts` |
| Gmail | `fetch.test.ts` and its siblings: the fetch loop against a stubbed Gmail and token endpoint |

## Not covered automatically

- **Gmail against Google itself.** The fetch loop is tested against stubs
  standing in for Gmail and the token endpoint; talking to the real service
  needs a live OAuth grant and is not automated.
- **Real bank statements.** Exercised manually against a corpus that cannot be
  committed. Automated coverage uses generated fixtures plus a synthetic
  statement reproducing the split-figure layout.
- **Browser rendering.** A separate CDP-driven audit checks contrast, tap-target
  size, labelling, heading order, duplicate ids and overflow across every screen
  at two widths in both themes. It is not part of `npm test`.
