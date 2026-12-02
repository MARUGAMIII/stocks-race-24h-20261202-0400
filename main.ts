// Dip-buy mean reversion on tokenized stocks (NVDAX, QQQX, TSLAX), long only.
//
// Idea: these pools move in bursts and then fade. A 1-minute move is mostly noise
// (a full round trip costs ~42 bps in fees, slippage and impact), so the bot never
// chases 1-minute momentum. Instead it buys a dip below the 120-minute mean and
// sells on a fixed profit target (+125 bps from the entry close), a fixed stop
// (−150 bps), or a maximum hold of 360 bars, and it sizes
// down to a quarter when the 240-minute trend is negative, so it does not keep
// catching a falling knife in a grind-down regime.
//
// Per-asset parameters come from a local backtest on the published dev window
// (an exact-integer replay of the harness fill model, validated against
// grade-local on buy-and-hold to the micro-USDC). NVDAX is by far the most
// volatile asset, so it gets the widest dip threshold; QQQX and TSLAX get a
// narrow one. SPYX is not traded: its 60-minute moves are smaller than the
// round-trip cost, so dip-buying it lost money in every backtest variant.
//
// All arithmetic is BigInt, all state comes from the bars and fills the harness
// sends, and nothing reads the clock, the environment or randomness, so two runs
// on the same data produce the same orders.

import { runBars, type BarsState, type Batch, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

const BPS = 10_000n;
const MIN_NOTIONAL = 1_000_000n; // 1 USDC in micro-USDC
const MAX_SLIPPAGE_BPS = 10_000;
const MAX_HOLD_BARS = 360;
const TREND_LOOKBACK = 240;
const MAX_WEIGHT_BPS = 4_900n; // stay under the 5,000 bps cap with margin

interface AssetConfig {
  lookback: number;
  dipBps: bigint;
  targetBps: bigint;
  stopBps: bigint;
  sizeBps: bigint;
}

const CONFIG: Record<string, AssetConfig> = {
  NVDAX: { lookback: 120, dipBps: 80n, targetBps: 125n, stopBps: 150n, sizeBps: 4000n },
  QQQX: { lookback: 120, dipBps: 25n, targetBps: 125n, stopBps: 150n, sizeBps: 3000n },
  TSLAX: { lookback: 120, dipBps: 25n, targetBps: 125n, stopBps: 150n, sizeBps: 3000n },
  // SPYX deliberately absent: untradable at this cost level.
};

interface Entry {
  /** The close of the bar the buy was decided on (the entry reference). */
  price: bigint;
  /** The seq of the bar the buy was decided on. */
  seq: number;
}

/** Closes of bars already processed, oldest first, per symbol. */
const history = new Map<string, bigint[]>();
/** Confirmed entries, keyed by symbol. */
const entries = new Map<string, Entry>();
/** Buys sent but not yet confirmed by a fill, keyed by client id. */
const pendingBuys = new Map<string, { symbol: string; price: bigint; seq: number }>();
let nextClient = 1;

function closesOf(symbol: string): bigint[] {
  let h = history.get(symbol);
  if (h === undefined) {
    h = [];
    history.set(symbol, h);
  }
  return h;
}

/** Mean of the last `n` closes in `hist` (truncated), or null when too short. */
function mean(hist: readonly bigint[], n: number): bigint | null {
  if (hist.length < n) return null;
  let sum = 0n;
  for (let i = hist.length - n; i < hist.length; i++) sum += hist[i]!;
  return sum / BigInt(n);
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (state.warmingUp) return [];

    // Confirm last batch's buys from this batch's fills, so entry prices track
    // buys that actually filled and never buys the market rejected.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') {
        pendingBuys.delete(fill.client_id);
        continue;
      }
      const pending = pendingBuys.get(fill.client_id);
      if (pending !== undefined && fill.side === 'buy') {
        entries.set(pending.symbol, { price: pending.price, seq: pending.seq });
        pendingBuys.delete(fill.client_id);
      }
    }

    const sells: SellInput[] = [];
    const buys: BuyInput[] = [];
    let cashLeft = state.cash;
    const symbols = state.hello.symbols.map((s) => s.symbol);

    for (const symbol of symbols) {
      const cfg = CONFIG[symbol];
      if (cfg === undefined) continue;
      const close = state.close(symbol);
      if (close === null) continue;
      const hist = closesOf(symbol);
      const held = state.positions.get(symbol);

      if (held !== undefined) {
        // Entry reference: the decided close of the confirmed buy, or, if that
        // record is ever missing, the price implied by the position's cost basis.
        let entry = entries.get(symbol);
        if (entry === undefined) {
          const sym = state.symbols.get(symbol);
          if (sym !== undefined && held.qty > 0n) {
            const implied =
              (held.cost * 10n ** BigInt(sym.qty_scale + sym.price_scale)) /
              (held.qty * 10n ** BigInt(state.hello.capital.quote_scale));
            entry = { price: implied, seq: batch.seq };
            entries.set(symbol, entry);
          }
        }
        if (entry !== undefined) {
          const up = (entry.price * (BPS + cfg.targetBps)) / BPS;
          const down = (entry.price * (BPS - cfg.stopBps)) / BPS;
          const tooOld = batch.seq - entry.seq >= MAX_HOLD_BARS;
          if (close >= up || close <= down || tooOld) {
            sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
            entries.delete(symbol);
          }
        }
        continue;
      }

      // Not held: look for a dip below the 120-bar mean.
      const sma = mean(hist, cfg.lookback);
      if (sma === null) continue;
      if (close * BPS > sma * (BPS - cfg.dipBps)) continue;

      let sizeBps = cfg.sizeBps;
      if (hist.length >= TREND_LOOKBACK) {
        const old = hist[hist.length - TREND_LOOKBACK]!;
        if (close < old) sizeBps = sizeBps / 4n; // downtrend: quarter size
      }
      let amount = (state.equity * sizeBps) / BPS;
      const byWeight = (state.equity * MAX_WEIGHT_BPS) / BPS;
      if (amount > byWeight) amount = byWeight;
      if (amount > cashLeft) amount = cashLeft;
      if (amount < MIN_NOTIONAL) continue;

      const clientId = `b${nextClient++}`;
      pendingBuys.set(clientId, { symbol, price: close, seq: batch.seq });
      buys.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: clientId });
      cashLeft -= amount;
    }

    // Fold this batch's bars into history only after deciding on them.
    for (const bar of batch.bars) closesOf(bar.symbol).push(BigInt(bar.c));

    return [...sells, ...buys];
  },
});
