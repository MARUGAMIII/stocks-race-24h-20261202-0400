# stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/MARUGAMIII/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/MARUGAMIII/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A dip-buy mean-reversion bot for the make.fun "Race a tokenized stock trading bot live for 24 hours" competition. It trades NVDAX, QQQX and TSLAX (tokenized stocks on Solana) on 1-minute bars, long only, starting from $1,000 paper money.

## Strategy

1-minute moves are mostly noise against a ~42 bps round-trip cost (10 bps fee
+ 5 bps slippage + pool impact), so the bot never chases 1-minute momentum.
Instead it buys a dip below the 120-minute mean and sells on a fixed profit
target (+125 bps from the entry close), a fixed stop (−150 bps), or a maximum
hold of 360 bars. When the 240-minute trend is negative it sizes down to a
quarter, so it does not keep catching a falling knife in a grind-down regime.

Per-asset parameters (from an exact-integer backtest on the published dev
window, validated against `grade-local` on buy-and-hold to the micro-USDC):

| asset | dip below SMA-120 | target | stop | size (% equity) |
|-------|-------------------|--------|------|-----------------|
| NVDAX | 80 bps | +125 bps | −150 bps | 40% |
| QQQX  | 25 bps | +125 bps | −150 bps | 30% |
| TSLAX | 25 bps | +125 bps | −150 bps | 30% |

SPYX is not traded: its 60-minute moves are smaller than the round-trip cost,
so dip-buying it lost money in every backtest variant.

Dev-window backtest: net PnL **+$15.82**, 23 trades, max drawdown 0.8%
(vs buy-and-hold +$1.96, momentum −$36.40, ema-cross −$64.77,
rsi-bollinger −$31.87, adx-momentum −$54.51).

## How it works

- `main.ts` is the entrypoint (Node 22, erasable TypeScript, standard library
  only). All arithmetic is `BigInt` and all state comes from the bars and
  fills the harness sends, so two runs on the same data produce the same
  orders.
- `vendor/makefun-bars.ts` is a byte-for-byte copy of the kit's SDK shim.
- Entry prices are recorded only when a buy's fill is confirmed in the next
  batch, so a rejected order never leaves a phantom entry behind.

## Run it

```sh
node main.ts
```

Grade locally with the kit (process driver when Docker is unavailable):

```
node cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=damar-anggara&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
