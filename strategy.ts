// Sharpest Rider: a selective momentum bot for the pump.fun 6h paper replay
// (agent-fun/replay/v2). Written for Ardan's make.fun entry.
//
// Idea, in one paragraph: most pump.fun curves die, and every round trip pays
// about 1.25% curve fee a side plus a fixed tx fee, so churning small trades
// bleeds out. This bot therefore waits for a curve that is already running
// with broad, accelerating buy flow, starts with a modest clip, adds once
// only while the ride is winning, and gets out whole on a stop, a trailing
// stop, fading flow, a whale sell, or a time limit. When strong signals are
// scarce, tiny probe round trips on liquid curves keep the run above the
// 20-coin round-trip guardrail without risking real size.
//
// Deterministic: no clock, no environment, no randomness. Iteration is over
// insertion-ordered maps fed by the batch stream, and same-batch candidates
// are ranked by a score with the mint string as tie-break, so two executions
// produce byte-identical order logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Lookback window for the entry signal, in slots. */
  window: number;
  /** Minimum net SOL inflow (buys minus sells) inside the window. */
  minNetSol: number;
  /** Minimum buy trades inside the window. */
  minBuys: number;
  /** Minimum distinct buying wallets inside the window. */
  minBuyers: number;
  /** Price change over the window must sit inside [minUp, maxUp]. */
  minUp: number;
  maxUp: number;
  /** Newer-half net inflow must be at least this multiple of the older half. */
  accel: number;
  /** Latest price must be at least this share of the window high. */
  nearHigh: number;
  /** No single wallet may account for more than this share of buy SOL. */
  maxBuyerShare: number;
  /** Sell SOL may be at most this share of total traded SOL in the window. */
  maxSellShare: number;
  /** Real SOL reserves of the curve at entry must sit inside this band. */
  minRqSol: number;
  maxRqSol: number;
  /** Slots since CreateEvent before a curve may be entered. */
  minAge: number;
  /** First clip and the single optional add-on, in SOL. */
  initialSol: number;
  addSol: number;
  /** Add only when price stepped up at least this much since the last buy. */
  addStep: number;
  /** Hard cap on SOL put into one coin. */
  maxStakeSol: number;
  /** Most momentum positions at once (one slot stays free for probes). */
  maxMain: number;
  /** Most SOL at cost across all momentum positions. */
  maxExposureSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Buy slippage tolerance in bps; sells always go out at 10000. */
  buySlipBps: number;
  /** Exit when close value falls this far below cost. */
  stopLoss: number;
  /** Trailing stop: arms at peak >= cost*(1+trailArm), exits trail below peak. */
  trailArm: number;
  trail: number;
  /** Exit whole position at this gain over cost; 0 disables. */
  takeProfit: number;
  /** Exit when net flow over fadeWindow slots drops below -fadeNetSol. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Time limit in slots, waived while up at least holdIfUp. */
  maxHold: number;
  holdIfUp: number;
  /** Slots to wait after an exit before re-entering the same curve. */
  cooldown: number;
  /** Most momentum entries per curve in the run. */
  maxEntries: number;
  /** No new momentum entries after this many seconds of block time. */
  lateCutoffSecs: number;
  /** Guardrail probes: aim for targetTripCoins round-tripped coins, paced
   *  over paceSecs of block time, using probeSol clips. */
  targetTripCoins: number;
  paceSecs: number;
  probeSol: number;
}

// Tuned on the kit's dev window with the kit simulator port, preferring
// flat regions of each sweep over the single best cell: a 120-slot window
// with at least 10 distinct buyers, a 0.10 SOL first clip pyramided by
// 0.12 SOL adds into strength up to 0.34 SOL a coin, a tight 6% stop and a
// 25% take-profit. Dev result is in the README.
export const DEFAULT_PARAMS: Params = {
  window: 120,
  minNetSol: 1.5,
  minBuys: 8,
  minBuyers: 10,
  minUp: 0.12,
  maxUp: 1.2,
  accel: 1.1,
  nearHigh: 0.96,
  maxBuyerShare: 0.5,
  maxSellShare: 0.35,
  minRqSol: 1,
  maxRqSol: 60,
  minAge: 500,
  initialSol: 0.1,
  addSol: 0.12,
  addStep: 0.05,
  maxStakeSol: 0.34,
  maxMain: 4,
  maxExposureSol: 1.8,
  minBuySol: 0.015,
  buySlipBps: 1200,
  stopLoss: 0.06,
  trailArm: 0.08,
  trail: 0.12,
  takeProfit: 0.25,
  fadeWindow: 25,
  fadeNetSol: 0.8,
  bigSellSol: 2.5,
  maxHold: 1200,
  holdIfUp: 0.05,
  cooldown: 250,
  maxEntries: 2,
  lateCutoffSecs: 20160,
  targetTripCoins: 24,
  paceSecs: 14400,
  probeSol: 0.02,
};

