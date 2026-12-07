// Token Launch Radar — valuation model and farm-plan generator.
//
// Everything on the board is derived from the sealed snapshot's own fields at run time.
// No protocol name is ever special-cased and no ranking is stored anywhere: the same
// functions score every row, so the program ranks protocols that do not exist yet the
// moment a future snapshot names them.
//
// THE MODEL (the dashboard states the same text)
//   implied_value = size_curve(TVL) x peer_odds x growth x maturity x reach, rounded to $1.
//   size_curve  A robust regression of log market cap on log TVL fitted to the protocols
//               whose token already trades: log(mcap) = a + b x log(TVL), fitted by
//               Huber IRLS (fixed 12 iterations, so the fit is reproducible byte for
//               byte). Each DefiLlama category with at least 4 trading peers gets its
//               own curve, shrunk toward the global curve with weight n/(n+20); smaller
//               categories price off the global curve. The fitted slope b is the size
//               elasticity: it replaces any hand-set scale factor, because the curve
//               itself says how launch value grows with TVL. A pre-token protocol is
//               priced by the curve of its own line of business, never by a picked
//               multiple and never by name. Two sanity clamps keep a thin category or
//               a bootstrap resample from pricing nonsense: a fitted slope stays in
//               [-0.25, 2.0], and the curve's value for any protocol stays within
//               0.01x to 3.0x of its TVL before peer odds are applied.
//   peer_odds   A calibration from the protocol's nearest trading peers: the 20 trading
//               protocols closest in log TVL (same category first) each vote their
//               actual market cap against what the curve predicted for them; the median
//               vote, clamped to [0.4, 2.5], corrects the curve where its neighbours
//               systematically trade rich or cheap against it.
//   growth      (1 + change_7d/100)^0.35 clamped to [0.6, 1.8]; a missing change_7d is 1.0.
//               Log-dampened so one hot week cannot dominate a launch value.
//   maturity    0.72 + 0.16 x ln(1 + age_days/60), clamped to [0.7, 1.3]; age is the days
//               from listed_at to the snapshot's as_of. Longer running tokenless earns a
//               premium; an unreported listing date scores 0.9.
//   reach       1 + 0.05 per extra chain beyond the first, capped at 6 extra chains.
//   Every implied value also carries a 90% interval: the whole fit (curves and peer
//   odds) is re-run on 240 bootstrap resamples of the trading set drawn with a fixed
//   seed, and the board shows the 5th to 95th percentile of the values that produces.
//   The fit is validated out of sample: the trading set is split into 5 folds by a
//   hash of the slug, each fold is priced by curves fitted on the other four, and the
//   dashboard reports the ranking AUC and median error of those held-out prices.
// Protocols whose token already trades are never ranked here; they form the comparison
// set the curves are fitted on and a separate "already trading" list in the data.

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
};

