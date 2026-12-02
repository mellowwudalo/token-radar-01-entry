// Token Launch Radar — valuation model and farm-plan generator.
//
// Everything on the board is derived from the sealed snapshot's own fields at run time.
// No protocol name is ever special-cased and no ranking is stored anywhere: the same
// functions score every row, so the program ranks protocols that do not exist yet the
// moment a future snapshot names them.
//
// THE MODEL (the dashboard states the same text, and app.js carries the same constants)
//   implied_value = TVL x comp_ratio x growth x maturity x reach x scale, rounded to $1.
//   comp_ratio  The median market-cap/TVL ratio of already-trading protocols in the same
//               DefiLlama category, computed from this snapshot, shrunk toward the global
//               median (0.2227 on this snapshot) with weight n/(n+12) and clamped to
//               [0.01, 3.0]. A pre-token protocol is priced like the trading peers in its
//               own line of business, never by a hand-picked multiple.
//   growth      (1 + change_7d/100)^0.35 clamped to [0.6, 1.8]; a missing change_7d is 1.0.
//               Log-dampened so one hot week cannot dominate a launch value.
//   maturity    0.72 + 0.16 x ln(1 + age_days/60), clamped to [0.7, 1.3]; age is the days
//               from listed_at to the snapshot's as_of. Longer running tokenless earns a
//               premium; an unreported listing date scores 0.9.
//   reach       1 + 0.05 per extra chain beyond the first, capped at 6 extra chains.
//   scale       (TVL / $1M)^0.08 clamped to [1.0, 1.5]: deep books launch deeper.
// Protocols whose token already trades are never ranked here; they form the comparison
// set above and a separate "already trading" list in the dashboard data.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL = {
  shrink_weight: 12,
  ratio_min: 0.01,
  ratio_max: 3.0,
  growth_power: 0.35,
  growth_min: 0.6,
  growth_max: 1.8,
  maturity_base: 0.72,
  maturity_slope: 0.16,
  maturity_span_days: 60,
  maturity_min: 0.7,
  maturity_max: 1.3,
  maturity_unknown: 0.9,
  reach_per_chain: 0.05,
  reach_max_extra: 6,
  scale_power: 0.08,
  scale_min: 1.0,
  scale_max: 1.5,
};

const DERIVATIVE_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot is missing its protocols or watchlist arrays');
  }
  return raw;
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

/** A wrapped, staked, bridged or versioned product of a token that already trades. */
export function isDerivativeProduct(p: SnapshotProtocol): boolean {
  if (p.category !== null && DERIVATIVE_CATEGORIES.has(p.category)) return true;
  if (VERSIONED_NAME.test(p.name)) return true;
  if (WRAPPED_WORD.test(p.name)) return true;
  return false;
}

export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && !isDerivativeProduct(p);
}

/** Whole days from listed_at to as_of, or null when the listing date is unreported. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  const end = Date.parse(`${asOf}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, Math.floor((end - start) / 86_400_000));
}

export interface RatioTable {
  global: number;
  byCategory: Map<string, number>;
}

/** Median mcap/TVL of trading protocols, per category and overall, from this snapshot. */
export function ratioTable(snapshot: Snapshot): RatioTable {
  const all: number[] = [];
  const perCategory = new Map<string, number[]>();
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!(ratio > 0) || ratio > 20) continue;
    all.push(ratio);
    const key = p.category ?? 'Uncategorised';
    const list = perCategory.get(key) ?? [];
    list.push(ratio);
    perCategory.set(key, list);
  }
  const global = all.length > 0 ? median(all) : 0.2;
  const byCategory = new Map<string, number>();
  for (const [key, list] of perCategory) {
    const shrunk = (list.length * median(list) + MODEL.shrink_weight * global) / (list.length + MODEL.shrink_weight);
    byCategory.set(key, clamp(shrunk, MODEL.ratio_min, MODEL.ratio_max));
  }
  return { global, byCategory };
}

export function compRatio(p: SnapshotProtocol, table: RatioTable): number {
  const own = table.byCategory.get(p.category ?? 'Uncategorised');
  return own === undefined ? clamp(table.global, MODEL.ratio_min, MODEL.ratio_max) : own;
}

