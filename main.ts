// Pump.fun 6h Paper Sprint: Sharpest Trading Bot Wins — entry for Ardan
// (@ardanfthllh) on make.fun, competition
// u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.
//
// The grader runs `node /bot/main.ts` (Node 22, TypeScript as-is, standard
// library only, no network). The wire protocol (agent-fun/replay/v2: hello,
// then one batch per slot, one reply of orders per batch) is owned by the
// kit's SDK shim in vendor/makefun-bot.ts, copied byte for byte from the
// kit's sdk/ts/makefun-bot.ts. The trading logic is strategy.ts: a selective
// momentum rider that starts small, adds only into strength, and cuts fast.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

// Guard the hand-in: a hand-edited parameter table with a NaN or a negative
// size would trade nonsense for six hours before anyone noticed. Refuse to
// start unless the sizing and risk numbers are finite and positive; the
// tuned defaults pass untouched, so behaviour is unchanged.
const sizingKeys = [
  'initialSol', 'addSol', 'maxStakeSol', 'maxExposureSol',
  'stopLoss', 'takeProfit', 'probeSol',
] as const;
for (const key of sizingKeys) {
  const value = DEFAULT_PARAMS[key];
  if (!Number.isFinite(value) || value <= 0) {
    console.error(`main.ts: DEFAULT_PARAMS.${key} must be a positive number, got ${value}`);
    process.exit(1);
  }
}
if (DEFAULT_PARAMS.maxStakeSol < DEFAULT_PARAMS.initialSol) {
  console.error('main.ts: maxStakeSol below initialSol; the pyramid could never start');
  process.exit(1);
}

await runBot(createStrategy(DEFAULT_PARAMS));
