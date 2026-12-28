import { evaluateNewsGuard, getMarketHoursState } from './calendar.js';
import { getUsdBias, PAIR_SPECS, roundPrice } from './instruments.js';
import type {
  BacktestMode,
  ChartAnnotations,
  DailyRiskState,
  EntryTimeframe,
  ExecutionMode,
  Filter4Classification,
  FilterResult,
  MetalPair,
  OhlcBar,
  PairEvaluation,
  SignalDirection,
  SignalTier,
  UsdLockState,
} from './types.js';

export type Filter4EvaluationMode = 'AUTO_DUAL' | BacktestMode;

export function computeEma(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((acc, v) => acc + v, 0) / period;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

export function computeAtr(bars: OhlcBar[], period: number = 14): number {
  if (bars.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const prevClose = bars[i - 1].c;
    const tr = Math.max(
      bars[i].h - bars[i].l,
      Math.abs(bars[i].h - prevClose),
      Math.abs(bars[i].l - prevClose),
    );
    trs.push(tr);
  }
  const slice = trs.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
}

/**
 * Strips any still-forming candle at the current interval bucket to prevent repainting.
 */
function getClosedCandles(bars: OhlcBar[], intervalMs: number, nowMs: number, excludeForming: boolean): OhlcBar[] {
  if (!excludeForming || bars.length === 0) return bars;
  const currentBucket = Math.floor(nowMs / intervalMs) * intervalMs;
  const last = bars[bars.length - 1];
  if (last.t >= currentBucket) {
    return bars.slice(0, -1);
  }
  return bars;
}

export interface DetectedOb {
  high: number;
  low: number;
  direction: SignalDirection;
  touches: number;
  impulseRatio: number;
  timestampMs: number;
  index: number;
  mode: 'STRICT' | 'ADAPTIVE';
  tier: SignalTier;
  zoneKind: 'OB' | 'H1_FVG';
}

function countZoneVisits(
  bars: OhlcBar[],
  startIdx: number,
  low: number,
  high: number,
  direction: SignalDirection,
): { invalidated: boolean; visits: number } {
  let visits = 0;
  let prevInside = false;
  for (let j = startIdx; j < bars.length; j++) {
    const bar = bars[j];
    if (direction === 'BUY' && bar.c < low) {
      return { invalidated: true, visits };
    }
    if (direction === 'SELL' && bar.c > high) {
      return { invalidated: true, visits };
    }
    const inside = bar.l <= high && bar.h >= low;
    if (inside && !prevInside) {
      visits++;
    }
    prevInside = inside;
  }
  return { invalidated: false, visits };
}

function detectFreshH1OrderBlock(
  h1: OhlcBar[],
  bias: SignalDirection,
  h1Atr: number,
  pair: MetalPair,
  allowAdaptive: boolean = true,
  currentPrice: number = 0,
): { ob: DetectedOb | null; waitReason: string } {
  if (h1.length < 20 || h1Atr <= 0) {
    return { ob: null, waitReason: 'Insufficient H1 bars or zero ATR for Order Block detection' };
  }

  const spec = PAIR_SPECS[pair];
  const thresholdDefault = spec.obImpulseDefault;
  const thresholdAdaptive = spec.obImpulseAdaptive;

  // Scan up to 72 H1 bars (~3 trading days): 36h strict/adaptive -> Tier A; 36-72h or H1 FVG -> Tier B Continuation
  const start = Math.max(2, h1.length - 72);
  const candidates: { ob: DetectedOb; score: number }[] = [];

  for (let i = h1.length - 2; i >= start; i--) {
    const impulse = h1[i];
    const obCandle = h1[i - 1];
    const range = impulse.h - impulse.l;
    const body = Math.abs(impulse.c - impulse.o);
    const impulseRatio = Math.max(range, body) / h1Atr;
    const isWithin36 = i >= h1.length - 36;

    const meetsDefault = impulseRatio >= thresholdDefault;
    const meetsAdaptive = allowAdaptive && impulseRatio >= (isWithin36 ? thresholdAdaptive : thresholdAdaptive * 0.9);

    if (meetsDefault || meetsAdaptive) {
      if (bias === 'BUY' && impulse.c > impulse.o && obCandle.c <= obCandle.o) {
        const obLow = obCandle.l;
        const obHigh = obCandle.h;
        const { invalidated, visits } = countZoneVisits(h1, i + 1, obLow, obHigh, 'BUY');
        if (!invalidated && visits <= 2) {
          const midpoint = (obHigh + obLow) / 2;
          const dist = currentPrice > 0 ? Math.abs(midpoint - currentPrice) : 0;
          const barsAgo = h1.length - 1 - i;
          const score = impulseRatio * 5 - (dist / (h1Atr || 1)) * 2 - barsAgo * 0.05 + (isWithin36 ? 2 : 0);
          candidates.push({
            ob: {
              high: obHigh,
              low: obLow,
              direction: 'BUY',
              touches: visits,
              impulseRatio: Number(impulseRatio.toFixed(2)),
              timestampMs: obCandle.t,
              index: i - 1,
              mode: meetsDefault ? 'STRICT' : 'ADAPTIVE',
              tier: isWithin36 ? 'TIER_A_REVERSAL' : 'TIER_B_CONTINUATION',
              zoneKind: 'OB',
            },
            score,
          });
        }
      }

      if (bias === 'SELL' && impulse.c < impulse.o && obCandle.c >= obCandle.o) {
        const obLow = obCandle.l;
        const obHigh = obCandle.h;
        const { invalidated, visits } = countZoneVisits(h1, i + 1, obLow, obHigh, 'SELL');
        if (!invalidated && visits <= 2) {
          const midpoint = (obHigh + obLow) / 2;
          const dist = currentPrice > 0 ? Math.abs(midpoint - currentPrice) : 0;
          const barsAgo = h1.length - 1 - i;
          const score = impulseRatio * 5 - (dist / (h1Atr || 1)) * 2 - barsAgo * 0.05 + (isWithin36 ? 2 : 0);
          candidates.push({
            ob: {
              high: obHigh,
              low: obLow,
              direction: 'SELL',
              touches: visits,
              impulseRatio: Number(impulseRatio.toFixed(2)),
              timestampMs: obCandle.t,
              index: i - 1,
              mode: meetsDefault ? 'STRICT' : 'ADAPTIVE',
              tier: isWithin36 ? 'TIER_A_REVERSAL' : 'TIER_B_CONTINUATION',
              zoneKind: 'OB',
            },
            score,
          });
        }
      }
    }

    // Tier B Continuation Zone: Unmitigated H1 Institutional Fair Value Gap (>= 0.28x H1 ATR)
    const c0 = h1[i - 2];
    const c1 = h1[i - 1];
    const c2 = h1[i];
    if (c0 && c1 && c2) {
      if (bias === 'BUY' && c0.h < c2.l && c1.c > c1.o && c2.l - c0.h >= 0.28 * h1Atr) {
        const { invalidated, visits } = countZoneVisits(h1, i + 1, c0.h, c2.l, 'BUY');
        if (!invalidated && visits <= 2) {
          const mid = (c2.l + c0.h) / 2;
          const dist = currentPrice > 0 ? Math.abs(mid - currentPrice) : 0;
          const barsAgo = h1.length - 1 - i;
          const score = 2.6 - (dist / (h1Atr || 1)) * 2 - barsAgo * 0.05;
          candidates.push({
            ob: {
              high: c2.l,
              low: c0.h,
              direction: 'BUY',
              touches: visits,
              impulseRatio: Number((Math.abs(c1.c - c1.o) / h1Atr).toFixed(2)),
              timestampMs: c1.t,
              index: i - 1,
              mode: 'ADAPTIVE',
              tier: 'TIER_B_CONTINUATION',
              zoneKind: 'H1_FVG',
            },
            score,
          });
        }
      }

      if (bias === 'SELL' && c0.l > c2.h && c1.c < c1.o && c0.l - c2.h >= 0.28 * h1Atr) {
        const { invalidated, visits } = countZoneVisits(h1, i + 1, c2.h, c0.l, 'SELL');
        if (!invalidated && visits <= 2) {
          const mid = (c0.l + c2.h) / 2;
          const dist = currentPrice > 0 ? Math.abs(mid - currentPrice) : 0;
          const barsAgo = h1.length - 1 - i;
          const score = 2.6 - (dist / (h1Atr || 1)) * 2 - barsAgo * 0.05;
          candidates.push({
            ob: {
              high: c0.l,
              low: c2.h,
              direction: 'SELL',
              touches: visits,
              impulseRatio: Number((Math.abs(c1.c - c1.o) / h1Atr).toFixed(2)),
              timestampMs: c1.t,
              index: i - 1,
              mode: 'ADAPTIVE',
              tier: 'TIER_B_CONTINUATION',
              zoneKind: 'H1_FVG',
            },
            score,
          });
        }
      }
    }
  }

  if (candidates.length === 0) {
    return {
      ob: null,
      waitReason: `No unmitigated H1 Order Block or H1 Imbalance found (${thresholdAdaptive}x/${thresholdDefault}x ATR, 72h)`,
    };
  }

  candidates.sort((a, b) => b.score - a.score);
  return { ob: candidates[0].ob, waitReason: '' };
}

export interface SweepConfirmationResult {
  sweptLevel: number;
  direction: SignalDirection;
  timestampMs: number;
  sweepExtreme: number;
  method: 'METHOD_A_CLASSIC' | 'METHOD_B_RECLAIM' | 'METHOD_C_DISPLACEMENT';
  tier: SignalTier;
  detail: string;
}

function detectLiquidityConfirmation(
  m15: OhlcBar[],
  h1: OhlcBar[],
  bias: SignalDirection,
  ob: DetectedOb | null,
  _h1Atr: number,
  pair: MetalPair,
): { sweep: SweepConfirmationResult | null; waitReason: string } {
  const source = m15.length >= 25 ? m15 : h1;
  if (source.length < 20) {
    return { sweep: null, waitReason: 'Insufficient M15/H1 bars for liquidity scan' };
  }

  const spec = PAIR_SPECS[pair];
  const fractals: { price: number; idx: number; kind: 'HIGH' | 'LOW' }[] = [];
  const lookbackStart = Math.max(2, source.length - 60);
  const lookbackEnd = source.length - 4;

  for (let i = lookbackStart; i < lookbackEnd; i++) {
    if (source[i].l < source[i - 1].l && source[i].l < source[i + 1].l) {
      fractals.push({ price: source[i].l, idx: i, kind: 'LOW' });
    }
    if (source[i].h > source[i - 1].h && source[i].h > source[i + 1].h) {
      fractals.push({ price: source[i].h, idx: i, kind: 'HIGH' });
    }
  }

  const recentBars = source.slice(-24);
  if (bias === 'BUY') {
    const lowFractals = fractals.filter((f) => f.kind === 'LOW');
    for (let r = recentBars.length - 1; r >= 0; r--) {
      const bar = recentBars[r];
      const range = Math.max(1e-9, bar.h - bar.l);
      const lowerWick = Math.min(bar.o, bar.c) - bar.l;
      const wickPct = lowerWick / range;

      const nearObStrict = !ob || (bar.l <= ob.high * 1.005 && bar.c >= ob.low * 0.995);
      const swept = lowFractals.find((f) => bar.l < f.price);

      if (swept) {
        if (wickPct >= spec.minWickPctA && bar.c > swept.price) {
          return {
            sweep: {
              sweptLevel: swept.price,
              direction: 'BUY',
              timestampMs: bar.t,
              sweepExtreme: bar.l,
              method: 'METHOD_A_CLASSIC',
              tier: nearObStrict ? 'TIER_A_REVERSAL' : 'TIER_B_CONTINUATION',
              detail: `Method A Classic Sweep @ ${swept.price.toFixed(spec.decimals)} (${(wickPct * 100).toFixed(0)}% wick)`,
            },
            waitReason: '',
          };
        }
        if (wickPct >= spec.minWickPctB && bar.c >= swept.price && nearObStrict) {
          return {
            sweep: {
              sweptLevel: swept.price,
              direction: 'BUY',
              timestampMs: bar.t,
              sweepExtreme: bar.l,
              method: 'METHOD_B_RECLAIM',
              tier: 'TIER_A_REVERSAL',
              detail: `Method B Strong Reclaim @ ${swept.price.toFixed(spec.decimals)} (${(wickPct * 100).toFixed(0)}% wick)`,
            },
            waitReason: '',
          };
        }
        const bodySize = Math.abs(bar.c - bar.o);
        if (bodySize >= range * 0.45 && bar.c > swept.price && nearObStrict) {
          return {
            sweep: {
              sweptLevel: swept.price,
              direction: 'BUY',
              timestampMs: bar.t,
              sweepExtreme: bar.l,
              method: 'METHOD_C_DISPLACEMENT',
              tier: 'TIER_A_REVERSAL',
              detail: `Method C Sweep + Displacement @ ${swept.price.toFixed(spec.decimals)}`,
            },
            waitReason: '',
          };
        }
      }

      // 2-bar institutional sweep & reclaim right inside the H1 Order Block zone
      if (r >= 1 && nearObStrict) {
        const prevBar = recentBars[r - 1];
        const bodySize = Math.abs(bar.c - bar.o);
        const sweptPrev = lowFractals.find((f) => prevBar.l < f.price && prevBar.t > source[f.idx].t);
        if (sweptPrev && bar.c > sweptPrev.price && bar.c > bar.o && bodySize >= range * 0.48) {
          return {
            sweep: {
              sweptLevel: sweptPrev.price,
              direction: 'BUY',
              timestampMs: bar.t,
              sweepExtreme: Math.min(prevBar.l, bar.l),
              method: 'METHOD_B_RECLAIM',
              tier: 'TIER_A_REVERSAL',
              detail: `2-Bar OB Sweep & Reclaim @ ${sweptPrev.price.toFixed(spec.decimals)}`,
            },
            waitReason: '',
          };
        }
      }
    }
  } else {
    const highFractals = fractals.filter((f) => f.kind === 'HIGH');
    for (let r = recentBars.length - 1; r >= 0; r--) {
      const bar = recentBars[r];
      const range = Math.max(1e-9, bar.h - bar.l);
      const upperWick = bar.h - Math.max(bar.o, bar.c);
      const wickPct = upperWick / range;

      const nearObStrict = !ob || (bar.h >= ob.low * 0.995 && bar.c <= ob.high * 1.005);
      const swept = highFractals.find((f) => bar.h > f.price);

      if (swept) {
        if (wickPct >= spec.minWickPctA && bar.c < swept.price) {
          return {
            sweep: {
              sweptLevel: swept.price,
              direction: 'SELL',
              timestampMs: bar.t,
              sweepExtreme: bar.h,
              method: 'METHOD_A_CLASSIC',
              tier: nearObStrict ? 'TIER_A_REVERSAL' : 'TIER_B_CONTINUATION',
              detail: `Method A Classic Sweep @ ${swept.price.toFixed(spec.decimals)} (${(wickPct * 100).toFixed(0)}% wick)`,
            },
            waitReason: '',
          };
        }
        if (wickPct >= spec.minWickPctB && bar.c <= swept.price && nearObStrict) {
          return {
            sweep: {
              sweptLevel: swept.price,
              direction: 'SELL',
              timestampMs: bar.t,
              sweepExtreme: bar.h,
              method: 'METHOD_B_RECLAIM',
              tier: 'TIER_A_REVERSAL',
              detail: `Method B Strong Reclaim @ ${swept.price.toFixed(spec.decimals)} (${(wickPct * 100).toFixed(0)}% wick)`,
            },
            waitReason: '',
          };
        }
        const bodySize = Math.abs(bar.c - bar.o);
        if (bodySize >= range * 0.45 && bar.c < swept.price && nearObStrict) {
          return {
            sweep: {
              sweptLevel: swept.price,
              direction: 'SELL',
              timestampMs: bar.t,
              sweepExtreme: bar.h,
              method: 'METHOD_C_DISPLACEMENT',
              tier: 'TIER_A_REVERSAL',
              detail: `Method C Sweep + Displacement @ ${swept.price.toFixed(spec.decimals)}`,
            },
            waitReason: '',
          };
        }
      }

      if (r >= 1 && nearObStrict) {
        const prevBar = recentBars[r - 1];
        const bodySize = Math.abs(bar.c - bar.o);
        const sweptPrev = highFractals.find((f) => prevBar.h > f.price && prevBar.t > source[f.idx].t);
        if (sweptPrev && bar.c < sweptPrev.price && bar.c < bar.o && bodySize >= range * 0.48) {
          return {
            sweep: {
              sweptLevel: sweptPrev.price,
              direction: 'SELL',
              timestampMs: bar.t,
              sweepExtreme: Math.max(prevBar.h, bar.h),
              method: 'METHOD_B_RECLAIM',
              tier: 'TIER_A_REVERSAL',
              detail: `2-Bar OB Sweep & Reclaim @ ${sweptPrev.price.toFixed(spec.decimals)}`,
            },
            waitReason: '',
          };
        }
      }
    }
  }

  return {
    sweep: null,
    waitReason: `Awaiting M15 liquidity sweep (Method A ${(spec.minWickPctA * 100).toFixed(0)}% wick, Method B ${(spec.minWickPctB * 100).toFixed(0)}% reclaim, or Method C displacement)`,
  };
}

interface DetectedFvg {
  top: number;
  bottom: number;
  midpoint: number;
  direction: SignalDirection;
  timeframe: EntryTimeframe;
  timestampMs: number;
  distance: number;
}

interface SingleTfConfirmation {
  timeframe: EntryTimeframe;
  bosConfirmed: boolean;
  displacementPassed: boolean;
  bosIndex: number;
  fvg: DetectedFvg | null;
  rejectedWeakOrOverlappingFvg: boolean;
  reason: string;
}

/**
 * Evaluates closed candles on a single timeframe (M15 or M5) for:
 * - Closed-candle directional BOS
 * - ATR-normalized minimum BOS displacement
 * - Clean unmitigated non-overlapping FVG after BOS exceeding spread/ATR floor
 */
function analyzeTimeframeBosAndFvg(params: {
  bars: OhlcBar[];
  timeframe: EntryTimeframe;
  bias: SignalDirection;
  atr: number;
  h1Atr: number;
  currentPrice: number;
  spread: number;
  pair: MetalPair;
}): SingleTfConfirmation {
  const { bars, timeframe, bias, atr, h1Atr, currentPrice, spread, pair } = params;
  const spec = PAIR_SPECS[pair];

  if (bars.length < 24 || atr <= 0) {
    return {
      timeframe,
      bosConfirmed: false,
      displacementPassed: false,
      bosIndex: -1,
      fvg: null,
      rejectedWeakOrOverlappingFvg: false,
      reason: `Insufficient closed ${timeframe} bars for BOS & FVG evaluation`,
    };
  }

  const minDispAtr = timeframe === 'M5' ? spec.minBosDisplacementAtrM5 : spec.minBosDisplacementAtrM15;
  const minFvgAtr = timeframe === 'M5' ? spec.minFvgAtrRatioM5 : spec.minFvgAtrRatioM15;
  const minGapSize = Math.max(spread * spec.fvgSpreadMultiplier, minFvgAtr * atr, spec.pipSize * 0.5);

  const lookbackCount = timeframe === 'M5' ? 24 : 22;
  const sliceStart = Math.max(0, bars.length - lookbackCount);
  const recent = bars.slice(sliceStart);
  const splitIdx = Math.max(6, recent.length - 8);
  const priorSlice = recent.slice(0, splitIdx);

  const structuralTarget =
    bias === 'BUY' ? Math.max(...priorSlice.map((b) => b.h)) : Math.min(...priorSlice.map((b) => b.l));

  let bosBarIdx = -1;
  let displacementPassed = false;

  for (let i = sliceStart + splitIdx; i < bars.length; i++) {
    const b = bars[i];
    const broke = bias === 'BUY' ? b.c > structuralTarget : b.c < structuralTarget;
    if (!broke) continue;

    const alignedClose = bias === 'BUY' ? b.c > b.o : b.c < b.o;
    const body = Math.abs(b.c - b.o);
    const range = Math.max(1e-9, b.h - b.l);
    const hasDisp = alignedClose && body >= minDispAtr * atr && body / range >= 0.42;

    if (bosBarIdx === -1) {
      bosBarIdx = i;
    }
    if (hasDisp) {
      bosBarIdx = i;
      displacementPassed = true;
    }
  }

  const bosConfirmed = bosBarIdx !== -1;
  if (!bosConfirmed || !displacementPassed) {
    return {
      timeframe,
      bosConfirmed,
      displacementPassed,
      bosIndex: bosBarIdx,
      fvg: null,
      rejectedWeakOrOverlappingFvg: false,
      reason: bosConfirmed
        ? `${timeframe} break lacked ${minDispAtr}x ATR directional displacement candle`
        : `Awaiting ${timeframe} closed-candle Break of Structure (${bias === 'BUY' ? `>${structuralTarget.toFixed(spec.decimals)}` : `<${structuralTarget.toFixed(spec.decimals)}`})`,
    };
  }

  // Search for clean, unmitigated, non-overlapping FVGs formed at or after BOS
  const fvgSearchStart = Math.max(2, bosBarIdx - 1);
  const validFvgs: DetectedFvg[] = [];
  let rejectedWeakOrOverlappingFvg = false;

  for (let i = bars.length - 1; i >= fvgSearchStart; i--) {
    const c0 = bars[i - 2];
    const c1 = bars[i - 1];
    const c2 = bars[i];

    // Enforce middle displacement candle alignment & strength
    const c1Body = Math.abs(c1.c - c1.o);
    const c1Aligned = bias === 'BUY' ? c1.c > c1.o : c1.c < c1.o;
    if (!c1Aligned || c1Body < 0.4 * atr) {
      continue;
    }

    if (bias === 'BUY' && c0.h < c2.l) {
      const top = c2.l;
      const bottom = c0.h;
      const gapSize = top - bottom;
      if (gapSize < minGapSize) {
        rejectedWeakOrOverlappingFvg = true;
        continue;
      }

      // Reject mitigated / filled FVG (price subsequently closed below or broke through bottom boundary)
      let invalidated = false;
      for (let j = i + 1; j < bars.length; j++) {
        if (bars[j].l <= bottom || bars[j].c < bottom) {
          invalidated = true;
          break;
        }
      }
      if (invalidated) {
        rejectedWeakOrOverlappingFvg = true;
        continue;
      }

      const midpoint = (top + bottom) / 2;
      const distance = currentPrice > 0 ? Math.abs(midpoint - currentPrice) : 0;
      if (h1Atr > 0 && currentPrice > 0 && distance > 2.2 * h1Atr) {
        continue;
      }

      validFvgs.push({
        top,
        bottom,
        midpoint,
        direction: 'BUY',
        timeframe,
        timestampMs: c1.t,
        distance,
      });
    }

    if (bias === 'SELL' && c0.l > c2.h) {
      const top = c0.l;
      const bottom = c2.h;
      const gapSize = top - bottom;
      if (gapSize < minGapSize) {
        rejectedWeakOrOverlappingFvg = true;
        continue;
      }

      let invalidated = false;
      for (let j = i + 1; j < bars.length; j++) {
        if (bars[j].h >= top || bars[j].c > top) {
          invalidated = true;
          break;
        }
      }
      if (invalidated) {
        rejectedWeakOrOverlappingFvg = true;
        continue;
      }

      const midpoint = (top + bottom) / 2;
      const distance = currentPrice > 0 ? Math.abs(midpoint - currentPrice) : 0;
      if (h1Atr > 0 && currentPrice > 0 && distance > 2.2 * h1Atr) {
        continue;
      }

      validFvgs.push({
        top,
        bottom,
        midpoint,
        direction: 'SELL',
        timeframe,
        timestampMs: c1.t,
        distance,
      });
    }
  }

  if (validFvgs.length === 0) {
    return {
      timeframe,
      bosConfirmed: true,
      displacementPassed: true,
      bosIndex: bosBarIdx,
      fvg: null,
      rejectedWeakOrOverlappingFvg,
      reason: rejectedWeakOrOverlappingFvg
        ? `${timeframe} BOS confirmed; prior gap mitigated or below min spread/ATR floor`
        : `${timeframe} BOS confirmed; awaiting clean unmitigated Fair Value Gap`,
    };
  }

  validFvgs.sort((a, b) => a.distance - b.distance);
  return {
    timeframe,
    bosConfirmed: true,
    displacementPassed: true,
    bosIndex: bosBarIdx,
    fvg: validFvgs[0],
    rejectedWeakOrOverlappingFvg,
    reason: '',
  };
}

function isM15ContextAligned(closedM15: OhlcBar[], bias: SignalDirection): boolean {
  if (closedM15.length < 22) return true;
  const closes = closedM15.map((b) => b.c);
  const ema20 = computeEma(closes, 20);
  const lastClose = closes[closes.length - 1];
  const prev5 = closedM15.slice(-6, -1);
  const prevLow = Math.min(...prev5.map((b) => b.l));
  const prevHigh = Math.max(...prev5.map((b) => b.h));

  if (bias === 'BUY') {
    const brokeDownBearishly = lastClose < prevLow && lastClose < (ema20 ?? lastClose);
    return !brokeDownBearishly && (ema20 === null || lastClose >= ema20 * 0.9985);
  }
  const brokeUpBullishly = lastClose > prevHigh && lastClose > (ema20 ?? lastClose);
  return !brokeUpBullishly && (ema20 === null || lastClose <= ema20 * 1.0015);
}

export function evaluateFiveFilterStrategy(params: {
  pair: MetalPair;
  m5: OhlcBar[];
  m15: OhlcBar[];
  h1: OhlcBar[];
  h4: OhlcBar[];
  nowMs?: number;
  currentSpread?: number;
  dailyRisk?: DailyRiskState;
  usdLock?: UsdLockState;
  filter4Mode?: Filter4EvaluationMode;
  executionMode?: ExecutionMode;
  marketPrices?: { buy: number; sell: number };
  excludeFormingBars?: boolean;
}): PairEvaluation {
  const {
    pair,
    m5,
    m15,
    h1,
    h4,
    nowMs = Date.now(),
    currentSpread,
    dailyRisk,
    usdLock,
    filter4Mode = 'AUTO_DUAL',
    executionMode = 'MARKET',
    marketPrices,
    excludeFormingBars = true,
  } = params;

  const spec = PAIR_SPECS[pair];
  const spread = currentSpread ?? spec.spreadAllowance * 0.65;

  const closedH4 = getClosedCandles(h4, 4 * 3600_000, nowMs, excludeFormingBars);
  const closedH1 = getClosedCandles(h1, 3600_000, nowMs, excludeFormingBars);
  const closedM15 = getClosedCandles(m15, 15 * 60_000, nowMs, excludeFormingBars);
  const closedM5 = getClosedCandles(m5, 5 * 60_000, nowMs, excludeFormingBars);

  const h4Closes = closedH4.map((b) => b.c);
  const ema20 = computeEma(h4Closes, 20);
  const ema50 = computeEma(h4Closes, 50);
  const ema200 = computeEma(h4Closes, Math.min(200, Math.max(55, h4Closes.length)));
  const lastH4Close = h4Closes[h4Closes.length - 1] ?? closedM15[closedM15.length - 1]?.c ?? 0;
  const currentPrice =
    m5[m5.length - 1]?.c ?? m15[m15.length - 1]?.c ?? h1[h1.length - 1]?.c ?? 0;

  const marketHours = getMarketHoursState(nowMs);
  const isHighVolNy = marketHours.session === 'LONDON_NY_OVERLAP' || marketHours.session === 'NEW_YORK';

  // Filter 1: H4 Trend Structure (Strict EMA 50/200 -> Tier A; H4 EMA 20/50 transition -> Tier B)
  // During high-volatility NY / Overlap hours, also require price to hold the H4 EMA20 side to avoid US-open counter-momentum traps.
  let bias: SignalDirection | 'NEUTRAL' = 'NEUTRAL';
  let filter1Tier: SignalTier = 'TIER_A_REVERSAL';
  let filter1Reason = '';
  if (ema50 !== null && ema200 !== null && lastH4Close > 0) {
    if (lastH4Close > ema50 && lastH4Close > ema200 && (!isHighVolNy || ema20 === null || (lastH4Close > ema20 && ema20 > ema50))) {
      bias = 'BUY';
      filter1Tier = 'TIER_A_REVERSAL';
    } else if (lastH4Close < ema50 && lastH4Close < ema200 && (!isHighVolNy || ema20 === null || (lastH4Close < ema20 && ema20 < ema50))) {
      bias = 'SELL';
      filter1Tier = 'TIER_A_REVERSAL';
    } else if (!isHighVolNy && ema20 !== null && lastH4Close > ema20 && lastH4Close > ema50) {
      bias = 'BUY';
      filter1Tier = 'TIER_B_CONTINUATION';
    } else if (!isHighVolNy && ema20 !== null && lastH4Close < ema20 && lastH4Close < ema50) {
      bias = 'SELL';
      filter1Tier = 'TIER_B_CONTINUATION';
    } else {
      filter1Reason = isHighVolNy
        ? `NY high-volatility session requires full H4 EMA 20/50/200 alignment`
        : `H4 price (${lastH4Close.toFixed(spec.decimals)}) consolidating across EMA20/50/200`;
    }
  } else {
    filter1Reason = 'Insufficient closed H4 candles for EMA 50/200 calculation';
  }

  const filter1Passed = bias !== 'NEUTRAL';
  const filter1: FilterResult = {
    id: 1,
    name: 'H4 Trend Structure',
    passed: filter1Passed,
    bias,
    signalTier: filter1Tier,
    summary: filter1Passed
      ? `${bias} ${filter1Tier === 'TIER_A_REVERSAL' ? 'Macro Trend' : 'Continuation Trend'}`
      : filter1Reason,
    detail: filter1Passed
      ? filter1Tier === 'TIER_A_REVERSAL'
        ? 'H4 closed price aligned with EMA 50 & 200'
        : 'H4 closed price aligned with EMA 20 & 50 transitional momentum'
      : `WAIT: ${filter1Reason}`,
  };

  const h1Atr = computeAtr(closedH1, 14);
  const m15Atr = computeAtr(closedM15, 14);
  const m5Atr = computeAtr(closedM5, 14);

  // Filter 2: Adaptive H1 Order Block / H1 Institutional Imbalance
  const obRes =
    bias !== 'NEUTRAL'
      ? detectFreshH1OrderBlock(closedH1, bias, h1Atr, pair, true, currentPrice)
      : { ob: null, waitReason: 'H4 trend is neutral' };
  const ob = obRes.ob;
  const filter2Passed = Boolean(ob);

  const filter2: FilterResult = {
    id: 2,
    name: 'H1 Order Block',
    passed: filter2Passed,
    signalTier: ob?.tier,
    summary: ob
      ? `${ob.zoneKind === 'H1_FVG' ? 'H1 FVG ZONE' : `${ob.mode} OB`} (${ob.impulseRatio}x ATR)`
      : obRes.waitReason,
    detail: ob
      ? `Zone ${ob.low.toFixed(spec.decimals)} – ${ob.high.toFixed(spec.decimals)} (${ob.touches} visit)`
      : `WAIT: ${obRes.waitReason}`,
  };

  // Filter 3: Adaptive Liquidity Confirmation (Methods A, B, C & 2-Bar Sweeps on M15)
  const sweepRes =
    bias !== 'NEUTRAL'
      ? detectLiquidityConfirmation(closedM15, closedH1, bias, ob, h1Atr, pair)
      : { sweep: null, waitReason: 'H4 trend is neutral' };
  const sweep = sweepRes.sweep;
  const filter3Passed = Boolean(sweep);

  const filter3: FilterResult = {
    id: 3,
    name: 'Liquidity Sweep & Wick',
    passed: filter3Passed,
    signalTier: sweep?.tier,
    summary: sweep ? sweep.detail : sweepRes.waitReason,
    detail: sweep
      ? `Confirmed via ${sweep.method}${sweep.tier === 'TIER_B_CONTINUATION' ? ' (Continuation)' : ''}`
      : `WAIT: ${sweepRes.waitReason}`,
  };

  // Filter 4: Dual-Timeframe M15 + M5 Adaptive BOS & FVG Entry Confirmation
  let filter4Classification: Filter4Classification = 'WAITING FOR M5 BOS';
  let entryTimeframe: EntryTimeframe | null = null;
  let activeFvg: DetectedFvg | null = null;
  let filter4Passed = false;
  let filter4Summary = '';
  let filter4Detail = '';

  if (bias === 'NEUTRAL' || !ob || !sweep) {
    filter4Classification = 'WAITING FOR M5 BOS';
    const blockingGate = bias === 'NEUTRAL' ? 'H4 trend' : !ob ? 'H1 Order Block' : 'Filter 3 liquidity sweep';
    filter4Summary = `Waiting for upstream gate (${blockingGate})`;
    filter4Detail = `M5/M15 BOS + FVG scan active once ${blockingGate} confirms.`;
  } else if (spread > spec.spreadAllowance * 1.5) {
    filter4Classification = 'INVALID SETUP';
    filter4Summary = `Spread too wide (${spread.toFixed(spec.decimals)} > ${spec.spreadAllowance.toFixed(spec.decimals)})`;
    filter4Detail = 'INVALID SETUP: Live Bid/Ask spread exceeds institutional threshold.';
  } else {
    const m15Res = analyzeTimeframeBosAndFvg({
      bars: closedM15,
      timeframe: 'M15',
      bias,
      atr: m15Atr,
      h1Atr,
      currentPrice,
      spread,
      pair,
    });
    const m5Res = analyzeTimeframeBosAndFvg({
      bars: closedM5,
      timeframe: 'M5',
      bias,
      atr: m5Atr,
      h1Atr,
      currentPrice,
      spread,
      pair,
    });

    const m15ContextOk = isM15ContextAligned(closedM15, bias);

    if (filter4Mode === 'MODE_A_M15_ONLY') {
      if (m15Res.bosConfirmed && m15Res.displacementPassed && m15Res.fvg) {
        filter4Passed = true;
        entryTimeframe = 'M15';
        activeFvg = m15Res.fvg;
        filter4Classification = 'M15 CONFIRMED';
      } else if (m15Res.bosConfirmed && m15Res.displacementPassed) {
        filter4Classification = 'WAITING FOR FVG';
        filter4Summary = m15Res.reason;
        filter4Detail = `WAITING FOR FVG: ${m15Res.reason}`;
      } else {
        filter4Classification = 'WAITING FOR M5 BOS';
        filter4Summary = m15Res.reason;
        filter4Detail = `WAIT (Mode A): ${m15Res.reason}`;
      }
    } else if (filter4Mode === 'MODE_C_M15_WITH_M5_REFINEMENT') {
      // M15 must confirm BOS/context, then M5 refines entry via M5 BOS + clean M5 FVG midpoint
      if (m15Res.bosConfirmed && m15Res.displacementPassed) {
        if (m5Res.bosConfirmed && m5Res.displacementPassed && m5Res.fvg) {
          filter4Passed = true;
          entryTimeframe = 'M5';
          activeFvg = m5Res.fvg;
          filter4Classification = 'M5 CONFIRMED';
        } else if (m15Res.fvg && m5Res.bosConfirmed && !m5Res.fvg) {
          filter4Classification = 'WAITING FOR FVG';
          filter4Summary = m5Res.reason;
          filter4Detail = `WAITING FOR FVG: M15 BOS confirmed; awaiting M5 refinement FVG.`;
        } else if (m15Res.fvg) {
          filter4Passed = true;
          entryTimeframe = 'M15';
          activeFvg = m15Res.fvg;
          filter4Classification = 'M15 CONFIRMED';
        } else {
          filter4Classification = 'WAITING FOR FVG';
          filter4Summary = m5Res.reason;
          filter4Detail = `WAITING FOR FVG: ${m5Res.reason}`;
        }
      } else {
        filter4Classification = 'WAITING FOR M5 BOS';
        filter4Summary = m15Res.reason;
        filter4Detail = `WAIT (M15 Context): ${m15Res.reason}`;
      }
    } else {
      // AUTO_DUAL (live engine) & MODE_B_M5_WITH_M15_CONTEXT
      if (m15Res.bosConfirmed && m15Res.displacementPassed && m15Res.fvg) {
        filter4Passed = true;
        entryTimeframe = 'M15';
        activeFvg = m15Res.fvg;
        filter4Classification = 'M15 CONFIRMED';
      } else if (m5Res.bosConfirmed && m5Res.displacementPassed && m5Res.fvg && m15ContextOk) {
        filter4Passed = true;
        entryTimeframe = 'M5';
        activeFvg = m5Res.fvg;
        filter4Classification = 'M5 CONFIRMED';
      } else if (m5Res.bosConfirmed && m5Res.displacementPassed && m5Res.fvg && !m15ContextOk) {
        filter4Classification = 'INVALID SETUP';
        filter4Summary = 'M5 BOS + FVG blocked: M15 counter-trend structure conflict';
        filter4Detail = 'INVALID SETUP: M15 directional context opposes M5 entry.';
      } else if (
        (m15Res.bosConfirmed && m15Res.displacementPassed) ||
        (m5Res.bosConfirmed && m5Res.displacementPassed)
      ) {
        filter4Classification = 'WAITING FOR FVG';
        const srcReason = m5Res.bosConfirmed ? m5Res.reason : m15Res.reason;
        filter4Summary = srcReason;
        filter4Detail = `WAITING FOR FVG: ${srcReason}`;
      } else {
        filter4Classification = 'WAITING FOR M5 BOS';
        filter4Summary = m5Res.reason;
        filter4Detail = `WAITING FOR M5 BOS: ${m5Res.reason}`;
      }
    }
  }

  // Filter 5: Session, News & Risk Management (No Signal Count Cap; USD Correlation is Split-Risk Advisory)
  const newsGuard = evaluateNewsGuard(nowMs);
  const usdBias = bias === 'NEUTRAL' ? null : getUsdBias(bias);
  const correlatedExposure = Boolean(usdBias && usdLock?.[usdBias]?.locked && usdLock[usdBias].pair !== pair);
  const haltedBySl = Boolean(dailyRisk && dailyRisk.halted);

  let blockedReason: string | null = null;
  if (!marketHours.isOpen) blockedReason = marketHours.reason;
  else if (newsGuard.inBlackout) blockedReason = `USD News Blackout: ${newsGuard.activeEvent?.title}`;
  else if (newsGuard.cancelPendingWindow) blockedReason = 'Pre-News 15m Guard Active';
  else if (haltedBySl) {
    blockedReason = `Daily Halt: ${dailyRisk?.maxSlHitsPerDay ?? 2} SL hits reached`;
  }

  const filter5Passed = !blockedReason;
  const filter5: FilterResult = {
    id: 5,
    name: 'Session, News & Risk Gate',
    passed: filter5Passed,
    summary: blockedReason
      ? `FAIL: ${blockedReason}`
      : correlatedExposure
        ? `${marketHours.session.replace(/_/g, ' ')} · Split-Risk`
        : `${marketHours.session.replace(/_/g, ' ')} Clear`,
    detail:
      blockedReason ||
      (correlatedExposure && usdBias
        ? `Split-Risk Advisory: ${usdBias} active on ${usdLock![usdBias].pair} (0.5% recommended if single account)`
        : `${marketHours.gmtTimeFormatted} · News Clear · No Signal Cap`),
  };

  let proposedSetup: PairEvaluation['proposedSetup'] = null;
  if (bias !== 'NEUTRAL' && ob && activeFvg && entryTimeframe) {
    const liveMarketEntry =
      bias === 'BUY'
        ? marketPrices?.buy && marketPrices.buy > 0
          ? marketPrices.buy
          : currentPrice
        : marketPrices?.sell && marketPrices.sell > 0
          ? marketPrices.sell
          : currentPrice;

    let entryRaw = executionMode === 'MARKET' ? liveMarketEntry : activeFvg.midpoint;
    // In pending-limit mode, anchor entry cleanly if current price is already favorable relative to midpoint
    if (executionMode === 'PENDING_LIMIT') {
      if (bias === 'BUY' && entryRaw > currentPrice) {
        entryRaw = currentPrice;
      } else if (bias === 'SELL' && entryRaw < currentPrice) {
        entryRaw = currentPrice;
      }
    }
    const entryPrice = roundPrice(pair, entryRaw);
    const activeTfAtr = entryTimeframe === 'M5' && m5Atr > 0 ? Math.max(m5Atr, m15Atr * 0.6) : m15Atr;
    const atrBufferMult = isHighVolNy ? 0.85 : 0.5;
    const slBuffer = roundPrice(pair, Math.max(atrBufferMult * activeTfAtr, spec.minStopBuffer));

    // Use H1 OB extreme when within reasonable institutional range (<= 2.5x H1 ATR of entry);
    // otherwise anchor to the structural liquidity sweep extreme / active FVG boundary so SL stays tight.
    const sweepExt = sweep?.sweepExtreme;
    const obExt = bias === 'BUY' ? ob.low : ob.high;
    const obWithinRange = h1Atr <= 0 || Math.abs(entryPrice - obExt) <= 2.5 * h1Atr;
    const structuralFvgBound = bias === 'BUY' ? activeFvg.bottom : activeFvg.top;

    let anchor: number;
    if (sweepExt !== undefined && Number.isFinite(sweepExt)) {
      const sweepValidSide = bias === 'BUY' ? sweepExt < entryPrice : sweepExt > entryPrice;
      if (obWithinRange) {
        anchor = bias === 'BUY' ? Math.min(obExt, sweepExt) : Math.max(obExt, sweepExt);
      } else if (sweepValidSide) {
        anchor = bias === 'BUY' ? Math.min(sweepExt, structuralFvgBound) : Math.max(sweepExt, structuralFvgBound);
      } else {
        anchor = structuralFvgBound;
      }
    } else {
      anchor = obWithinRange ? obExt : structuralFvgBound;
    }

    const stopLoss = roundPrice(pair, bias === 'BUY' ? anchor - slBuffer : anchor + slBuffer);
    const riskDistance = roundPrice(pair, Math.abs(entryPrice - stopLoss));

    const validDirectionAlignment = bias === 'BUY' ? entryPrice > stopLoss : entryPrice < stopLoss;
    const reasonableSlSize = h1Atr <= 0 || riskDistance <= Math.max(4.5 * h1Atr, spec.minStopBuffer * 5);

    if (validDirectionAlignment && reasonableSlSize && riskDistance > spec.pipSize) {
      const tp1 = roundPrice(pair, bias === 'BUY' ? entryPrice + 1.5 * riskDistance : entryPrice - 1.5 * riskDistance);
      const tp2 = roundPrice(pair, bias === 'BUY' ? entryPrice + 3.0 * riskDistance : entryPrice - 3.0 * riskDistance);
      proposedSetup = {
        direction: bias,
        timeframe: entryTimeframe,
        entryPrice,
        stopLoss,
        tp1,
        tp2,
        riskDistance,
        slBuffer,
        fvgTimestampMs: activeFvg.timestampMs,
        executionMode,
      };
    } else {
      filter4Passed = false;
      filter4Classification = 'INVALID SETUP';
      entryTimeframe = null;
      filter4Summary = 'Risk / SL alignment failed institutional bounds';
      filter4Detail = 'INVALID SETUP: Market entry invalid relative to Stop-Loss anchor.';
    }
  }

  if (filter4Passed && activeFvg && entryTimeframe && proposedSetup) {
    filter4Summary =
      proposedSetup.executionMode === 'MARKET'
        ? `${filter4Classification} · Market @ ${proposedSetup.entryPrice.toFixed(spec.decimals)}`
        : `${filter4Classification} · FVG Mid @ ${activeFvg.midpoint.toFixed(spec.decimals)}`;
    filter4Detail =
      proposedSetup.executionMode === 'MARKET'
        ? `${entryTimeframe} closed-candle BOS + ATR displacement + clean FVG (Market execution; FVG mid ${activeFvg.midpoint.toFixed(spec.decimals)}, spread ${spread.toFixed(spec.decimals)} OK)`
        : `${entryTimeframe} closed-candle BOS + ATR displacement + clean FVG midpoint (${spread.toFixed(spec.decimals)} spread OK)`;
  }

  const signalTier: SignalTier =
    filter1Tier === 'TIER_A_REVERSAL' &&
    ob?.tier === 'TIER_A_REVERSAL' &&
    sweep?.tier === 'TIER_A_REVERSAL'
      ? 'TIER_A_REVERSAL'
      : 'TIER_B_CONTINUATION';

  const filter4: FilterResult = {
    id: 4,
    name: 'BOS + FVG Entry (M15 / M5)',
    passed: filter4Passed,
    summary: filter4Summary,
    detail: filter4Detail,
    classification: filter4Classification,
    entryTimeframe,
    signalTier,
  };

  const filters = [filter1, filter2, filter3, filter4, filter5];
  const allPassed = filters.every((f) => f.passed) && Boolean(proposedSetup);

  const annotations: ChartAnnotations = {
    ema50H4: ema50 ? roundPrice(pair, ema50) : null,
    ema200H4: ema200 ? roundPrice(pair, ema200) : null,
    h1Atr: roundPrice(pair, h1Atr),
    m15Atr: roundPrice(pair, m15Atr),
    m5Atr: roundPrice(pair, m5Atr),
    entryTimeframe,
    filter4Classification,
    orderBlock: ob
      ? {
          high: roundPrice(pair, ob.high),
          low: roundPrice(pair, ob.low),
          direction: ob.direction,
          touches: ob.touches,
          impulseRatio: ob.impulseRatio,
          timestampMs: ob.timestampMs,
        }
      : null,
    liquiditySweep: sweep
      ? {
          sweptLevel: roundPrice(pair, sweep.sweptLevel),
          direction: sweep.direction,
          timestampMs: sweep.timestampMs,
        }
      : null,
    fvg: activeFvg
      ? {
          top: roundPrice(pair, activeFvg.top),
          bottom: roundPrice(pair, activeFvg.bottom),
          midpoint: roundPrice(pair, activeFvg.midpoint),
          direction: activeFvg.direction,
          timeframe: activeFvg.timeframe,
          timestampMs: activeFvg.timestampMs,
        }
      : null,
  };

  return {
    pair,
    filters,
    allPassed,
    bias,
    usdBias,
    filter4Classification,
    entryTimeframe,
    signalTier,
    annotations,
    proposedSetup,
    blockedReason,
    evaluatedAt: nowMs,
  };
}
