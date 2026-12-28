import { readSignals, writeSignals } from './cache.js';
import { evaluateNewsGuard, getMarketHoursState } from './calendar.js';
import { getUsdBias, METAL_PAIRS, pointsToPips, roundPrice } from './instruments.js';
import { getLiveQuotes, getPairMultiTimeframeCandles } from './marketData.js';
import { evaluateFiveFilterStrategy } from './strategy.js';
import type {
  DailyRiskState,
  DashboardSnapshot,
  LiveQuote,
  MetalPair,
  OhlcBar,
  PairEvaluation,
  Timeframe,
  TrackRecordStats,
  TradingSignal,
  UsdLockState,
} from './types.js';

function utcDayKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

export function computeDailyRisk(signals: TradingSignal[], nowMs: number = Date.now()): DailyRiskState {
  const today = utcDayKey(nowMs);
  const todaysSignals = signals.filter((s) => utcDayKey(s.createdAt) === today);
  const slHitsToday = todaysSignals.filter((s) => s.status === 'SL_HIT').length;
  return {
    utcDate: today,
    signalsToday: todaysSignals.length,
    maxSignalsPerDay: null,
    slHitsToday,
    maxSlHitsPerDay: 2,
    halted: slHitsToday >= 2,
  };
}

export function computeUsdLock(signals: TradingSignal[]): UsdLockState {
  const open = signals.filter((s) => s.status === 'PENDING' || s.status === 'ACTIVE' || s.status === 'TP1_HIT');
  const longTrade = open.find((s) => s.usdBias === 'USD_LONG');
  const shortTrade = open.find((s) => s.usdBias === 'USD_SHORT');
  return {
    USD_LONG: {
      locked: Boolean(longTrade),
      signalId: longTrade?.id ?? null,
      pair: longTrade?.pair ?? null,
    },
    USD_SHORT: {
      locked: Boolean(shortTrade),
      signalId: shortTrade?.id ?? null,
      pair: shortTrade?.pair ?? null,
    },
  };
}

export function computeTrackRecord(signals: TradingSignal[]): TrackRecordStats {
  const closed = signals
    .filter((s) => s.status === 'TP2_HIT' || s.status === 'SL_HIT' || s.status === 'SETTLED')
    .sort((a, b) => (a.closedAt ?? a.createdAt) - (b.closedAt ?? b.createdAt));

  const wins = closed.filter((s) => s.rMultiple > 0).length;
  const losses = closed.filter((s) => s.rMultiple < 0).length;
  const breakevens = closed.filter((s) => s.rMultiple === 0).length;
  const expiredPending = signals.filter((s) => s.status === 'EXPIRED').length;
  const tp1HitCount = signals.filter((s) => s.status === 'TP1_HIT').length;
  const activeOrPendingCount = signals.filter(
    (s) => s.status === 'PENDING' || s.status === 'ACTIVE' || s.status === 'TP1_HIT',
  ).length;

  const decided = wins + losses;
  const winRatePct = decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : 0;

  let totalPoints = 0;
  let totalPips = 0;
  let grossProfitR = 0;
  let grossLossR = 0;
  let cumulativeR = 0;
  let cumulativePoints = 0;

  const equityCurve: TrackRecordStats['equityCurve'] = [];

  closed.forEach((s, idx) => {
    totalPoints += s.outcomePoints;
    totalPips += pointsToPips(s.pair, s.outcomePoints);
    if (s.rMultiple > 0) grossProfitR += s.rMultiple;
    if (s.rMultiple < 0) grossLossR += Math.abs(s.rMultiple);
    cumulativeR = Number((cumulativeR + s.rMultiple).toFixed(2));
    cumulativePoints = Number((cumulativePoints + s.outcomePoints).toFixed(3));
    equityCurve.push({
      index: idx + 1,
      timestamp: s.closedAt ?? s.createdAt,
      cumulativeR,
      cumulativePoints,
      label: `${s.pair} ${s.direction}`,
    });
  });

  const avgRR = closed.length > 0 ? Number((cumulativeR / closed.length).toFixed(2)) : 0;
  const profitFactor =
    grossLossR > 0 ? Number((grossProfitR / grossLossR).toFixed(2)) : grossProfitR > 0 ? 9.99 : 0;

  return {
    totalTrades: closed.length,
    activeOrPendingCount,
    tp1HitCount,
    wins,
    losses,
    breakevens,
    expiredPending,
    winRatePct,
    totalPoints: Number(totalPoints.toFixed(3)),
    totalPips: Number(totalPips.toFixed(1)),
    avgRR,
    profitFactor,
    equityCurve,
  };
}

