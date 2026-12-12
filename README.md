# Pump.fun 6h Paper Sprint — Sharpest Rider

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/ardanfthllh/pumpfun-6h-sharpest-rider/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/ardanfthllh/pumpfun-6h-sharpest-rider/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

Entry for the [make.fun](https://make.fun) competition **Pump.fun 6h Paper
Sprint: Sharpest Trading Bot Wins**
(`u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3`, $2, free entry).
The bot manages 10 SOL of paper money across pump.fun bonding-curve tokens
on a 6-hour replay of real chain data, ranked by net PnL. A paid place
needs net PnL above holding cash, a round trip of at least 0.01 SOL on at
least 20 coins, and max drawdown of 50% or less.

## Strategy

A selective momentum rider, not a scalper: every round trip pays about
1.25% curve fee a side plus a fixed tx fee, so churning small trades
bleeds out while winners ride trends.

- **Entry:** a curve at least 500 slots old whose last 120 slots show
  accelerating buy pressure — net inflow of at least 1.5 SOL, at least 8
  buys from at least 10 distinct wallets, no wallet over half the buy
  SOL, sells under 35% of traded SOL, price up 12–120% over the window
  and within 4% of its window high, real SOL reserves between 1 and 60.
  When several curves qualify in one batch, a score blending inflow,
  buyer breadth and price progress picks the strongest first.
- **Sizing:** first clip 0.10 SOL, pyramided by 0.12 SOL adds only while
  the ride is winning and the price stepped up 5% from the last buy, up
  to 0.34 SOL per coin, 4 momentum positions, 1.8 SOL total exposure.
  Every buy is clipped to the 1%-of-real-reserves cap and to free cash.
- **Exits:** whole position out on a 6% stop loss, a 25% take-profit, a
  trailing stop (arms at +8% peak, exits on a 12% pullback), fading flow
  (net outflow over 25 slots), any single sell of 2.5 SOL or more, or a
  1,200-slot time limit waived while up 5%. At most 2 entries per curve,
  250-slot cooldown after an exit, no fresh entries in the last stretch.
- **Guardrail probes:** tiny 0.02 SOL round trips on the most liquid
  calm curve, paced by block time toward 24 round-tripped coins, keep
  the run above the 20-coin minimum when strong signals are scarce.

Deterministic by construction: no clock, no environment, no randomness;
iteration only over insertion-ordered maps fed by the batch stream, with
the mint string breaking score ties. Two local runs are byte-identical.

## Local backtest

Replayed on the kit's dev window with the kit's own simulator port
(`tools/sim.ts` from the pilot momentum baseline, kept outside this repo):

- **Net PnL +0.2726 SOL** on 10 SOL paper capital, 85 fills, 26 coins
  (all 26 round-tripped), 37 round trips, 6 winning trips, max drawdown
  1.07%, 1 rejected order, 1 failed tx
- Without failed txs +0.2727 SOL; at 2x fees still +0.1470 SOL
- Same window for reference: the kit's pilot momentum baseline scores
  −9.387 SOL with 95% drawdown, and holding cash scores exactly 0
- Honest caveat: the single best trip (+0.276 SOL) is most of the profit,
  so the dev score leans on one runner; parameters were chosen from flat
  regions of each sweep rather than the single best cell

## Layout

- `main.ts` — entrypoint the grader runs (`node /bot/main.ts`, Node 22,
  standard library only, no network).
- `strategy.ts` — the rider: entry scoring, sizing, exits, probes.
- `vendor/makefun-bot.ts` — the kit's `agent-fun/replay/v2` SDK shim,
  copied byte for byte from `sdk/ts/makefun-bot.ts`; it owns the
  stdin/stdout wire (hello, one batch per slot, one reply per batch).

## License

MIT — see [LICENSE](LICENSE).