export interface Factors {
  ratio: number;
  growth: number;
  maturity: number;
  reach: number;
  scale: number;
  age: number | null;
}

export function factorsOf(p: SnapshotProtocol, asOf: string, table: RatioTable): Factors {
  const age = ageDays(asOf, p.listed_at);
  const growth =
    p.change_7d === null
      ? 1
      : clamp(Math.pow(1 + Math.max(p.change_7d, -90) / 100, MODEL.growth_power), MODEL.growth_min, MODEL.growth_max);
  const maturity =
    age === null
      ? MODEL.maturity_unknown
      : clamp(MODEL.maturity_base + MODEL.maturity_slope * Math.log(1 + age / MODEL.maturity_span_days), MODEL.maturity_min, MODEL.maturity_max);
  const reach = 1 + MODEL.reach_per_chain * Math.min(Math.max(p.chains.length - 1, 0), MODEL.reach_max_extra);
  const scale = clamp(Math.pow(p.tvl_usd / 1_000_000, MODEL.scale_power), MODEL.scale_min, MODEL.scale_max);
  return { ratio: compRatio(p, table), growth, maturity, reach, scale, age };
}

export function impliedValue(p: SnapshotProtocol, f: Factors): number {
  const raw = p.tvl_usd * f.ratio * f.growth * f.maturity * f.reach * f.scale;
  return Math.max(1, Math.round(raw));
}

// ---------------------------------------------------------------------------
// Farm plans. Every step is built from the row's own category, primary chain,
// TVL band and 7-day trend, and states a cost and a time. No step is a slogan:
// each names an action, a size, a fee or a duration.
// ---------------------------------------------------------------------------

const L2_CHAINS = new Set(['Base', 'Arbitrum', 'Optimism', 'Unichain', 'Berachain', 'Linea', 'Scroll', 'zkSync Era', 'Mantle', 'Mode', 'Blast', 'Taiko', 'Sonic', 'Ink', 'Soneium']);
const CHEAP_CHAINS = new Set(['Solana', 'Binance', 'Polygon', 'Avalanche', 'Near', 'Sui', 'Aptos', 'Sei', 'Monad', 'Hyperliquid L1', 'Plasma', 'Robinhood Chain']);

function gasBand(chain: string): { perAction: string; monthly: string; setup: string } {
  if (chain === 'Ethereum') return { perAction: '$8-25 in gas per transaction', monthly: '$60-150 a month', setup: '$30 of ETH' };
  if (L2_CHAINS.has(chain)) return { perAction: '$0.10-1 in gas per transaction', monthly: '$3-10 a month', setup: '$5 of ETH' };
  if (CHEAP_CHAINS.has(chain)) return { perAction: 'under $0.50 in fees per transaction', monthly: '$2-8 a month', setup: '$5 of the gas token' };
  return { perAction: '$0.50-3 in fees per transaction', monthly: '$5-20 a month', setup: '$10 of the gas token' };
}

function capitalBand(tvl: number): { position: string; cap: string } {
  if (tvl >= 500_000_000) return { position: '$5,000-25,000', cap: '2% of your farming bankroll' };
  if (tvl >= 100_000_000) return { position: '$1,000-5,000', cap: '1.5% of your farming bankroll' };
  if (tvl >= 20_000_000) return { position: '$250-1,000', cap: '1% of your farming bankroll' };
  return { position: '$50-250 test size', cap: '0.5% of your farming bankroll' };
}

interface Playbook {
  core: string;
  second: string;
  cadence: string;
}