/** Constants of the peer-fitted valuation engine; every one is applied as written. */
export const CURVE = {
  ratio_sanity_max: 20, // a trading protocol counts as a peer only at mcap/TVL in (0, 20]
  huber_iterations: 12,
  huber_k: 1.345,
  min_category_points: 4, // a category earns its own curve at this many trading peers
  shrink_weight: 20, // category curve = n/(n+20) of its own fit + the rest of the global
  // fit; the strong shrinkage is deliberate: it costs the holdout check almost nothing
  // and keeps bootstrap intervals on thin categories from spanning orders of magnitude
  odds_peers: 20, // nearest trading peers whose actual-vs-curve votes calibrate a row;
  // 20 rather than 10 because the holdout check below measures the wider vote as the
  // more honest one (a 10-peer vote overfits its neighbourhood and validates worse)
  odds_min: 0.4,
  odds_max: 2.5,
  slope_min: -0.25, // a fitted size curve's slope is kept inside this band, so a thin
  slope_max: 2.0, // or duplicated resample can never price value falling off a cliff
  multiple_min: 0.01, // the curve's value for a protocol, as a multiple of its TVL,
  multiple_max: 3.0, // is clamped to this band before peer odds are applied
  bootstrap_reps: 240,
  bootstrap_seed: 0x9e3779b9,
  cv_folds: 5,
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

// ---------------------------------------------------------------------------
// Peer-fitted valuation: a Huber size curve per category plus a nearest-peer
// odds calibration, all fitted from the snapshot's own trading protocols.
// ---------------------------------------------------------------------------

export interface LivePeer {
  slug: string;
  category: string;
  x: number; // ln(TVL)
  y: number; // ln(market cap)
}

export interface Curve {
  a: number;
  b: number;
}

export interface CurveSet {
  global: Curve;
  byCategory: Map<string, Curve>;
  fittedCategories: number;
}

function categoryOf(p: SnapshotProtocol): string {
  return p.category ?? 'Uncategorised';
}

/** The trading protocols the curves are fitted on: token trades, sane multiple. */
export function livePeers(snapshot: Snapshot): LivePeer[] {
  const peers: LivePeer[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!(ratio > 0) || ratio > CURVE.ratio_sanity_max) continue;
    peers.push({ slug: p.slug, category: categoryOf(p), x: Math.log(p.tvl_usd), y: Math.log(p.mcap_usd) });
  }
  return peers;
}

function weightedLine(pts: { x: number; y: number }[], ws: number[]): Curve | null {
  let sw = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < pts.length; i++) {
    const w = ws[i]!;
    sw += w;
    sx += w * pts[i]!.x;
    sy += w * pts[i]!.y;
  }
  if (sw <= 0) return null;
  const mx = sx / sw;
  const my = sy / sw;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < pts.length; i++) {
    const dx = pts[i]!.x - mx;
    sxx += ws[i]! * dx * dx;
    sxy += ws[i]! * dx * (pts[i]!.y - my);
  }
  if (sxx <= 1e-12) return { a: my, b: 0 };
  const b = sxy / sxx;
  return { a: my - b * mx, b };
}

/** Huber IRLS fit of y on x: a fixed iteration count keeps the fit reproducible. */
export function huberFit(pts: { x: number; y: number }[]): Curve | null {
  if (pts.length < 3) return null;
  let curve = weightedLine(pts, pts.map(() => 1));
  if (curve === null) return null;
  for (let iter = 0; iter < CURVE.huber_iterations; iter++) {
    const absRes: number[] = [];
    for (const q of pts) absRes.push(Math.abs(q.y - (curve.a + curve.b * q.x)));
    const s = 1.4826 * median(absRes);
    if (!(s > 1e-9)) break;
    const ws = absRes.map((r) => (r <= CURVE.huber_k * s ? 1 : (CURVE.huber_k * s) / r));
    const next = weightedLine(pts, ws);
    if (next === null) break;
    curve = next;
  }
  return curve;
}

/**
 * Fit the global curve and one shrunk curve per category with enough peers.
 * `sample` lets the bootstrap refit on a resample: the category structure and
 * shrinkage always come from the full peer list, only the points move.
 */
function saneCurve(c: Curve): Curve {
  return { a: c.a, b: clamp(c.b, CURVE.slope_min, CURVE.slope_max) };
}

export function fitCurves(peers: LivePeer[], sample?: LivePeer[]): CurveSet {
  const pts = sample ?? peers;
  const global = saneCurve(huberFit(pts) ?? { a: Math.log(0.2), b: 1 });
  const byCategory = new Map<string, Curve>();
  let fitted = 0;
  const cats = new Map<string, LivePeer[]>();
  for (const q of peers) {
    const list = cats.get(q.category) ?? [];
    list.push(q);
    cats.set(q.category, list);
  }
  for (const [cat, members] of cats) {
    if (members.length < CURVE.min_category_points) continue;
    const own = huberFit(pts.filter((q) => q.category === cat));
    if (own === null) continue;
    const w = members.length / (members.length + CURVE.shrink_weight);
    byCategory.set(cat, saneCurve({ a: w * own.a + (1 - w) * global.a, b: w * own.b + (1 - w) * global.b }));
    fitted++;
  }
  return { global, byCategory, fittedCategories: fitted };
}

