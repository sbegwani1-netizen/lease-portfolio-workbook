# Note Zero — Ind AS 116 Lease Accounting Engine

Split build. **All three files must sit in the same folder.**

```
note-zero/
├── index.html    ← open this
├── styles.css    ← design system & component styles
└── app.js        ← engine, state, rendering, Excel export
```

## Running it
Double-click `index.html`. No build step, no server, no install.

Everything still runs client-side: the portfolio is held in browser storage and
never leaves the machine. SheetJS (`xlsx-js-style`) is fetched from a CDN only
at the moment you export — so an internet connection is needed for **export**,
not for calculation.

## What lives where

**`index.html`** — a shell. Fonts, the stylesheet link, the deferred script, and
a single `<div id="app">`. The entire UI is rendered by JavaScript, which is why
this file is deliberately tiny.

**`styles.css`** — 174 rules. Design tokens (`--ink`, `--blue`, `--canvas`…),
layout, tables, the chip/badge system, the security-deposit bridge, the lock
ribbon, print and mobile breakpoints.

**`app.js`** — in reading order:
1. Constants & timezone-safe date layer (`parseDate`, `iso`, `addMonths`)
2. `computeLease()` — the measurement engine (liability, ROU, events, deposits, restoration)
3. `periodFigures()` / `computeDisclosures()` — period slicing and aggregation
4. Excel builders — `buildLeaseSheet`, JE register, disclosures, controls
5. Views — dashboard, lease detail, events, disclosures, sensitivity, governance
6. `validateLease()`, audit trail, period lock, state persistence

## Note on the single-file version
The original single `.html` was portable — one file you could email. This split
trades that for maintainability. Keep the folder together, or zip it before
sending.