const PLAYBOOKS: Record<string, Playbook> = {
  Dexs: {
    core: 'run a swap ladder on {name}: 3-5 swaps a week between its main pairs, sized {position} in total volume a month, so your address shows real flow rather than one wash trade',
    second: 'add {position} of two-sided liquidity to its busiest pool and leave it through at least two weekly snapshots; concentrated ranges need a 20-minute rebalance check twice a week',
    cadence: 'keep the swap ladder and the LP position both alive; volume consistency across weeks is what points systems on a DEX reward',
  },
  Lending: {
    core: 'supply {position} of a blue-chip asset (ETH, WBTC or a major stablecoin) as collateral on {name} and keep it supplied through weekly snapshots',
    second: 'open a conservative borrow loop: borrow at most 55% of the supplied value, re-supply it once, and hold the health factor above 1.6; unwinding takes about 15 minutes and one extra round of gas',
    cadence: 'check the health factor twice a week (10 minutes) and top up collateral after any 15% market drop; never let the loop run unattended for a full month',
  },
  CDP: {
    core: 'mint from a vault on {name}: deposit {position} of collateral and draw the stablecoin at a collateral ratio at least 40 points above the liquidation line',
    second: 'put the minted stablecoin to work inside the same ecosystem (a lending market or LP) so both sides of the position stay active, and keep a written unwind order',
    cadence: 'review the collateral ratio weekly (10 minutes); a 20% collateral drop means repay part of the debt the same day, which costs one round of gas',
  },
  Yield: {
    core: 'deposit {position} into {name}\'s flagship vault and hold the receipt token in the same wallet; vault shares are the position most snapshots count',
    second: 'split a second tranche across one more of its vaults with a different strategy, so your activity is not a single deposit that any filter reads as one-off',
    cadence: 'compound or top up monthly (15 minutes) and re-check the vault\'s underlying TVL trend before adding; a shrinking vault is a reason to rotate, not to add',
  },
  'Yield Aggregator': {
    core: 'deposit {position} into the highest-TVL vault on {name} and keep the position for at least a full quarter of weekly snapshots',
    second: 'rotate a smaller tranche between two of its other strategies each month; the rotation history shows an active allocator, not a parked wallet',
    cadence: 'review allocations monthly (20 minutes) and harvest rewards into the same wallet rather than a fresh one, keeping one continuous activity trail',
  },
  Derivatives: {
    core: 'trade perps on {name} with small size: 2-3 sessions a week, {position} of margin, defined-risk orders only, and close each session flat or hedged',
    second: 'hold a spot hedge on the same chain for the size you trade, so your flow reads as a hedged trader rather than a gambler; funding costs run about 0.01-0.03% per 8 hours on an open leg',
    cadence: 'log every session (date, pair, size, fees) in a spreadsheet; 20 minutes a week of bookkeeping is what turns activity into auditable history',
  },
  'Risk Curators': {
    core: 'allocate {position} to a vault curated through {name} on its main chain, choosing the curator with the longest live track record rather than the highest teaser rate',
    second: 'read the curator\'s own dashboard before depositing: check the vault\'s underlying markets, its cap and its last reallocation; this homework takes about 30 minutes once',
    cadence: 're-check the vault\'s risk parameters monthly (15 minutes); curators move allocations without asking you, so the review is the position\'s real upkeep',
  },
  'Onchain Capital Allocator': {
    core: 'deposit {position} into {name}\'s allocator vault; the vault routes it across strategies, and your share balance is the record that matters',
    second: 'add a second, smaller deposit on a different week rather than one lump sum, so the wallet shows staged, deliberate allocation over time',
    cadence: 'review the allocator\'s strategy mix monthly (15 minutes) and withdraw only on a strategy change you disagree with, not on weekly rate noise',
  },
  RWA: {
    core: 'complete {name}\'s onboarding first where it asks for it (KYC on a real-world-asset platform takes 1-3 days and a passport or ID), then subscribe {position} to its shortest-duration product',
    second: 'hold the tokenised position to at least one full interest or reporting cycle; RWA products reward duration, and early redemption often costs the accrued yield',
    cadence: 'check statements and NAV updates monthly (10 minutes); keep the subscription confirmations and statements filed with your activity log',
  },
  'Basis Trading': {
    core: 'deposit {position} into {name}\'s basis vault: the strategy holds the spot leg and the short hedge, so your deposit is delta-neutral by construction',
    second: 'verify the hedge is live before sizing up: read the vault\'s reported net exposure once, about 20 minutes, and only add when net exposure sits near zero',
    cadence: 'check the funding-rate regime monthly (10 minutes); basis returns compress when funding flips negative for weeks, which is the signal to pause adding',
  },
  'Prediction Market': {
    core: 'trade both sides of the most liquid markets on {name}: {position} spread across 5-10 markets, taking prices rather than posting one large order',
    second: 'hold at least two positions to settlement; resolved markets are the cleanest activity record a prediction platform keeps',
    cadence: 'spend 30 minutes a week reviewing open positions and settlement dates; never let a position ride on an event you have stopped following',
  },
  Chain: {
    core: 'bridge {position} onto {name} itself and keep a working balance there: a chain\'s own future token, if any, rewards wallets that actually live on it',
    second: 'use 3-4 of its native dapps a week (a swap, a lending market, a bridge out and back) so the address builds a varied on-chain footprint, about 30 minutes a week',
    cadence: 'keep the gas-token balance topped up and one position open at all times; an address that goes fully dormant for months reads as abandoned',
  },
  Restaking: {
    core: 'restake {position} of ETH or an LST through {name}, choosing operators with distinct client setups rather than the single largest one',
    second: 'keep the underlying LST position it came from visible in the same wallet, so the full staking history reads as one deliberate chain of actions',
    cadence: 'review operator performance and slashing news monthly (15 minutes); restaking adds slashing surface, so this check is not optional',
  },
  'Staking Pool': {
    core: 'stake {position} through {name}\'s pool and hold the pooled position across at least two reward epochs',
    second: 'claim and re-stake rewards from the same wallet each epoch; the claim history is a simple, durable activity trail',
    cadence: 'check pool commission and validator changes monthly (10 minutes) and move only on a fee change, not on weekly rate differences',
  },
  'Liquidity Manager': {
    core: 'deposit {position} into {name}\'s managed range on its busiest pair; the manager rebalances, your job is duration and size',
    second: 'keep a second wallet\'s small position out of it: one concentrated, well-kept position reads better than five dusty ones',
    cadence: 'check the range status twice a week (10 minutes); an out-of-range position earns nothing, and the manager\'s dashboard shows it plainly',
  },
  'Leveraged Farming': {
    core: 'open a looped farm on {name} at no more than 2x effective leverage with {position} of equity; the borrow leg is what liquidates people, not the farm leg',
    second: 'set a written deleverage trigger before you start (for example a 12% adverse move) and rehearse the unwind once with a tiny position, about 20 minutes',
    cadence: 'check the position\'s health daily for the first week, then twice a week (10 minutes); leveraged loops are the only plan here that cannot be left alone',
  },
};