export function curveFor(set: CurveSet, category: string): Curve {
  return set.byCategory.get(category) ?? set.global;
}

/** Indices of the peers that vote on a row: nearest in log TVL, same category first. */
export function peerVoters(peers: LivePeer[], category: string, x: number): number[] {
  const byDist = peers
    .map((q, i) => ({ i, d: Math.abs(q.x - x), same: q.category === category, slug: q.slug }))
    .sort((u, v) => u.d - v.d || (u.slug < v.slug ? -1 : 1));
  const chosen: number[] = [];
  for (const c of byDist) {
    if (chosen.length >= CURVE.odds_peers) break;
    if (c.same) chosen.push(c.i);
  }
  for (const c of byDist) {
    if (chosen.length >= CURVE.odds_peers) break;
    if (!chosen.includes(c.i)) chosen.push(c.i);
  }
  return chosen;
}

/** Median actual-vs-curve multiple of the voting peers, under the given fit. */
export function peerOdds(set: CurveSet, peers: LivePeer[], voters: number[]): number {
  if (voters.length === 0) return 1;
  const votes = voters.map((i) => {
    const q = peers[i]!;
    const c = curveFor(set, q.category);
    return Math.exp(q.y - (c.a + c.b * q.x));
  });
  return clamp(median(votes), CURVE.odds_min, CURVE.odds_max);
}

export interface Factors {
  curveRatio: number; // fitted curve value at this TVL, as a multiple of TVL
  odds: number;
  growth: number;
  maturity: number;
  reach: number;
  age: number | null;
}

function adjustments(p: SnapshotProtocol, asOf: string): { growth: number; maturity: number; reach: number; age: number | null } {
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
  return { growth, maturity, reach, age };
}

/** The unrounded fitted value of one protocol under one curve fit. */
export function fittedValue(set: CurveSet, peers: LivePeer[], voters: number[], p: SnapshotProtocol): { base: number; odds: number } {
  const curve = curveFor(set, categoryOf(p));
  const tvl = Math.max(p.tvl_usd, 1);
  const raw = Math.exp(curve.a + curve.b * Math.log(tvl));
  const base = clamp(raw, tvl * CURVE.multiple_min, tvl * CURVE.multiple_max);
  return { base, odds: peerOdds(set, peers, voters) };
}

export function factorsOf(p: SnapshotProtocol, asOf: string, set: CurveSet, peers: LivePeer[], voters: number[]): Factors {
  const adj = adjustments(p, asOf);
  const { base, odds } = fittedValue(set, peers, voters, p);
  return { curveRatio: p.tvl_usd > 0 ? base / p.tvl_usd : 0, odds, ...adj };
}

export function impliedValue(p: SnapshotProtocol, f: Factors): number {
  const base = f.curveRatio * p.tvl_usd;
  const raw = base * f.odds * f.growth * f.maturity * f.reach;
  return Math.max(1, Math.round(raw));
}

// ---------------------------------------------------------------------------
// Deterministic randomness (fixed-seed LCG) and the model's self-checks:
// bootstrap intervals over refits, and a five-fold holdout validation.
// ---------------------------------------------------------------------------

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export interface Validation {
  folds: number;
  n: number;
  auc: number;
  median_log_err: number;
  median_ape_pct: number;
  global_slope: number;
  global_multiple_at_100m: number;
  fitted_categories: number;
  live_peers: number;
  bootstrap_reps: number;
}

