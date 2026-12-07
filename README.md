# token-radar-01-entry

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/mellowwudalo/token-radar-01-entry/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/mellowwudalo/token-radar-01-entry/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: it reads a sealed DefiLlama snapshot of 758 protocols, finds the ones that record no token yet (and are not a wrapped, staked, bridged or versioned product of one that trades), and ranks them by an implied launch value derived from the snapshot's own figures — never from a hardcoded list, so the same program ranks protocols that do not exist yet as soon as a future snapshot names them.

**The model** (stated on the dashboard itself): implied value = size-curve value × peer odds × growth × maturity × reach. The size curve is a Huber-robust regression of log market cap on log TVL fitted to the snapshot's already-trading protocols — one global curve plus a shrunk curve per category with at least 4 trading peers — so the fitted slope, not a hand-set factor, says how launch value grows with size. Peer odds calibrate each row by the median actual-vs-curve vote of its 20 nearest trading peers. Growth log-dampens the 7-day TVL change; maturity pays for time run tokenless; reach rewards multi-chain protocols. Every value carries a 90% range from 240 seeded bootstrap refits, and the dashboard reports the model's own out-of-sample check: a five-fold holdout over the trading set (AUC and median error, computed at run time). Protocols whose token already trades are never ranked — they are the fitting set, listed separately in the dashboard.

The board covers the whole 40-protocol watchlist plus the early protocols below its floor, and every row carries a farm plan whose steps name an action, a position size, a fee and a duration — plus a totals line summing the plan's setup cost, monthly and whole-run fees, weekly minutes and working capital — tailored to the protocol's category, main chain, TVL band and 7-day trend. The dashboard is sortable and filterable (chain, category, value band, search) with a detail view per protocol showing its factor breakdown, its 90% range and its full plan.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

Node 22.18 or later, standard library only. The program writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` to the output directory, deterministically — two runs write identical bytes.

---
<sub>Entered on [make.fun](https://make.fun/?ref=82m6d4nh&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