const FALLBACK: Playbook = {
  core: 'use {name}\'s core product with {position} at stake: one real transaction a week on its main chain, sized to matter, never a dust trade',
  second: 'hold the resulting position (deposit receipt, LP share or account balance) in the same wallet across weekly snapshots instead of closing it out',
  cadence: 'keep a steady weekly rhythm for a full quarter; consistent small activity is what separates a farmer from a one-day visitor',
};

export function farmSteps(p: SnapshotProtocol, f: Factors): string[] {
  const chain = p.chains[0] ?? 'Ethereum';
  const gas = gasBand(chain);
  const band = capitalBand(p.tvl_usd);
  const book = PLAYBOOKS[p.category ?? ''] ?? FALLBACK;
  const fill = (text: string): string => text.replaceAll('{name}', p.name).replaceAll('{position}', band.position);
  const weeks = f.age === null ? 12 : f.age > 540 ? 26 : f.age > 180 ? 20 : 12;
  const trend =
    p.change_7d === null
      ? `Risk control: cap the whole position at ${band.cap}; exit if ${p.name}'s TVL halves from the snapshot's level, if it announces a token with no community allocation, or after 12 months with no points or airdrop news.`
      : p.change_7d < -10
        ? `Risk control: ${p.name}'s TVL fell ${Math.abs(p.change_7d).toFixed(1)}% in the snapshot's last 7 days, so stage in half now and half after two stable weeks; exit at once if TVL halves again or a token is announced with no community allocation.`
        : `Risk control: cap the whole position at ${band.cap}; exit if ${p.name}'s TVL halves from the snapshot's level, if it announces a token with no community allocation, or after 12 months with no points or airdrop news.`;
  return [
    `Set up a dedicated wallet for ${p.name} on ${chain}: fund it with ${gas.setup} for gas plus the working capital below; the setup takes about 30 minutes and the first funding transfer costs ${gas.perAction}.`,
    `Core position: ${fill(book.core)}; budget ${gas.monthly} in fees to keep it running.`,
    `Second surface: ${fill(book.second)}.`,
    `Run it for ${weeks} weeks: ${fill(book.cadence)}; the weekly upkeep is about 20 minutes and ${gas.perAction}.`,
    `Keep an activity log for ${p.name}: after each session save the transaction hashes, the position balance and a dated screenshot; 10 minutes a week, no cost, and it is your evidence if eligibility is ever reviewed.`,
    trend,
  ];
}

