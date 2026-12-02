# token-radar-01-entry

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/mellowwudalo/token-radar-01-entry/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/mellowwudalo/token-radar-01-entry/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: it reads a sealed DefiLlama snapshot of 758 protocols, finds the ones that record no token yet (and are not a wrapped, staked, bridged or versioned product of one that trades), and ranks them by an implied launch value derived from the snapshot's own figures — never from a hardcoded list, so the same program ranks protocols that do not exist yet as soon as a future snapshot names them.

**The model** (stated on the dashboard itself): implied value = TVL × comp ratio × growth × maturity × reach × scale. The comp ratio is the median market-cap/TVL of already-trading protocols in the same category, computed from the snapshot and shrunk toward the global median; growth log-dampens the 7-day TVL change; maturity pays for time run tokenless; reach and scale reward multi-chain, deep-book protocols. Protocols whose token already trades are never ranked — they are the comparison set, listed separately in the dashboard.

The board covers the whole 40-protocol watchlist plus the early protocols below its floor, and every row carries a farm plan whose steps name an action, a position size, a fee and a duration, tailored to the protocol's category, main chain, TVL band and 7-day trend. The dashboard is sortable and filterable (chain, category, value band, search) with a detail view per protocol showing its factor breakdown and full plan.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

Node 22.18 or later, standard library only. The program writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` to the output directory, deterministically — two runs write identical bytes.

---
<sub>Entered on [make.fun](https://make.fun/?ref=82m6d4nh&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
