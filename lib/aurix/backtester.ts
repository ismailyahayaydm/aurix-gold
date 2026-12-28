import { readCachedBacktest, readCachedFeed, writeCachedBacktest } from './cache.js';
import { evaluateNewsGuard, getMarketHoursState } from './calendar.js';
import { ALL_FEEDS, getUsdBias, METAL_PAIRS, PAIR_SPECS, pointsToPips, roundPrice } from './instruments.js';
import { getFeedBars } from './marketData.js';
import { evaluateFiveFilterStrategy } from './strategy.js';
import type {
  BacktestMetricsSummary,
  BacktestMode,
  BacktestPairSummary,
  BacktestResult,
  BacktestSessionSummary,
  BacktestTrade,
  DailyRiskState,
  EntryTimeframe,
  ExecutionMode,
  MetalPair,
  OhlcBar,
  SignalTier,
  TradingSessionBucket,
  UsdBias,
  UsdLockState,
} from './types.js';

const MODE_LABELS: Record<BacktestMode, string> = {
  MODE_A_M15_ONLY: 'Mode A · Original M15-Only Confirmation',
  MODE_B_M5_WITH_M15_CONTEXT: 'Mode B · M5 Confirmation + M15 Context',
  MODE_C_M15_WITH_M5_REFINEMENT: 'Mode C · M15 Confirmation + M5 Refinement',
};

function findBarsUpTo(bars: OhlcBar[], ts: number, limit: number): OhlcBar[] {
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
  entryTimeframe: EntryTimeframe;
  signalTier: SignalTier;
  executionMode: ExecutionMode;
  session: TradingSessionBucket;
  status: 'PENDING' | 'ACTIVE' | 'TP1_HIT';
  entryPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  riskPoints: number;
  spreadPoints: number;
  slippagePoints: number;
  createdAt: number;
  expiresAt: number;
}

function summarizeTradeSet(
  trades: BacktestTrade[],
  mode: BacktestMode,
): BacktestMetricsSummary {
  let wins = 0;
  let losses = 0;
  let breakevens = 0;
  let grossProfitR = 0;
  let grossLossR = 0;
  let totalR = 0;
  let totalPoints = 0;
  let peakR = 0;
  let maxDrawdownR = 0;
  let m5Trades = 0;
  let m15Trades = 0;
  let tierATrades = 0;
  let tierBTrades = 0;

  for (const tr of trades) {
    if (tr.entryTimeframe === 'M5') m5Trades += 1;
    else m15Trades += 1;
    if (tr.signalTier === 'TIER_A_REVERSAL') tierATrades += 1;
    else tierBTrades += 1;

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
  }

  const totalTrades = trades.length;
  const decided = wins + losses;
  const winRatePct = decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : 0;
  const avgWinR = wins > 0 ? grossProfitR / wins : 0;
  const avgLossR = losses > 0 ? grossLossR / losses : 0;
  const winFrac = totalTrades > 0 ? wins / totalTrades : 0;
  const lossFrac = totalTrades > 0 ? losses / totalTrades : 0;
  const expectancyR = totalTrades > 0 ? Number((winFrac * avgWinR - lossFrac * avgLossR).toFixed(2)) : 0;
  const avgRR = totalTrades > 0 ? Number((totalR / totalTrades).toFixed(2)) : 0;
  const profitFactor =
    grossLossR > 0 ? Number((grossProfitR / grossLossR).toFixed(2)) : grossProfitR > 0 ? 9.99 : 0;
  const falseBreakoutRatePct =
    totalTrades > 0 ? Number(((losses / totalTrades) * 100).toFixed(1)) : 0;

  return {
    mode,
    label: MODE_LABELS[mode],
    totalTrades,
    wins,
    losses,
    breakevens,
    winRatePct,
    avgRR,
    expectancyR,
    profitFactor,
    totalR,
    maxDrawdownR,
    totalPoints,
    falseBreakoutRatePct,
    m5Trades,
    m15Trades,
    tierATrades,
    tierBTrades,
  };
}