let lastTickTimestamp = Date.now();

function evaluateSignalLifecycles(
  signals: TradingSignal[],
  quotes: Record<MetalPair, LiveQuote>,
  marketHours: ReturnType<typeof getMarketHoursState>,
  newsGuard: ReturnType<typeof evaluateNewsGuard>,
  nowMs: number,
): boolean {
  let mutated = false;
  for (const sig of signals) {
    const quote = quotes[sig.pair];
    if (!quote) continue;
    const mark = sig.direction === 'BUY' ? quote.bid : quote.ask;
    const entryTriggerPrice = sig.direction === 'BUY' ? quote.ask : quote.bid;

    // Market closed (22:00 GMT rollover or weekend) -> expire PENDING, auto-settle ACTIVE / TP1_HIT at mark price
    if (!marketHours.isOpen) {
      if (sig.status === 'PENDING') {
        sig.status = 'EXPIRED';
        sig.closedAt = nowMs;
        sig.closeReason = 'Market Rollover / Close (22:00 GMT)';
        mutated = true;
      } else if (sig.status === 'ACTIVE' || sig.status === 'TP1_HIT') {
        const wasTp1Hit = sig.status === 'TP1_HIT';
        const diff = sig.direction === 'BUY' ? mark - sig.entryPrice : sig.entryPrice - mark;
        const r = sig.riskPoints > 0 ? diff / sig.riskPoints : 0;
        sig.status = 'SETTLED';
        sig.closedAt = nowMs;
        sig.outcomePoints = roundPrice(sig.pair, wasTp1Hit ? Math.max(diff, 0.75 * sig.riskPoints) : diff);
        sig.rMultiple = Number((sig.movedToBreakeven ? Math.max(r, 0.75) : r).toFixed(2));
        sig.closeReason = wasTp1Hit
          ? 'TP1 Banked · Runner auto-settled at market close (22:00 GMT)'
          : 'Auto-settled at market close (22:00 GMT)';
        mutated = true;
      }
      continue;
    }

    if (sig.status === 'PENDING') {
      if ((sig.executionMode ?? 'PENDING_LIMIT') === 'PENDING_LIMIT') {
        sig.status = 'EXPIRED';
        sig.closedAt = nowMs;
        sig.closeReason = 'Superseded by Market Order execution mode';
        mutated = true;
        continue;
      }
      if (newsGuard.cancelPendingWindow) {
        sig.status = 'EXPIRED';
        sig.closedAt = nowMs;
        sig.closeReason = 'Cancelled 15m before high-impact USD news';
        mutated = true;
        continue;
      }
      if (nowMs >= sig.expiresAt) {
        sig.status = 'EXPIRED';
        sig.closedAt = nowMs;
        sig.closeReason = `${(sig.entryTimeframe || sig.timeframe) === 'M5' ? '60m' : '120m'} pending order expiry`;
        mutated = true;
        continue;
      }
      const touched =
        sig.direction === 'BUY' ? entryTriggerPrice <= sig.entryPrice : entryTriggerPrice >= sig.entryPrice;
      if (touched) {
        sig.status = 'ACTIVE';
        sig.activatedAt = nowMs;
        mutated = true;
      }
    }

    if (sig.status === 'ACTIVE') {
      if (sig.direction === 'BUY') {
        if (mark <= sig.stopLoss) {
          sig.status = 'SL_HIT';
          sig.closedAt = nowMs;
          sig.outcomePoints = roundPrice(sig.pair, -sig.riskPoints);
          sig.rMultiple = -1.0;
          sig.closeReason = `Stop-Loss hit @ ${roundPrice(sig.pair, mark)}`;
          mutated = true;
        } else if (mark >= sig.tp1) {
          sig.status = 'TP1_HIT';
          sig.tp1HitAt = nowMs;
          sig.movedToBreakeven = true;
          sig.stopLoss = sig.entryPrice; // Move SL to Break-Even upon TP1
          sig.outcomePoints = roundPrice(sig.pair, 0.75 * sig.riskPoints);
          sig.rMultiple = 0.75;
          sig.closeReason = `TP1 hit @ ${roundPrice(sig.pair, mark)} · SL moved to Break-Even`;
          mutated = true;
        }
      } else {
        if (mark >= sig.stopLoss) {
          sig.status = 'SL_HIT';
          sig.closedAt = nowMs;
          sig.outcomePoints = roundPrice(sig.pair, -sig.riskPoints);
          sig.rMultiple = -1.0;
          sig.closeReason = `Stop-Loss hit @ ${roundPrice(sig.pair, mark)}`;
          mutated = true;
        } else if (mark <= sig.tp1) {
          sig.status = 'TP1_HIT';
          sig.tp1HitAt = nowMs;
          sig.movedToBreakeven = true;
          sig.stopLoss = sig.entryPrice;
          sig.outcomePoints = roundPrice(sig.pair, 0.75 * sig.riskPoints);
          sig.rMultiple = 0.75;
          sig.closeReason = `TP1 hit @ ${roundPrice(sig.pair, mark)} · SL moved to Break-Even`;
          mutated = true;
        }
      }
    }

    if (sig.status === 'TP1_HIT') {
      if (sig.direction === 'BUY') {
        if (mark >= sig.tp2) {
          sig.status = 'TP2_HIT';
          sig.closedAt = nowMs;
          // Blended 50% closed at TP1 (1.5R) + 50% at TP2 (3.0R) = 2.25R
          sig.outcomePoints = roundPrice(sig.pair, 2.25 * sig.riskPoints);
          sig.rMultiple = 2.25;
          sig.closeReason = `TP2 Final Target hit @ ${roundPrice(sig.pair, mark)} (1:3.0 R:R)`;
          mutated = true;
        } else if (mark <= sig.stopLoss) {
          sig.status = 'SETTLED';
          sig.closedAt = nowMs;
          sig.outcomePoints = roundPrice(sig.pair, 0.75 * sig.riskPoints);
          sig.rMultiple = 0.75;
          sig.closeReason = 'TP1 Banked + Runner stopped at Break-Even';
          mutated = true;
        }
      } else {
        if (mark <= sig.tp2) {
          sig.status = 'TP2_HIT';
          sig.closedAt = nowMs;
          sig.outcomePoints = roundPrice(sig.pair, 2.25 * sig.riskPoints);
          sig.rMultiple = 2.25;
          sig.closeReason = `TP2 Final Target hit @ ${roundPrice(sig.pair, mark)} (1:3.0 R:R)`;
          mutated = true;
        } else if (mark >= sig.stopLoss) {
          sig.status = 'SETTLED';
          sig.closedAt = nowMs;
          sig.outcomePoints = roundPrice(sig.pair, 0.75 * sig.riskPoints);
          sig.rMultiple = 0.75;
          sig.closeReason = 'TP1 Banked + Runner stopped at Break-Even';
          mutated = true;
        }
      }
    }
  }
  return mutated;
}