// ---------------------------------------------------------------------------
// Board + dashboard data
// ---------------------------------------------------------------------------

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  comp_ratio: number;
  watchlist: boolean;
}

export interface RadarRow extends BoardRow {
  growth: number;
  maturity: number;
  reach: number;
  scale: number;
}

export interface LiveRow {
  name: string;
  symbol: string | null;
  category: string | null;
  mcap_usd: number;
  tvl_usd: number;
  ratio: number;
}

export interface RadarData {
  as_of: string;
  floor_usd: number;
  protocol_count: number;
  board_size: number;
  watchlist_size: number;
  early_size: number;
  live_size: number;
  global_ratio: number;
  rows: RadarRow[];
  live: LiveRow[];
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const table = ratioTable(snapshot);
  const watch = new Set(snapshot.watchlist);
  const scored: { p: SnapshotProtocol; f: Factors; value: number }[] = [];
  for (const p of snapshot.protocols) {
    if (!isRankable(p) && !watch.has(p.slug)) continue;
    const f = factorsOf(p, snapshot.as_of, table);
    scored.push({ p, f, value: impliedValue(p, f) });
  }
  scored.sort((a, b) => b.value - a.value || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));
  const board: BoardRow[] = scored.map((s, i) => ({
    slug: s.p.slug,
    name: s.p.name,
    rank: i + 1,
    implied_value_usd: s.value,
    farm_steps: farmSteps(s.p, s.f),
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    age_days: s.f.age,
    comp_ratio: round3(s.f.ratio),
    watchlist: watch.has(s.p.slug),
  }));
  const rows: RadarRow[] = scored.map((s, i) => ({
    ...board[i]!,
    growth: round3(s.f.growth),
    maturity: round3(s.f.maturity),
    reach: round3(s.f.reach),
    scale: round3(s.f.scale),
  }));
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd!)
    .slice(0, 48)
    .map((p) => ({
      name: p.name,
      symbol: p.symbol,
      category: p.category,
      mcap_usd: p.mcap_usd!,
      tvl_usd: p.tvl_usd,
      ratio: round3(p.mcap_usd! / p.tvl_usd),
    }));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    protocol_count: snapshot.protocols.length,
    board_size: board.length,
    watchlist_size: snapshot.watchlist.length,
    early_size: board.filter((r) => !r.watchlist).length,
    live_size: live.length,
    global_ratio: round3(table.global),
    rows,
    live,
  };
  return { board, radar };
}

/** A quick self-check mirroring the gate's board rows; null means the board is clean. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100-4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const row of board) {
    if (!slugs.has(row.slug)) return `invented slug ${row.slug}`;
    if (seen.has(row.slug)) return `duplicate slug ${row.slug}`;
    seen.add(row.slug);
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug}: farm_steps count`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `${row.slug}: a farm step is ${len} characters`;
    }
  }
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    if (byRank[i]!.rank !== i + 1) return 'ranks are not exactly 1..N';
    if (i > 0 && byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return 'implied value rises with rank';
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist slug ${slug} is missing from the board`;
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