function simulateSingleMode(
  strategyMode: BacktestMode,
  feeds: Record<MetalPair, { m5: OhlcBar[]; m15: OhlcBar[]; h1: OhlcBar[]; h4: OhlcBar[] }>,
  feedsUsed: number,
  totalBarsScanned: number,
): BacktestResult {
  // Align backtest start to overlapping window where both M5 and M15 historical data exist
  const m5MinTs = Math.min(
    feeds['XAU/USD'].m5[40]?.t ?? Infinity,
    feeds['XAG/USD'].m5[40]?.t ?? Infinity,
  );
  const useM5Clock = strategyMode !== 'MODE_A_M15_ONLY' && Number.isFinite(m5MinTs);

  const timelineSet = new Set<number>();
  for (const pair of METAL_PAIRS) {
    const driver = useM5Clock ? feeds[pair].m5 : feeds[pair].m15;
    for (const b of driver.slice(40)) {
      if (Number.isFinite(m5MinTs) && b.t >= m5MinTs) {
        timelineSet.add(b.t);
      } else if (!Number.isFinite(m5MinTs)) {
        timelineSet.add(b.t);
      }
    }
  }
  const timeline = Array.from(timelineSet).sort((a, b) => a - b);

  const barMap: Record<MetalPair, Map<number, OhlcBar>> = {
    'XAU/USD': new Map((useM5Clock ? feeds['XAU/USD'].m5 : feeds['XAU/USD'].m15).map((b) => [b.t, b])),
    'XAG/USD': new Map((useM5Clock ? feeds['XAG/USD'].m5 : feeds['XAG/USD'].m15).map((b) => [b.t, b])),
  };

  const openTrades: SimOpenTrade[] = [];
  const closedTrades: BacktestTrade[] = [];
  const dailyCounts = new Map<string, { signals: number; slHits: number }>();
  const lastSlByPair = new Map<MetalPair, number>();
  const usedFvgKeys = new Set<string>();

  const filterRejections = {
    filter1H4Trend: 0,
    filter2H1OrderBlock: 0,
    filter3LiquiditySweep: 0,
    filter4BosFvg: 0,
    filter5SessionNewsCap: 0,
    usdCorrelationLock: 0,
  };

  const getDaily = (ts: number) => {
    const key = new Date(ts).toISOString().slice(0, 10);
    if (!dailyCounts.has(key)) dailyCounts.set(key, { signals: 0, slHits: 0 });
    return { key, rec: dailyCounts.get(key)! };
  };

  for (let idx = 0; idx < timeline.length; idx++) {
    const ts = timeline[idx];
    const market = getMarketHoursState(ts);
    const news = evaluateNewsGuard(ts);

    // 1. Update open trades on strictly chronological bar closes (zero look-ahead)
    for (let t = openTrades.length - 1; t >= 0; t--) {
      const tr = openTrades[t];
      const bar = barMap[tr.pair].get(ts);

      if (!market.isOpen) {
        if (tr.status === 'PENDING') {
          openTrades.splice(t, 1);
          continue;
        }
        const mark = bar?.c ?? tr.entryPrice;
        const exitCost = tr.slippagePoints;
        const rawDiff = tr.direction === 'BUY' ? mark - tr.entryPrice - exitCost : tr.entryPrice - mark - exitCost;
        const r = tr.status === 'TP1_HIT' ? Math.max(0.7, rawDiff / tr.riskPoints) : rawDiff / tr.riskPoints;
        const pts = roundPrice(tr.pair, tr.status === 'TP1_HIT' ? Math.max(rawDiff, 0.7 * tr.riskPoints) : rawDiff);
        closedTrades.push({
          id: tr.id,
          pair: tr.pair,
          direction: tr.direction,
          usdBias: tr.usdBias,
          entryTimeframe: tr.entryTimeframe,
          signalTier: tr.signalTier,
          executionMode: tr.executionMode,
          session: tr.session,
          entryTime: tr.createdAt,
          exitTime: ts,
          entryPrice: tr.entryPrice,
          exitPrice: roundPrice(tr.pair, mark),
          stopLoss: tr.stopLoss,
          tp1: tr.tp1,
          tp2: tr.tp2,
          spreadPoints: tr.spreadPoints,
          slippagePoints: tr.slippagePoints,
          status: 'SETTLED',
          rMultiple: Number(r.toFixed(2)),
          points: pts,
          pips: pointsToPips(tr.pair, pts),
        });
        openTrades.splice(t, 1);
        continue;
      }

      if (!bar || ts <= tr.createdAt) continue;

      const halfSpread = tr.spreadPoints / 2;

      if (tr.status === 'PENDING') {
        if (news.cancelPendingWindow || ts >= tr.expiresAt) {
          openTrades.splice(t, 1);
          continue;
        }
        // Account for realistic Ask/Bid spread & entry slippage on fill trigger
        const filled =
          tr.direction === 'BUY'
            ? bar.l + halfSpread <= tr.entryPrice
            : bar.h - halfSpread >= tr.entryPrice;
        if (filled) {
          tr.entryPrice = roundPrice(
            tr.pair,
            tr.direction === 'BUY' ? tr.entryPrice + tr.slippagePoints * 0.5 : tr.entryPrice - tr.slippagePoints * 0.5,
          );
          tr.status = 'ACTIVE';
        } else {
          continue;
        }
      }

      if (tr.status === 'ACTIVE') {
        // Conservative slippage buffer on SL check
        const hitSl =
          tr.direction === 'BUY'
            ? bar.l - tr.slippagePoints <= tr.stopLoss
            : bar.h + tr.slippagePoints >= tr.stopLoss;
        const hitTp1 =
          tr.direction === 'BUY' ? bar.h - halfSpread >= tr.tp1 : bar.l + halfSpread <= tr.tp1;

        if (hitSl) {
          const slSlipPenalty = tr.riskPoints > 0 ? tr.slippagePoints / tr.riskPoints : 0;
          const rLoss = Number((-1.0 - Math.min(0.12, slSlipPenalty)).toFixed(2));
          const pts = roundPrice(tr.pair, -(tr.riskPoints + tr.slippagePoints));
          closedTrades.push({
            id: tr.id,
            pair: tr.pair,
            direction: tr.direction,
            usdBias: tr.usdBias,
            entryTimeframe: tr.entryTimeframe,
            signalTier: tr.signalTier,
            executionMode: tr.executionMode,
            session: tr.session,
            entryTime: tr.createdAt,
            exitTime: ts,
            entryPrice: tr.entryPrice,
            exitPrice: roundPrice(
              tr.pair,
              tr.direction === 'BUY' ? tr.stopLoss - tr.slippagePoints : tr.stopLoss + tr.slippagePoints,
            ),
            stopLoss: tr.stopLoss,
            tp1: tr.tp1,
            tp2: tr.tp2,
            spreadPoints: tr.spreadPoints,
            slippagePoints: tr.slippagePoints,
            status: 'SL_HIT',
            rMultiple: rLoss,
            points: pts,
            pips: pointsToPips(tr.pair, pts),
          });
          getDaily(ts).rec.slHits += 1;
          lastSlByPair.set(tr.pair, ts);
          openTrades.splice(t, 1);
          continue;
        }
        if (hitTp1) {
          tr.status = 'TP1_HIT';
          tr.stopLoss = tr.entryPrice;
        }
      }

      if (tr.status === 'TP1_HIT') {
        const hitTp2 =
          tr.direction === 'BUY' ? bar.h - halfSpread >= tr.tp2 : bar.l + halfSpread <= tr.tp2;
        const hitBe =
          tr.direction === 'BUY'
            ? bar.l - tr.slippagePoints * 0.5 <= tr.stopLoss
            : bar.h + tr.slippagePoints * 0.5 >= tr.stopLoss;

        if (hitTp2) {
          const pts = roundPrice(tr.pair, 2.25 * tr.riskPoints - tr.slippagePoints);
          const netR = Number((tr.riskPoints > 0 ? pts / tr.riskPoints : 2.25).toFixed(2));
          closedTrades.push({
            id: tr.id,
            pair: tr.pair,
            direction: tr.direction,
            usdBias: tr.usdBias,
            entryTimeframe: tr.entryTimeframe,
            signalTier: tr.signalTier,
            executionMode: tr.executionMode,
            session: tr.session,
            entryTime: tr.createdAt,
            exitTime: ts,
            entryPrice: tr.entryPrice,
            exitPrice: tr.tp2,
            stopLoss: tr.stopLoss,
            tp1: tr.tp1,
            tp2: tr.tp2,
            spreadPoints: tr.spreadPoints,
            slippagePoints: tr.slippagePoints,
            status: 'TP2_HIT',
            rMultiple: netR,
            points: pts,
            pips: pointsToPips(tr.pair, pts),
          });
          openTrades.splice(t, 1);
        } else if (hitBe) {
          const pts = roundPrice(tr.pair, 0.75 * tr.riskPoints - tr.slippagePoints * 0.5);
          const netR = Number((tr.riskPoints > 0 ? pts / tr.riskPoints : 0.75).toFixed(2));
          closedTrades.push({
            id: tr.id,
            pair: tr.pair,
            direction: tr.direction,
            usdBias: tr.usdBias,
            entryTimeframe: tr.entryTimeframe,
            signalTier: tr.signalTier,
            executionMode: tr.executionMode,
            session: tr.session,
            entryTime: tr.createdAt,
            exitTime: ts,
            entryPrice: tr.entryPrice,
            exitPrice: tr.entryPrice,
            stopLoss: tr.stopLoss,
            tp1: tr.tp1,
            tp2: tr.tp2,
            spreadPoints: tr.spreadPoints,
            slippagePoints: tr.slippagePoints,
            status: 'TP1_BE',
            rMultiple: netR,
            points: pts,
            pips: pointsToPips(tr.pair, pts),
          });
          openTrades.splice(t, 1);
        }
      }
    }

    if (!market.isOpen || news.inBlackout || news.cancelPendingWindow) {
      filterRejections.filter5SessionNewsCap += 1;
      continue;
    }

    const { key: dayKey, rec: dayRec } = getDaily(ts);
    if (dayRec.slHits >= 2) {
      filterRejections.filter5SessionNewsCap += 1;
      continue;
    }

    const dailyRisk: DailyRiskState = {
      utcDate: dayKey,
      signalsToday: dayRec.signals,
      maxSignalsPerDay: null,
      slHitsToday: dayRec.slHits,
      maxSlHitsPerDay: 2,
      halted: dayRec.slHits >= 2,
    };

    const sessionBucket: TradingSessionBucket =
      market.session === 'LONDON_NY_OVERLAP'
        ? 'LONDON_NY_OVERLAP'
        : market.session === 'NEW_YORK'
          ? 'NEW_YORK'
          : 'LONDON';

    for (const pair of METAL_PAIRS) {
      if (!barMap[pair].has(ts)) continue;
      if (openTrades.some((o) => o.pair === pair)) continue;
      const lastSlTs = lastSlByPair.get(pair) ?? 0;
      if (ts - lastSlTs < 90 * 60_000) continue;

      const spec = PAIR_SPECS[pair];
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

      const m5Slice = findBarsUpTo(feeds[pair].m5, ts, 90);
      const m15Slice = findBarsUpTo(feeds[pair].m15, ts, 90);
      const h1Slice = findBarsUpTo(feeds[pair].h1, ts, 90);
      const h4Slice = findBarsUpTo(feeds[pair].h4, ts, 220);

      if (m15Slice.length < 30 || h1Slice.length < 30 || h4Slice.length < 55) continue;
      if (strategyMode !== 'MODE_A_M15_ONLY' && m5Slice.length < 30) continue;

      const evalRes = evaluateFiveFilterStrategy({
        pair,
        m5: m5Slice,
        m15: m15Slice,
        h1: h1Slice,
        h4: h4Slice,
        nowMs: ts,
        currentSpread: spec.spreadAllowance * 0.7,
        dailyRisk,
        usdLock,
        filter4Mode: strategyMode,
        executionMode: 'MARKET',
        excludeFormingBars: false,
      });

      if (!evalRes.filters[0].passed) filterRejections.filter1H4Trend += 1;
      else if (!evalRes.filters[1].passed) filterRejections.filter2H1OrderBlock += 1;
      else if (!evalRes.filters[2].passed) filterRejections.filter3LiquiditySweep += 1;
      else if (!evalRes.filters[3].passed) filterRejections.filter4BosFvg += 1;
      else if (!evalRes.filters[4].passed) {
        filterRejections.filter5SessionNewsCap += 1;
      }

      if (evalRes.allPassed && evalRes.proposedSetup) {
        const setup = evalRes.proposedSetup;
        const fvgKey = `${pair}_${setup.direction}_${setup.timeframe}_${setup.fvgTimestampMs}`;
        if (usedFvgKeys.has(fvgKey)) continue;

        const usdBias = getUsdBias(setup.direction);
        if (usdLock[usdBias].locked) {
          filterRejections.usdCorrelationLock += 1;
        }

        usedFvgKeys.add(fvgKey);
        const sessionEnd = new Date(ts);
        sessionEnd.setUTCHours(22, 0, 0, 0);
        const isMarket = (setup.executionMode ?? 'MARKET') === 'MARKET';
        const expiryMinutes = setup.timeframe === 'M5' ? 60 : 120;
        const spreadPts = spec.spreadAllowance * 0.7;
        const fillHalfSpread = spreadPts / 2;
        const filledEntry = isMarket
          ? roundPrice(
              pair,
              setup.direction === 'BUY'
                ? setup.entryPrice + fillHalfSpread + spec.slippagePoints * 0.5
                : setup.entryPrice - fillHalfSpread - spec.slippagePoints * 0.5,
            )
          : setup.entryPrice;
        const filledRisk = isMarket
          ? roundPrice(pair, Math.max(spec.pipSize, Math.abs(filledEntry - setup.stopLoss)))
          : setup.riskDistance;

        openTrades.push({
          id: `bt_${strategyMode}_${pair.replace('/', '')}_${ts}`,
          pair,
          direction: setup.direction,
          usdBias,
          entryTimeframe: setup.timeframe,
          signalTier: evalRes.signalTier,
          executionMode: isMarket ? 'MARKET' : 'PENDING_LIMIT',
          session: sessionBucket,
          status: isMarket ? 'ACTIVE' : 'PENDING',
          entryPrice: filledEntry,
          stopLoss: setup.stopLoss,
          tp1: isMarket
            ? roundPrice(
                pair,
                setup.direction === 'BUY' ? filledEntry + 1.5 * filledRisk : filledEntry - 1.5 * filledRisk,
              )
            : setup.tp1,
          tp2: isMarket
            ? roundPrice(
                pair,
                setup.direction === 'BUY' ? filledEntry + 3.0 * filledRisk : filledEntry - 3.0 * filledRisk,
              )
            : setup.tp2,
          riskPoints: filledRisk,
          spreadPoints: spreadPts,
          slippagePoints: spec.slippagePoints,
          createdAt: ts,
          expiresAt: isMarket ? sessionEnd.getTime() : Math.min(ts + expiryMinutes * 60_000, sessionEnd.getTime()),
        });
        dayRec.signals += 1;
        dailyRisk.signalsToday = dayRec.signals;
      }
    }
  }

  const summary = summarizeTradeSet(closedTrades, strategyMode);

  let cumulativeR = 0;
  const equityCurve: BacktestResult['equityCurve'] = closedTrades.map((tr, i) => {
    cumulativeR = Number((cumulativeR + tr.rMultiple).toFixed(2));
    return {
      index: i + 1,
      timestamp: tr.exitTime,
      cumulativeR,
      pair: tr.pair,
    };
  });

  const buildPairSummary = (pair: MetalPair): BacktestPairSummary => {
    const pt = closedTrades.filter((t) => t.pair === pair);
    const m = summarizeTradeSet(pt, strategyMode);
    const tpips = pt.reduce((a, b) => a + b.pips, 0);
    return {
      pair,
      trades: m.totalTrades,
      wins: m.wins,
      losses: m.losses,
      breakevens: m.breakevens,
      winRatePct: m.winRatePct,
      expectancyR: m.expectancyR,
      falseBreakoutRatePct: m.falseBreakoutRatePct,
      totalR: m.totalR,
      totalPoints: m.totalPoints,
      totalPips: Number(tpips.toFixed(1)),
      profitFactor: m.profitFactor,
    };
  };

  const buildSessionSummary = (session: TradingSessionBucket): BacktestSessionSummary => {
    const st = closedTrades.filter((t) => t.session === session);
    const m = summarizeTradeSet(st, strategyMode);
    return {
      session,
      trades: m.totalTrades,
      wins: m.wins,
      losses: m.losses,
      breakevens: m.breakevens,
      winRatePct: m.winRatePct,
      expectancyR: m.expectancyR,
      profitFactor: m.profitFactor,
      totalR: m.totalR,
    };
  };

  // Out-of-Sample Split (First 60% In-Sample vs Last 40% Out-of-Sample)
  const splitIdx = Math.floor(timeline.length * 0.6);
  const splitTimestamp = timeline[splitIdx] ?? Date.now();
  const inSampleTrades = closedTrades.filter((t) => t.entryTime < splitTimestamp);
  const outSampleTrades = closedTrades.filter((t) => t.entryTime >= splitTimestamp);
  const isSummary = summarizeTradeSet(inSampleTrades, strategyMode);
  const oosSummary = summarizeTradeSet(outSampleTrades, strategyMode);

  return {
    runAt: Date.now(),
    strategyMode,
    feedsUsed,
    totalBarsScanned,
    trades: closedTrades.slice().reverse(),
    summary,
    perPair: {
      'XAU/USD': buildPairSummary('XAU/USD'),
      'XAG/USD': buildPairSummary('XAG/USD'),
    },
    perSession: {
      LONDON: buildSessionSummary('LONDON'),
      LONDON_NY_OVERLAP: buildSessionSummary('LONDON_NY_OVERLAP'),
      NEW_YORK: buildSessionSummary('NEW_YORK'),
    },
    outOfSample: {
      splitTimestamp,
      inSample: {
        totalTrades: isSummary.totalTrades,
        wins: isSummary.wins,
        losses: isSummary.losses,
        breakevens: isSummary.breakevens,
        winRatePct: isSummary.winRatePct,
        avgRR: isSummary.avgRR,
        expectancyR: isSummary.expectancyR,
        profitFactor: isSummary.profitFactor,
        totalR: isSummary.totalR,
        maxDrawdownR: isSummary.maxDrawdownR,
        totalPoints: isSummary.totalPoints,
        falseBreakoutRatePct: isSummary.falseBreakoutRatePct,
        m5Trades: isSummary.m5Trades,
        m15Trades: isSummary.m15Trades,
      },
      outOfSample: {
        totalTrades: oosSummary.totalTrades,
        wins: oosSummary.wins,
        losses: oosSummary.losses,
        breakevens: oosSummary.breakevens,
        winRatePct: oosSummary.winRatePct,
        avgRR: oosSummary.avgRR,
        expectancyR: oosSummary.expectancyR,
        profitFactor: oosSummary.profitFactor,
        totalR: oosSummary.totalR,
        maxDrawdownR: oosSummary.maxDrawdownR,
        totalPoints: oosSummary.totalPoints,
        falseBreakoutRatePct: oosSummary.falseBreakoutRatePct,
        m5Trades: oosSummary.m5Trades,
        m15Trades: oosSummary.m15Trades,
      },
    },
    filterRejections,
    equityCurve,
  };
}

