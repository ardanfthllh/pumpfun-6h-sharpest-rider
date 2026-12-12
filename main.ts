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

await runBot(createStrategy(DEFAULT_PARAMS));
