import { readCachedBacktest, readCachedFeed, writeCachedBacktest } from './cache.js';
import { evaluateNewsGuard, getMarketHoursState } from './calendar.js';
import { ALL_FEEDS, getUsdBias, METAL_PAIRS, pointsToPips, roundPrice } from './instruments.js';
import { getFeedBars } from './marketData.js';
import { evaluateFiveFilterStrategy } from './strategy.js';
import type {
  BacktestPairSummary,
  BacktestResult,
  BacktestTrade,
  DailyRiskState,
  MetalPair,
  OhlcBar,
  UsdBias,
  UsdLockState,
} from './types.js';

function findBarsUpTo(bars: OhlcBar[], ts: number, limit: number): OhlcBar[] {
  // Binary search upper bound
  let lo = 0;
  let hi = bars.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].t <= ts) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (ans < 0) return [];
  const start = Math.max(0, ans - limit + 1);
  return bars.slice(start, ans + 1);
}

interface SimOpenTrade {
  id: string;
  pair: MetalPair;
  direction: 'BUY' | 'SELL';
  usdBias: UsdBias;
  status: 'PENDING' | 'ACTIVE' | 'TP1_HIT';
  entryPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  riskPoints: number;
  createdAt: number;
  expiresAt: number;
}

export async function runWalkForwardBacktest(): Promise<BacktestResult> {
  // Ensure all 6 feeds are loaded (preferring cached bars first; zero-warmup Yahoo fallback if any missing)
  await Promise.all(ALL_FEEDS.map((f) => getFeedBars(f.feedId)));

  const feeds: Record<MetalPair, { m15: OhlcBar[]; h1: OhlcBar[]; h4: OhlcBar[] }> = {
    'XAU/USD': {
      m15: readCachedFeed('XAU_USD_15min')?.bars ?? [],
      h1: readCachedFeed('XAU_USD_1h')?.bars ?? [],
      h4: readCachedFeed('XAU_USD_4h')?.bars ?? [],
    },
    'XAG/USD': {
      m15: readCachedFeed('XAG_USD_15min')?.bars ?? [],
      h1: readCachedFeed('XAG_USD_1h')?.bars ?? [],
      h4: readCachedFeed('XAG_USD_4h')?.bars ?? [],
    },
  };

  // Build sorted timeline of M15 timestamps across both metals
  const timelineSet = new Set<number>();
  for (const pair of METAL_PAIRS) {
    for (const b of feeds[pair].m15.slice(60)) {
      timelineSet.add(b.t);
    }
  }
  const timeline = Array.from(timelineSet).sort((a, b) => a - b);

  // Build O(1) lookup maps for M15 bars by timestamp
  const barMap: Record<MetalPair, Map<number, OhlcBar>> = {
    'XAU/USD': new Map(feeds['XAU/USD'].m15.map((b) => [b.t, b])),
    'XAG/USD': new Map(feeds['XAG/USD'].m15.map((b) => [b.t, b])),
  };

  const openTrades: SimOpenTrade[] = [];
  const closedTrades: BacktestTrade[] = [];
  const dailyCounts = new Map<string, { signals: number; slHits: number }>();

  const filterRejections = {
    filter1H4Trend: 0,
    filter2H1OrderBlock: 0,
    filter3LiquiditySweep: 0,
    filter4M15BosFvg: 0,
    filter5SessionNewsCap: 0,
    usdCorrelationLock: 0,
  };

  const getDaily = (ts: number) => {
    const key = new Date(ts).toISOString().slice(0, 10);
    if (!dailyCounts.has(key)) dailyCounts.set(key, { signals: 0, slHits: 0 });
    return { key, rec: dailyCounts.get(key)! };
  };

  // Walk-forward bar-by-bar simulation
  for (let idx = 0; idx < timeline.length; idx++) {
    const ts = timeline[idx];
    const market = getMarketHoursState(ts);
    const news = evaluateNewsGuard(ts);

    // 1. Update open / pending trades against current M15 bar
    for (let t = openTrades.length - 1; t >= 0; t--) {
      const tr = openTrades[t];
      const bar = barMap[tr.pair].get(ts);

      if (!market.isOpen) {
        if (tr.status === 'PENDING') {
          openTrades.splice(t, 1);
          continue;
        }
        const mark = bar?.c ?? tr.entryPrice;
        const diff = tr.direction === 'BUY' ? mark - tr.entryPrice : tr.entryPrice - mark;
        const r = tr.status === 'TP1_HIT' ? Math.max(0.75, diff / tr.riskPoints) : diff / tr.riskPoints;
        const pts = roundPrice(tr.pair, tr.status === 'TP1_HIT' ? Math.max(diff, 0.75 * tr.riskPoints) : diff);
        closedTrades.push({
          id: tr.id,
          pair: tr.pair,
          direction: tr.direction,
          usdBias: tr.usdBias,
          entryTime: tr.createdAt,
          exitTime: ts,
          entryPrice: tr.entryPrice,
          exitPrice: roundPrice(tr.pair, mark),
          stopLoss: tr.stopLoss,
          tp1: tr.tp1,
          tp2: tr.tp2,
          status: 'SETTLED',
          rMultiple: Number(r.toFixed(2)),
          points: pts,
          pips: pointsToPips(tr.pair, pts),
        });
        openTrades.splice(t, 1);
        continue;
      }

      if (!bar) continue;

      if (tr.status === 'PENDING') {
        if (news.cancelPendingWindow || ts >= tr.expiresAt) {
          openTrades.splice(t, 1);
          continue;
        }
        const filled = tr.direction === 'BUY' ? bar.l <= tr.entryPrice : bar.h >= tr.entryPrice;
        if (filled) {
          tr.status = 'ACTIVE';
        } else {
          continue;
        }
      }

      if (tr.status === 'ACTIVE') {
        const hitSl = tr.direction === 'BUY' ? bar.l <= tr.stopLoss : bar.h >= tr.stopLoss;
        const hitTp1 = tr.direction === 'BUY' ? bar.h >= tr.tp1 : bar.l <= tr.tp1;

        if (hitSl) {
          const pts = roundPrice(tr.pair, -tr.riskPoints);
          closedTrades.push({
            id: tr.id,
            pair: tr.pair,
            direction: tr.direction,
            usdBias: tr.usdBias,
            entryTime: tr.createdAt,
            exitTime: ts,
            entryPrice: tr.entryPrice,
            exitPrice: tr.stopLoss,
            stopLoss: tr.stopLoss,
            tp1: tr.tp1,
            tp2: tr.tp2,
            status: 'SL_HIT',
            rMultiple: -1.0,
            points: pts,
            pips: pointsToPips(tr.pair, pts),
          });
          getDaily(ts).rec.slHits += 1;
          openTrades.splice(t, 1);
          continue;
        }
        if (hitTp1) {
          tr.status = 'TP1_HIT';
          tr.stopLoss = tr.entryPrice; // Break-Even on TP1
        }
      }

      if (tr.status === 'TP1_HIT') {
        const hitTp2 = tr.direction === 'BUY' ? bar.h >= tr.tp2 : bar.l <= tr.tp2;
        const hitBe = tr.direction === 'BUY' ? bar.l <= tr.stopLoss : bar.h >= tr.stopLoss;

        if (hitTp2) {
          const pts = roundPrice(tr.pair, 2.25 * tr.riskPoints);
          closedTrades.push({
            id: tr.id,
            pair: tr.pair,
            direction: tr.direction,
            usdBias: tr.usdBias,
            entryTime: tr.createdAt,
            exitTime: ts,
            entryPrice: tr.entryPrice,
            exitPrice: tr.tp2,
            stopLoss: tr.stopLoss,
            tp1: tr.tp1,
            tp2: tr.tp2,
            status: 'TP2_HIT',
            rMultiple: 2.25,
            points: pts,
            pips: pointsToPips(tr.pair, pts),
          });
          openTrades.splice(t, 1);
        } else if (hitBe) {
          const pts = roundPrice(tr.pair, 0.75 * tr.riskPoints);
          closedTrades.push({
            id: tr.id,
            pair: tr.pair,
            direction: tr.direction,
            usdBias: tr.usdBias,
            entryTime: tr.createdAt,
            exitTime: ts,
            entryPrice: tr.entryPrice,
            exitPrice: tr.entryPrice,
            stopLoss: tr.stopLoss,
            tp1: tr.tp1,
            tp2: tr.tp2,
            status: 'TP1_BE',
            rMultiple: 0.75,
            points: pts,
            pips: pointsToPips(tr.pair, pts),
          });
          openTrades.splice(t, 1);
        }
      }
    }

    // 2. Skip new entry scans when session closed or news blackout
    if (!market.isOpen || news.inBlackout || news.cancelPendingWindow) {
      filterRejections.filter5SessionNewsCap += 1;
      continue;
    }

    // Check every 4th bar (hourly) or on fresh M15 bars while open slots exist
    const { key: dayKey, rec: dayRec } = getDaily(ts);
    if (dayRec.signals >= 2 || dayRec.slHits >= 2) {
      filterRejections.filter5SessionNewsCap += 1;
      continue;
    }

    const dailyRisk: DailyRiskState = {
      utcDate: dayKey,
      signalsToday: dayRec.signals,
      maxSignalsPerDay: 2,
      slHitsToday: dayRec.slHits,
      maxSlHitsPerDay: 2,
      halted: dayRec.slHits >= 2,
    };

    for (const pair of METAL_PAIRS) {
      if (!barMap[pair].has(ts)) continue;
      if (openTrades.some((o) => o.pair === pair)) continue;

      const usdLock: UsdLockState = {
        USD_LONG: {
          locked: openTrades.some((o) => o.usdBias === 'USD_LONG'),
          signalId: null,
          pair: openTrades.find((o) => o.usdBias === 'USD_LONG')?.pair ?? null,
        },
        USD_SHORT: {
          locked: openTrades.some((o) => o.usdBias === 'USD_SHORT'),
          signalId: null,
          pair: openTrades.find((o) => o.usdBias === 'USD_SHORT')?.pair ?? null,
        },
      };

      const m15Slice = findBarsUpTo(feeds[pair].m15, ts, 90);
      const h1Slice = findBarsUpTo(feeds[pair].h1, ts, 90);
      const h4Slice = findBarsUpTo(feeds[pair].h4, ts, 220);

      if (m15Slice.length < 30 || h1Slice.length < 30 || h4Slice.length < 55) continue;

      const evalRes = evaluateFiveFilterStrategy({
        pair,
        m15: m15Slice,
        h1: h1Slice,
        h4: h4Slice,
        nowMs: ts,
        dailyRisk,
        usdLock,
      });

      if (!evalRes.filters[0].passed) filterRejections.filter1H4Trend += 1;
      else if (!evalRes.filters[1].passed) filterRejections.filter2H1OrderBlock += 1;
      else if (!evalRes.filters[2].passed) filterRejections.filter3LiquiditySweep += 1;
      else if (!evalRes.filters[3].passed) filterRejections.filter4M15BosFvg += 1;
      else if (!evalRes.filters[4].passed) {
        if (evalRes.blockedReason?.includes('USD Correlation Lock')) {
          filterRejections.usdCorrelationLock += 1;
        } else {
          filterRejections.filter5SessionNewsCap += 1;
        }
      }

      if (evalRes.allPassed && evalRes.proposedSetup) {
        const setup = evalRes.proposedSetup;
        const usdBias = getUsdBias(setup.direction);
        if (usdLock[usdBias].locked) {
          filterRejections.usdCorrelationLock += 1;
          continue;
        }

        const sessionEnd = new Date(ts);
        sessionEnd.setUTCHours(22, 0, 0, 0);
        openTrades.push({
          id: `bt_${pair.replace('/', '')}_${ts}`,
          pair,
          direction: setup.direction,
          usdBias,
          status: 'PENDING',
          entryPrice: setup.entryPrice,
          stopLoss: setup.stopLoss,
          tp1: setup.tp1,
          tp2: setup.tp2,
          riskPoints: setup.riskDistance,
          createdAt: ts,
          expiresAt: Math.min(ts + 90 * 60_000, sessionEnd.getTime()),
        });
        dayRec.signals += 1;
        dailyRisk.signalsToday = dayRec.signals;
        if (dayRec.signals >= 2) break;
      }
    }
  }

  // Aggregate stats
  let wins = 0;
  let losses = 0;
  let breakevens = 0;
  let grossProfitR = 0;
  let grossLossR = 0;
  let totalR = 0;
  let totalPoints = 0;
  let peakR = 0;
  let maxDrawdownR = 0;

  const equityCurve: BacktestResult['equityCurve'] = [];

  closedTrades.forEach((tr, i) => {
    if (tr.rMultiple > 0) {
      wins += 1;
      grossProfitR += tr.rMultiple;
    } else if (tr.rMultiple < 0) {
      losses += 1;
      grossLossR += Math.abs(tr.rMultiple);
    } else {
      breakevens += 1;
    }
    totalR = Number((totalR + tr.rMultiple).toFixed(2));
    totalPoints = Number((totalPoints + tr.points).toFixed(3));
    if (totalR > peakR) peakR = totalR;
    const dd = Number((peakR - totalR).toFixed(2));
    if (dd > maxDrawdownR) maxDrawdownR = dd;

    equityCurve.push({
      index: i + 1,
      timestamp: tr.exitTime,
      cumulativeR: totalR,
      pair: tr.pair,
    });
  });

  const buildPairSummary = (pair: MetalPair): BacktestPairSummary => {
    const pt = closedTrades.filter((t) => t.pair === pair);
    const pw = pt.filter((t) => t.rMultiple > 0).length;
    const pl = pt.filter((t) => t.rMultiple < 0).length;
    const pb = pt.filter((t) => t.rMultiple === 0).length;
    const gp = pt.filter((t) => t.rMultiple > 0).reduce((a, b) => a + b.rMultiple, 0);
    const gl = pt.filter((t) => t.rMultiple < 0).reduce((a, b) => a + Math.abs(b.rMultiple), 0);
    const tr = pt.reduce((a, b) => a + b.rMultiple, 0);
    const tp = pt.reduce((a, b) => a + b.points, 0);
    const tpips = pt.reduce((a, b) => a + b.pips, 0);
    return {
      pair,
      trades: pt.length,
      wins: pw,
      losses: pl,
      breakevens: pb,
      winRatePct: pw + pl > 0 ? Number(((pw / (pw + pl)) * 100).toFixed(1)) : 0,
      totalR: Number(tr.toFixed(2)),
      totalPoints: Number(tp.toFixed(3)),
      totalPips: Number(tpips.toFixed(1)),
      profitFactor: gl > 0 ? Number((gp / gl).toFixed(2)) : gp > 0 ? 9.99 : 0,
    };
  };

  const result: BacktestResult = {
    runAt: Date.now(),
    feedsUsed: ALL_FEEDS.filter((f) => (readCachedFeed(f.feedId)?.barCount ?? 0) > 0).length,
    totalBarsScanned:
      feeds['XAU/USD'].m15.length +
      feeds['XAU/USD'].h1.length +
      feeds['XAU/USD'].h4.length +
      feeds['XAG/USD'].m15.length +
      feeds['XAG/USD'].h1.length +
      feeds['XAG/USD'].h4.length,
    trades: closedTrades.slice().reverse(),
    summary: {
      totalTrades: closedTrades.length,
      wins,
      losses,
      breakevens,
      winRatePct: wins + losses > 0 ? Number(((wins / (wins + losses)) * 100).toFixed(1)) : 0,
      avgRR: closedTrades.length > 0 ? Number((totalR / closedTrades.length).toFixed(2)) : 0,
      profitFactor: grossLossR > 0 ? Number((grossProfitR / grossLossR).toFixed(2)) : grossProfitR > 0 ? 9.99 : 0,
      totalR,
      maxDrawdownR,
      totalPoints,
    },
    perPair: {
      'XAU/USD': buildPairSummary('XAU/USD'),
      'XAG/USD': buildPairSummary('XAG/USD'),
    },
    filterRejections,
    equityCurve,
  };

  writeCachedBacktest(result);
  return result;
}

export function getLatestBacktestOrEmpty(): BacktestResult | null {
  return readCachedBacktest();
}

export function backtestToCsv(result: BacktestResult): string {
  const header = [
    'ID',
    'Pair',
    'Direction',
    'USD_Bias',
    'Entry_Time_UTC',
    'Exit_Time_UTC',
    'Entry_Price',
    'Exit_Price',
    'Stop_Loss',
    'TP1',
    'TP2',
    'Status',
    'R_Multiple',
    'Points',
    'Pips',
  ].join(',');

  const rows = result.trades.map((t) =>
    [
      t.id,
      t.pair,
      t.direction,
      t.usdBias,
      new Date(t.entryTime).toISOString(),
      new Date(t.exitTime).toISOString(),
      t.entryPrice,
      t.exitPrice,
      t.stopLoss,
      t.tp1,
      t.tp2,
      t.status,
      t.rMultiple,
      t.points,
      t.pips,
    ].join(','),
  );

  return [header, ...rows].join('\n');
}