export async function runWalkForwardBacktest(
  strategyMode: BacktestMode = 'MODE_B_M5_WITH_M15_CONTEXT',
  includeComparison: boolean = true,
): Promise<BacktestResult> {
  await Promise.all(ALL_FEEDS.map((f) => getFeedBars(f.feedId)));

  const feeds: Record<MetalPair, { m5: OhlcBar[]; m15: OhlcBar[]; h1: OhlcBar[]; h4: OhlcBar[] }> = {
    'XAU/USD': {
      m5: readCachedFeed('XAU_USD_5min')?.bars ?? [],
      m15: readCachedFeed('XAU_USD_15min')?.bars ?? [],
      h1: readCachedFeed('XAU_USD_1h')?.bars ?? [],
      h4: readCachedFeed('XAU_USD_4h')?.bars ?? [],
    },
    'XAG/USD': {
      m5: readCachedFeed('XAG_USD_5min')?.bars ?? [],
      m15: readCachedFeed('XAG_USD_15min')?.bars ?? [],
      h1: readCachedFeed('XAG_USD_1h')?.bars ?? [],
      h4: readCachedFeed('XAG_USD_4h')?.bars ?? [],
    },
  };

  const feedsUsed = ALL_FEEDS.filter((f) => (readCachedFeed(f.feedId)?.barCount ?? 0) > 0).length;
  const totalBarsScanned =
    feeds['XAU/USD'].m5.length +
    feeds['XAU/USD'].m15.length +
    feeds['XAU/USD'].h1.length +
    feeds['XAU/USD'].h4.length +
    feeds['XAG/USD'].m5.length +
    feeds['XAG/USD'].m15.length +
    feeds['XAG/USD'].h1.length +
    feeds['XAG/USD'].h4.length;

  const primaryResult = simulateSingleMode(strategyMode, feeds, feedsUsed, totalBarsScanned);

  if (includeComparison) {
    const modes: BacktestMode[] = [
      'MODE_A_M15_ONLY',
      'MODE_B_M5_WITH_M15_CONTEXT',
      'MODE_C_M15_WITH_M5_REFINEMENT',
    ];
    const comparison = {} as Record<BacktestMode, BacktestMetricsSummary>;
    for (const m of modes) {
      if (m === strategyMode) {
        comparison[m] = primaryResult.summary;
      } else {
        comparison[m] = simulateSingleMode(m, feeds, feedsUsed, totalBarsScanned).summary;
      }
    }
    primaryResult.comparison = comparison;
  }

  writeCachedBacktest(primaryResult);
  return primaryResult;
}

export function getLatestBacktestOrEmpty(): BacktestResult | null {
  return readCachedBacktest();
}

export function backtestToCsv(result: BacktestResult): string {
  const header = [
    'ID',
    'Mode',
    'Pair',
    'Timeframe',
    'Session',
    'Direction',
    'USD_Bias',
    'Entry_Time_UTC',
    'Exit_Time_UTC',
    'Entry_Price',
    'Exit_Price',
    'Stop_Loss',
    'TP1',
    'TP2',
    'Spread',
    'Slippage',
    'Status',
    'R_Multiple',
    'Points',
    'Pips',
  ].join(',');

  const rows = result.trades.map((t) =>
    [
      t.id,
      result.strategyMode,
      t.pair,
      t.entryTimeframe,
      t.session,
      t.direction,
      t.usdBias,
      new Date(t.entryTime).toISOString(),
      new Date(t.exitTime).toISOString(),
      t.entryPrice,
      t.exitPrice,
      t.stopLoss,
      t.tp1,
      t.tp2,
      t.spreadPoints,
      t.slippagePoints,
      t.status,
      t.rMultiple,
      t.points,
      t.pips,
    ].join(','),
  );

  return [header, ...rows].join('\n');
}