/**
 * Lightweight 2-second quote-tick outcome check to detect TP1, TP2, SL, and Break-Even hits immediately
 * without re-fetching historical candle feeds.
 */
export function syncLiveSignalOutcomes(
  quotes: Record<MetalPair, LiveQuote>,
  nowMs: number = Date.now(),
) {
  const marketHours = getMarketHoursState(nowMs);
  const newsGuard = evaluateNewsGuard(nowMs);
  const signals = readSignals();
  const changed = evaluateSignalLifecycles(signals, quotes, marketHours, newsGuard, nowMs);
  if (changed) {
    writeSignals(signals.slice(0, 200));
  }
  return {
    changed,
    signals,
    usdLock: computeUsdLock(signals),
    trackRecord: computeTrackRecord(signals),
    dailyRisk: computeDailyRisk(signals, nowMs),
    marketHours,
    newsGuard,
  };
}

/**
 * Processes live prices against existing PENDING/ACTIVE/TP1_HIT signals,
 * enforces 22:00 GMT rollover / weekend auto-settlement & 15m pre-news cancellation,
 * and evaluates new setups across XAU/USD & XAG/USD independently with USD Split-Risk tracking.
 */
export async function runTickEvaluation(nowMs: number = Date.now()): Promise<DashboardSnapshot> {
  lastTickTimestamp = nowMs;
  const quotes = await getLiveQuotes();
  const marketHours = getMarketHoursState(nowMs);
  const newsGuard = evaluateNewsGuard(nowMs);
  const signals = readSignals();

  // 1. Update lifecycle of existing open/pending signals
  let mutated = evaluateSignalLifecycles(signals, quotes, marketHours, newsGuard, nowMs);

  // 2. Fetch MTF candles and evaluate both pairs
  const [xauCandles, xagCandles] = await Promise.all([
    getPairMultiTimeframeCandles('XAU/USD', quotes['XAU/USD']),
    getPairMultiTimeframeCandles('XAG/USD', quotes['XAG/USD']),
  ]);

  const candles: Record<MetalPair, Record<Timeframe, OhlcBar[]>> = {
    'XAU/USD': xauCandles,
    'XAG/USD': xagCandles,
  };

  const evaluations = {} as Record<MetalPair, PairEvaluation>;

  for (const pair of METAL_PAIRS) {
    const dailyRisk = computeDailyRisk(signals, nowMs);
    const usdLock = computeUsdLock(signals);

    const evaluation = evaluateFiveFilterStrategy({
      pair,
      m5: candles[pair].M5,
      m15: candles[pair].M15,
      h1: candles[pair].H1,
      h4: candles[pair].H4,
      nowMs,
      currentSpread: quotes[pair].spread,
      dailyRisk,
      usdLock,
      filter4Mode: 'AUTO_DUAL',
      executionMode: 'MARKET',
      marketPrices: {
        buy: quotes[pair].ask,
        sell: quotes[pair].bid,
      },
      excludeFormingBars: true,
    });
    evaluations[pair] = evaluation;

    // Duplicate signal prevention & 90m post-SL whipsaw cooldown per pair (no daily cap)
    const alreadyOpenOnPair = signals.some(
      (s) => s.pair === pair && (s.status === 'PENDING' || s.status === 'ACTIVE' || s.status === 'TP1_HIT'),
    );
    const recentSlCooldown = signals.some(
      (s) => s.pair === pair && s.status === 'SL_HIT' && s.closedAt !== null && nowMs - s.closedAt < 90 * 60_000,
    );
    const duplicateFvg =
      evaluation.proposedSetup !== null &&
      signals.some(
        (s) =>
          s.pair === pair &&
          s.direction === evaluation.proposedSetup!.direction &&
          s.fvgTimestampMs === evaluation.proposedSetup!.fvgTimestampMs &&
          s.timeframe === evaluation.proposedSetup!.timeframe &&
          s.closeReason !== 'Superseded by Market Order execution mode',
      );

    if (evaluation.allPassed && evaluation.proposedSetup && !alreadyOpenOnPair && !recentSlCooldown && !duplicateFvg) {
      const setup = evaluation.proposedSetup;
      const usdBias = getUsdBias(setup.direction);
      const isMarketOrder = (setup.executionMode ?? 'MARKET') === 'MARKET';
      const sessionClose = new Date(nowMs);
      sessionClose.setUTCHours(22, 0, 0, 0);
      // Market orders stay active until SL/TP or 22:00 GMT auto-settlement; legacy pending setups expire in 60m (M5) / 120m (M15)
      const expiryMinutes = setup.timeframe === 'M5' ? 60 : 120;
      const expiryWindow = nowMs + expiryMinutes * 60_000;
      const expiresAt = isMarketOrder
        ? sessionClose.getTime()
        : Math.min(expiryWindow, sessionClose.getTime());

      const newSignal: TradingSignal = {
        id: `sig_${pair.replace('/', '')}_${nowMs}`,
        pair,
        direction: setup.direction,
        usdBias,
        status: isMarketOrder ? 'ACTIVE' : 'PENDING',
        entryPrice: setup.entryPrice,
        stopLoss: setup.stopLoss,
        initialStopLoss: setup.stopLoss,
        tp1: setup.tp1,
        tp2: setup.tp2,
        riskPoints: setup.riskDistance,
        slBuffer: setup.slBuffer,
        movedToBreakeven: false,
        outcomePoints: 0,
        rMultiple: 0,
        timeframe: setup.timeframe,
        entryTimeframe: setup.timeframe,
        classification: evaluation.filter4Classification,
        signalTier: evaluation.signalTier,
        executionMode: isMarketOrder ? 'MARKET' : 'PENDING_LIMIT',
        fvgTimestampMs: setup.fvgTimestampMs,
        createdAt: nowMs,
        activatedAt: isMarketOrder ? nowMs : null,
        closedAt: null,
        expiresAt,
        closeReason: null,
        filtersSnapshot: evaluation.filters,
      };
      signals.unshift(newSignal);
      mutated = true;
    }
  }

  if (mutated) {
    writeSignals(signals.slice(0, 200));
  }

  return {
    quotes,
    candles,
    evaluations,
    signals,
    trackRecord: computeTrackRecord(signals),
    usdLock: computeUsdLock(signals),
    marketHours,
    newsGuard,
    dailyRisk: computeDailyRisk(signals, nowMs),
    lastTickAt: lastTickTimestamp,
  };
}
