# token-radar-01-entry

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/mellowwudalo/token-radar-01-entry/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/mellowwudalo/token-radar-01-entry/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: it reads a sealed DefiLlama snapshot of 758 protocols, finds the ones that record no token yet (and are not a wrapped, staked, bridged or versioned product of one that trades), and ranks them by an expected launch value derived from the snapshot's own figures — never from a hardcoded list, so the same program ranks protocols that do not exist yet as soon as a future snapshot names them. Every one of the 758 protocols is accounted for on the dashboard: ranked, already trading, token-recorded-but-unpriced, or set aside with its reason named.

**The model** (stated on the dashboard itself): expected value = launch odds × value if launched. The launch odds are a logistic model fitted to the snapshot's own token record — of its 758 protocols, 416 already record a token — learning from age and its square, size and its square, chain reach, the 7-day TVL change, whether a listing date is reported at all, and the shrunk token rate of the protocol's own category; no protocol is given odds by name. The value-if-launched is a Huber-robust regression of log market cap on log TVL fitted to the snapshot's already-trading protocols — one global curve plus a shrunk curve per category with at least 4 trading peers — so the fitted slope, not a hand-set factor, says how launch value grows with size, calibrated per row by peer odds (the median actual-vs-curve vote of its 20 nearest trading peers), growth, maturity and reach. Every value carries a 90% range from 240 seeded bootstrap refits of the whole fit — curves, peer odds and launch odds — and the dashboard reports both halves' out-of-sample checks, computed at run time: a five-fold holdout over the trading set for value (AUC and median error) and a five-fold holdout over all 758 protocols for the odds (AUC and Brier score against the base-rate forecast). Protocols whose token already trades are never ranked — they are the fitting set, listed separately in the dashboard.

The board covers the whole 40-protocol watchlist plus the early protocols below its floor, and every row carries a farm plan whose steps name an action, a position size, a fee and a duration — plus a totals line summing the plan's setup cost, monthly and whole-run fees, weekly minutes and working capital — tailored to the protocol's category, main chain, TVL band and 7-day trend. Each plan closes with a verdict: assuming a launch sets aside 5% of its expected value for early users, the plan's fees break even unless more than a stated number of wallets share that pool equally — FARM at 5,000 break-even wallets or more, MARGINAL from 500, SKIP below. The dashboard is sortable and filterable (chain, category, value band, search) with a detail view per protocol showing its odds, its factor breakdown, its 90% range, its verdict arithmetic and its full plan, plus a ledger tab accounting for every protocol in the snapshot.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

Node 22.18 or later, standard library only. The program writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` to the output directory, deterministically — two runs write identical bytes.

---
<sub>Entered on [make.fun](https://make.fun/?ref=82m6d4nh&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