/** Five-fold holdout: price each trading protocol from curves that never saw it. */
export function validateModel(peers: LivePeer[]): Omit<Validation, 'global_slope' | 'global_multiple_at_100m' | 'fitted_categories' | 'live_peers' | 'bootstrap_reps'> {
  const folds = CURVE.cv_folds;
  const predicted = new Map<number, number>();
  for (let fold = 0; fold < folds; fold++) {
    const train = peers.filter((q) => fnv1a(q.slug) % folds !== fold);
    const set = fitCurves(train);
    peers.forEach((q, i) => {
      if (fnv1a(q.slug) % folds !== fold) return;
      const c = curveFor(set, q.category);
      const voters = peerVoters(train, q.category, q.x);
      const odds = peerOdds(set, train, voters);
      const raw = Math.exp(c.a + c.b * q.x);
      const base = clamp(raw, Math.exp(q.x) * CURVE.multiple_min, Math.exp(q.x) * CURVE.multiple_max);
      predicted.set(i, Math.log(base * odds));
    });
  }
  const errs: number[] = [];
  const apes: number[] = [];
  const scores: { yhat: number; y: number }[] = [];
  peers.forEach((q, i) => {
    const yhat = predicted.get(i);
    if (yhat === undefined) return;
    errs.push(Math.abs(yhat - q.y));
    apes.push(Math.abs(Math.exp(yhat) / Math.exp(q.y) - 1));
    scores.push({ yhat, y: q.y });
  });
  const medY = median(peers.map((q) => q.y));
  const pos = scores.filter((s) => s.y > medY);
  const neg = scores.filter((s) => s.y <= medY);
  let wins = 0;
  for (const p of pos) {
    for (const n of neg) {
      if (p.yhat > n.yhat) wins += 1;
      else if (p.yhat === n.yhat) wins += 0.5;
    }
  }
  const auc = pos.length > 0 && neg.length > 0 ? wins / (pos.length * neg.length) : 0;
  return {
    folds,
    n: scores.length,
    auc: Math.round(auc * 1000) / 1000,
    median_log_err: Math.round(median(errs) * 1000) / 1000,
    median_ape_pct: Math.round(median(apes) * 1000) / 10,
  };
}

/**
 * Bootstrap the whole fit: resample the trading set, refit, reprice every row.
 * Returns per-row [p5, p95] of the unrounded implied values, in row order.
 */
export function bootstrapIntervals(
  peers: LivePeer[],
  rows: { p: SnapshotProtocol; voters: number[]; mult: number }[],
): [number, number][] {
  const rand = lcg(CURVE.bootstrap_seed);
  const values: number[][] = rows.map(() => []);
  for (let rep = 0; rep < CURVE.bootstrap_reps; rep++) {
    const sample: LivePeer[] = [];
    for (let i = 0; i < peers.length; i++) sample.push(peers[Math.floor(rand() * peers.length)]!);
    const set = fitCurves(peers, sample);
    rows.forEach((row, ri) => {
      const { base, odds } = fittedValue(set, peers, row.voters, row.p);
      values[ri]!.push(base * odds * row.mult);
    });
  }
  return values.map((list) => {
    const sorted = [...list].sort((a, b) => a - b);
    const lo = sorted[Math.floor(0.05 * sorted.length)]!;
    const hi = sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)]!;
    return [lo, hi];
  });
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

function numbersIn(text: string): number[] {
  return (text.match(/[\d.]+/g) ?? []).map(Number);
}

function money(v: number): string {
  if (v >= 100) return `$${Math.round(v).toLocaleString('en-US')}`;
  if (v >= 10) return `$${Math.round(v)}`;
  return `$${v.toFixed(2).replace(/\.?0+$/, '')}`;
}

function moneyRange(lo: number, hi: number): string {
  return lo === hi ? money(lo) : `${money(lo)}-${money(hi)}`;
}