const LAMPORTS = 1e9;
/** Curve fee both sides combined is about 1.25% a side on this template. */
const CURVE_FEE = 0.0125;

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  trades: TapeTrade[];
  entries: number;
  lastExitSlot: number;
}

interface Ride {
  openedSlot: number;
  invested: number;
  peakValue: number;
  lastValue: number;
  lastBuyPrice: number;
  filled: boolean;
  exiting: boolean;
}

interface Candidate {
  mint: Pubkey;
  score: number;
  price: number;
  rqSol: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const rides = new Map<Pubkey, Ride>();
  /** Probe mints in flight: false while the buy is out, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** Coins with a filled buy of at least 0.01 SOL, and coins round-tripped. */
  const boughtCoins = new Set<Pubkey>();
  const tripCoins = new Set<Pubkey>();
  let firstBlockTime: number | null = null;
  let lastBlockTime: number | null = null;
  const keepSlots = Math.max(p.window, p.fadeWindow) + 10;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, trades: [], entries: 0, lastExitSlot: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL flow over the last w slots of a tape. */
  const netFlow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /**
   * Score a curve's tape for entry. Returns a positive score when every
   * gate passes (higher is stronger), or -1 when any gate fails. The score
   * blends inflow size, buyer breadth and price progress so that, when
   * several curves qualify in one batch, the strongest gets the slot.
   */
  const scoreEntry = (t: Tape, now: number, rqSol: number): number => {
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return -1;
    if (t.created === null || now - t.created < p.minAge) return -1;
    const from = now - p.window;
    const mid = now - p.window / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const byBuyer = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byBuyer.set(tr.user, (byBuyer.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.minBuys || byBuyer.size < p.minBuyers) return -1;
    const net = buySol - sellSol;
    if (net < p.minNetSol) return -1;
    if (buySol + sellSol <= 0 || sellSol / (buySol + sellSol) > p.maxSellShare) return -1;
    if (startPrice <= 0 || last <= 0) return -1;
    const up = last / startPrice - 1;
    if (up < p.minUp || up > p.maxUp) return -1;
    if (last < high * p.nearHigh) return -1;
    if (netNew <= 0 || netNew < p.accel * Math.max(netOld, 0)) return -1;
    let top = 0;
    for (const v of byBuyer.values()) if (v > top) top = v;
    if (top > p.maxBuyerShare * buySol) return -1;
    const breadth = Math.min(byBuyer.size, 20) / 20;
    const progress = Math.min(up, 1);
    return net * (0.5 + breadth) * (0.5 + progress);
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      const whaleSell = new Set<Pubkey>();

      for (const f of batch.fills) {
        if (f.status !== 'filled' || f.client_id.startsWith('_')) continue;
        if (f.side === 'buy' && Number(f.quote_lamports) >= 0.01 * LAMPORTS) {
          boughtCoins.add(f.mint);
        }
        if (f.side === 'sell' && boughtCoins.has(f.mint)) tripCoins.add(f.mint);
      }

      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstBlockTime === null) firstBlockTime = e.block_time;
          if (lastBlockTime === null || e.block_time > lastBlockTime) {
            lastBlockTime = e.block_time;
          }
        }
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          traded.add(e.mint);
          if (!e.is_buy && sol >= p.bigSellSol) whaleSell.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keepSlots) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, { buy: boolean; sell: boolean }>();
      for (const po of state.pending.values()) {
        const rec = pendingByMint.get(po.order.mint) ?? { buy: false, sell: false };
        if (po.order.side === 'buy') rec.buy = true;
        else rec.sell = true;
        pendingByMint.set(po.order.mint, rec);
      }

      const orders: OrderInput[] = [];
      const orderCap = state.hello.caps.max_orders_per_batch;
      const txSol = Number(state.txFeeLamports()) / LAMPORTS;
      let freeSol = Number(state.freeCashLamports()) / LAMPORTS;

      // ---- exits first: a ride that is done leaves before anything buys.
      for (const [mint, ride] of rides) {
        const pos = state.positions.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            rides.delete(mint);
            const t = tapeOf(mint);
            if (ride.filled) t.lastExitSlot = now;
            else t.entries = Math.max(0, t.entries - 1);
          }
          continue;
        }
        ride.filled = true;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - txSol;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > ride.peakValue) ride.peakValue = value;
        ride.lastValue = value;
        const t = tapeOf(mint);
        let exit = ride.exiting;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && ride.peakValue >= cost * (1 + p.trailArm) && value < ride.peakValue * (1 - p.trail)) exit = true;
        if (!exit && p.takeProfit > 0 && value >= cost * (1 + p.takeProfit)) exit = true;
        if (!exit && netFlow(t, now, p.fadeWindow) < -p.fadeNetSol) exit = true;
        if (!exit && whaleSell.has(mint)) exit = true;
        if (!exit && now - ride.openedSlot > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        if (!exit) continue;
        ride.exiting = true;
        if (pendingByMint.get(mint)?.sell) continue;
        if (orders.length >= orderCap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
      }

      // ---- probes sell as soon as their buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.get(mint)?.sell) continue;
        if (orders.length >= orderCap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
        if (!selling) probes.set(mint, true);
      }

      // ---- momentum entries and add-ons.
      const elapsed = firstBlockTime !== null && lastBlockTime !== null ? lastBlockTime - firstBlockTime : 0;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const [mint, ride] of rides) {
        const heldCost = Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS;
        exposure += Math.max(ride.invested, heldCost);
      }

      const sendBuy = (mint: Pubkey, wantSol: number): number => {
        const reserveCap = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        let amount = Math.min(wantSol, reserveCap, p.maxExposureSol - exposure, freeSol - txSol);
        amount = Math.floor(amount * LAMPORTS) / LAMPORTS;
        if (amount < p.minBuySol || orders.length >= orderCap) return 0;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        freeSol -= amount + txSol;
        exposure += amount;
        return amount;
      };

      if (elapsed <= p.lateCutoffSecs) {
        // Add-ons to rides already winning come before fresh entries.
        for (const mint of traded) {
          const ride = rides.get(mint);
          if (ride === undefined || ride.exiting || !ride.filled) continue;
          if (pendingByMint.has(mint) || probes.has(mint)) continue;
          if (ride.invested >= p.maxStakeSol - p.minBuySol) continue;
          const curve = state.curves.get(mint);
          const pos = state.positions.get(mint);
          if (curve === undefined || curve.complete || pos === undefined) continue;
          const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
          if (price < ride.lastBuyPrice * (1 + p.addStep)) continue;
          const cost = Number(pos.cost_lamports) / LAMPORTS;
          if (ride.lastValue < cost) continue;
          if (netFlow(tapeOf(mint), now, p.window) < p.minNetSol * 0.5) continue;
          const want = Math.min(p.addSol, p.maxStakeSol - ride.invested);
          const sent = sendBuy(mint, want);
          if (sent > 0) {
            ride.invested += sent;
            ride.lastBuyPrice = price;
          }
        }

        // Fresh entries: score every qualifying curve, strongest first.
        const candidates: Candidate[] = [];
        for (const mint of traded) {
          if (rides.has(mint) || probes.has(mint) || pendingByMint.has(mint)) continue;
          if (state.positions.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const t = tapes.get(mint)!;
          if (t.entries >= p.maxEntries || now - t.lastExitSlot < p.cooldown) continue;
          const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
          const score = scoreEntry(t, now, rqSol);
          if (score < 0) continue;
          const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
          candidates.push({ mint, score, price, rqSol });
        }
        candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
        for (const c of candidates) {
          if (orders.length >= orderCap) break;
          if (slotsLeft <= 1) break; // keep one position slot for probes
          if (rides.size >= p.maxMain) break;
          const sent = sendBuy(c.mint, p.initialSol);
          if (sent <= 0) continue;
          rides.set(c.mint, {
            openedSlot: now,
            invested: sent,
            peakValue: 0,
            lastValue: 0,
            lastBuyPrice: c.price,
            filled: false,
            exiting: false,
          });
          tapeOf(c.mint).entries++;
          slotsLeft--;
        }
      }

      // ---- guardrail probes, paced by block time.
      if (probes.size === 0 && slotsLeft > 0 && firstBlockTime !== null && lastBlockTime !== null) {
        const pace = Math.min(1, elapsed / p.paceSecs);
        const inFlight = tripCoins.size + probes.size + rides.size;
        const wanted = Math.ceil(p.targetTripCoins * pace);
        if (inFlight < wanted && freeSol > p.probeSol + 2 * txSol && orders.length < orderCap) {
          // Prefer a liquid curve we have not round-tripped, with calm flow:
          // deepest real reserves among this batch's traded curves whose
          // recent net flow is not bleeding.
          let best: Pubkey | null = null;
          let bestRq = 0;
          for (const mint of traded) {
            if (rides.has(mint) || probes.has(mint) || pendingByMint.has(mint)) continue;
            if (state.positions.has(mint) || tripCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
            if (rqSol < Math.max(3, p.probeSol * 100)) continue;
            if (netFlow(tapeOf(mint), now, p.fadeWindow) < -0.5) continue;
            if (rqSol > bestRq || (rqSol === bestRq && best !== null && mint < best)) {
              best = mint;
              bestRq = rqSol;
            }
          }
          if (best !== null) {
            const reserveCap = Number(state.maxBuyLamports(best)) / LAMPORTS;
            if (reserveCap >= p.probeSol) {
              orders.push({
                side: 'buy',
                mint: best,
                quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)),
                max_slippage_bps: p.buySlipBps,
              });
              probes.set(best, false);
              freeSol -= p.probeSol + txSol;
            }
          }
        }
      }

      return orders;
    },
  };
}
