# Pathayam documentation

Reference documentation for the current build. Describes what the application
does, not how it came to do it.

| Document | Contents |
|---|---|
| [architecture.md](architecture.md) | Process model, module layout, request lifecycle, storage, caching. |
| [data-model.md](data-model.md) | Every table, its columns, and the relationships between them. |
| [budgeting.md](budgeting.md) | The envelope engine: definitions, rules, formulas, the accounting identity. |
| [accounts.md](accounts.md) | Account kinds and subtypes, transactions, transfers, splits, reconciliation, card billing cycles and the interest-free period, UPI Lite and UPI on credit, accounts in another currency. |
| [money-in.md](money-in.md) | CSV import, YNAB and Actual Budget exports, PDF statements, Gmail, duplicate detection, transfers in Review, rules, learning, undoing an import. |
| [forwarding.md](forwarding.md) | The forwarding address: the receiver, the checks on a forwarded message, what is kept and for how long, setting it up. |
| [loans-and-assets.md](loans-and-assets.md) | Loans (private loans in their holder's budget), amortisation, EMI conversion, home loan interest for the tax estimate, family lending, insurance, deposits that value themselves (and PPF and EPF at the government's rate), portfolio (Sovereign Gold Bonds, buybacks, the CAS with NPS and bank deposits, digital gold), prices (Indian shares and ETFs from the exchanges' end-of-day files), net worth, financial independence (NPS by PFRDA's exit rules), money from EPFO. |
| [privacy.md](privacy.md) | Budgets, visibility, how access is enforced, and the DPDP controls on hosted instances. |
| [security.md](security.md) | Authentication, authorisation, transport, input handling. |
| [screens.md](screens.md) | Every route the application serves, and what prints. |
| [operations.md](operations.md) | Deployment, configuration, backup, restore, health, the daily exchange rates, the government rate table, hosted instances and the DPDP Rules. |
| [testing.md](testing.md) | Running the suite; what is covered and what is not. |
| [limitations.md](limitations.md) | Known constraints and unsupported cases, including what the tax estimate reads from the Annual Information Statement, what the tax-free gains card leaves out, tax year 2026-27 and multi-currency. |
| [API.md](API.md) | HTTP API and personal access tokens. |
| [ai.md](ai.md) | Connecting Claude, ChatGPT, Gemini and other MCP clients: tools, masking, the access log. |
| [dev/01-engine-derivation.md](dev/01-engine-derivation.md) | Derivation of the accounting identity. Cited from the engine source. |
| [dev/02-proposed-features.md](dev/02-proposed-features.md) | Seven requested features, sized against the code. An assessment; one of them (richer recurrence rules, §3) has since been built. |

## Conventions

- **Money** is integer paise throughout. `Paise` is a branded type; no floating
  point value touches a balance. With multi-currency on, an amount is in whole
  minor units of its own currency (cents, whole yen, three places for a dinar),
  and the budget's figure is converted once, when it is entered.
- **Dates** are ISO `YYYY-MM-DD` strings in IST. Months are `YYYY-MM`. A full
  date shown on screen reads `DD-MM-YYYY`.
- **Ids** are UUIDs unless stated otherwise.
- Code references in this documentation use paths relative to the repository
  root.

## Archive

[`archive/`](archive/) contains the design specification the application was
built from: fifteen numbered documents and three verification scripts. Source
comments cite it by requirement identifier (`R6`, `F3.6`, `B124`, `H2.2`); 323
such identifiers appear across `src/`. The numbering is fixed for that reason.

The archive is historical. Where it disagrees with this documentation or with
the code, it is out of date.