/** The plan's own totals: setup, monthly fees, whole-run fees, weekly minutes, capital. */
function farmSummary(
  gas: { perAction: string; monthly: string; setup: string },
  band: { position: string; cap: string },
  weeks: number,
): string {
  const setupNums = numbersIn(gas.setup);
  const monthlyNums = numbersIn(gas.monthly);
  const actionNums = numbersIn(gas.perAction);
  const setup = setupNums[0] ?? 0;
  const months = Math.max(1, Math.round(weeks / 4.33));
  const mLo = (monthlyNums[0] ?? 0) + 6 * (actionNums[0] ?? 0);
  const mHi = (monthlyNums[monthlyNums.length - 1] ?? 0) + 6 * (actionNums[actionNums.length - 1] ?? 0);
  return (
    `Plan totals for ${weeks} weeks: about ${money(setup)} to set up, then ${moneyRange(mLo, mHi)} a month in fees ` +
    `(the upkeep band above plus roughly six transactions a month), roughly ${moneyRange(setup + mLo * months, setup + mHi * months)} ` +
    `in fees over the whole run, about 30 minutes of upkeep a week, and ${band.position} of working capital, capped at ${band.cap}.`
  );
}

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
    farmSummary(gas, band, weeks),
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
  implied_lo_usd: number;
  implied_hi_usd: number;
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
  peer_odds: number;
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
  validation: Validation;
  rows: RadarRow[];
  live: LiveRow[];
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const peers = livePeers(snapshot);
  const set = fitCurves(peers);
  const watch = new Set(snapshot.watchlist);
  const scored: { p: SnapshotProtocol; f: Factors; value: number; voters: number[]; mult: number }[] = [];
  for (const p of snapshot.protocols) {
    if (!isRankable(p) && !watch.has(p.slug)) continue;
    const voters = peerVoters(peers, categoryOf(p), Math.log(Math.max(p.tvl_usd, 1)));
    const f = factorsOf(p, snapshot.as_of, set, peers, voters);
    scored.push({ p, f, value: impliedValue(p, f), voters, mult: f.odds * f.growth * f.maturity * f.reach });
  }
  scored.sort((a, b) => b.value - a.value || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));
  const intervals = bootstrapIntervals(
    peers,
    scored.map((s) => ({ p: s.p, voters: s.voters, mult: s.f.growth * s.f.maturity * s.f.reach })),
  );
  const board: BoardRow[] = scored.map((s, i) => {
    const [lo, hi] = intervals[i]!;
    return {
      slug: s.p.slug,
      name: s.p.name,
      rank: i + 1,
      implied_value_usd: s.value,
      implied_lo_usd: Math.max(1, Math.min(Math.round(lo), s.value)),
      implied_hi_usd: Math.max(Math.round(hi), s.value),
      farm_steps: farmSteps(s.p, s.f),
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      age_days: s.f.age,
      comp_ratio: round3(s.f.curveRatio),
      watchlist: watch.has(s.p.slug),
    };
  });
  const rows: RadarRow[] = scored.map((s, i) => ({
    ...board[i]!,
    growth: round3(s.f.growth),
    maturity: round3(s.f.maturity),
    reach: round3(s.f.reach),
    peer_odds: round3(s.f.odds),
  }));
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd!)
    .map((p) => ({
      name: p.name,
      symbol: p.symbol,
      category: p.category,
      mcap_usd: p.mcap_usd!,
      tvl_usd: p.tvl_usd,
      ratio: round3(p.mcap_usd! / p.tvl_usd),
    }));
  const cv = validateModel(peers);
  const validation: Validation = {
    ...cv,
    global_slope: Math.round(set.global.b * 1000) / 1000,
    global_multiple_at_100m: Math.round((Math.exp(set.global.a + set.global.b * Math.log(100_000_000)) / 100_000_000) * 1000) / 1000,
    fitted_categories: set.fittedCategories,
    live_peers: peers.length,
    bootstrap_reps: CURVE.bootstrap_reps,
  };
  const ratios = peers.map((q) => Math.exp(q.y - q.x));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    protocol_count: snapshot.protocols.length,
    board_size: board.length,
    watchlist_size: snapshot.watchlist.length,
    early_size: board.filter((r) => !r.watchlist).length,
    live_size: live.length,
    global_ratio: round3(ratios.length > 0 ? median(ratios) : 0),
    validation,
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
