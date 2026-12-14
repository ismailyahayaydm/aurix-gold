import { evaluateNewsGuard, getMarketHoursState } from './calendar.js';
import { getUsdBias, PAIR_SPECS, roundPrice } from './instruments.js';
import type {
  ChartAnnotations,
  DailyRiskState,
  FilterResult,
  MetalPair,
  OhlcBar,
  PairEvaluation,
  SignalDirection,
  UsdLockState,
} from './types.js';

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

export interface DetectedOb {
  high: number;
  low: number;
  direction: SignalDirection;
  touches: number;
  impulseRatio: number;
  timestampMs: number;
  index: number;
  mode: 'STRICT' | 'ADAPTIVE';
}

function detectFreshH1OrderBlock(
  h1: OhlcBar[],
  bias: SignalDirection,
  h1Atr: number,
  allowAdaptive: boolean = true,
  currentPrice: number = 0,
): { ob: DetectedOb | null; waitReason: string } {
  if (h1.length < 20 || h1Atr <= 0) {
    return { ob: null, waitReason: 'Insufficient H1 bars or zero ATR for Order Block detection' };
  }

  const thresholdDefault = 1.5;
  const thresholdAdaptive = 1.3;

  const start = Math.max(2, h1.length - 36);
  const candidates: { ob: DetectedOb; score: number }[] = [];

  for (let i = h1.length - 2; i >= start; i--) {
    const impulse = h1[i];
    const obCandle = h1[i - 1];
    const range = impulse.h - impulse.l;
    const body = Math.abs(impulse.c - impulse.o);
    const impulseRatio = Math.max(range, body) / h1Atr;

    const meetsDefault = impulseRatio >= thresholdDefault;
    const meetsAdaptive = allowAdaptive && impulseRatio >= thresholdAdaptive;

    if (!meetsDefault && !meetsAdaptive) continue;

    if (bias === 'BUY' && impulse.c > impulse.o && obCandle.c <= obCandle.o) {
      const obLow = obCandle.l;
      const obHigh = obCandle.h;
      let touches = 0;
      let invalidated = false;
      for (let j = i + 1; j < h1.length; j++) {
        if (h1[j].c < obLow) {
          invalidated = true;
          break;
        }
        if (h1[j].l <= obHigh && h1[j].h >= obLow) {
          touches++;
        }
      }
      if (!invalidated && touches <= 2) {
        const midpoint = (obHigh + obLow) / 2;
        const dist = currentPrice > 0 ? Math.abs(midpoint - currentPrice) : 0;
        const barsAgo = h1.length - 1 - i;
        const score = (impulseRatio * 5) - (dist / (h1Atr || 1) * 2) - (barsAgo * 0.1);
        candidates.push({
          ob: {
            high: obHigh,
            low: obLow,
            direction: 'BUY',
            touches,
            impulseRatio: Number(impulseRatio.toFixed(2)),
            timestampMs: obCandle.t,
            index: i - 1,
            mode: meetsDefault ? 'STRICT' : 'ADAPTIVE',
          },
          score,
        });
      }
    }

    if (bias === 'SELL' && impulse.c < impulse.o && obCandle.c >= obCandle.o) {
      const obLow = obCandle.l;
      const obHigh = obCandle.h;
      let touches = 0;
      let invalidated = false;
      for (let j = i + 1; j < h1.length; j++) {
        if (h1[j].c > obHigh) {
          invalidated = true;
          break;
        }
        if (h1[j].h >= obLow && h1[j].l <= obHigh) {
          touches++;
        }
      }
      if (!invalidated && touches <= 2) {
        const midpoint = (obHigh + obLow) / 2;
        const dist = currentPrice > 0 ? Math.abs(midpoint - currentPrice) : 0;
        const barsAgo = h1.length - 1 - i;
        const score = (impulseRatio * 5) - (dist / (h1Atr || 1) * 2) - (barsAgo * 0.1);
        candidates.push({
          ob: {
            high: obHigh,
            low: obLow,
            direction: 'SELL',
            touches,
            impulseRatio: Number(impulseRatio.toFixed(2)),
            timestampMs: obCandle.t,
            index: i - 1,
            mode: meetsDefault ? 'STRICT' : 'ADAPTIVE',
          },
          score,
        });
      }
    }
  }

  if (candidates.length === 0) {
    return {
      ob: null,
      waitReason: `No unmitigated H1 Order Block found meeting impulse/recency criteria`,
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
  detail: string;
}

function detectLiquidityConfirmation(
  m15: OhlcBar[],
  h1: OhlcBar[],
  bias: SignalDirection,
  ob: DetectedOb | null,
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

  const recentBars = source.slice(-12);
  if (bias === 'BUY') {
    const lowFractals = fractals.filter((f) => f.kind === 'LOW');
    for (let r = recentBars.length - 1; r >= 0; r--) {
      const bar = recentBars[r];
      const range = Math.max(1e-9, bar.h - bar.l);
      const lowerWick = Math.min(bar.o, bar.c) - bar.l;
      const wickPct = lowerWick / range;

      const nearOb = !ob || (bar.l <= ob.high * 1.004 && bar.c >= ob.low * 0.996);
      const swept = lowFractals.find((f) => bar.l < f.price);

      if (swept) {
        // Method A: Classic Sweep (wick >= minWickPctA & closes back inside)
        if (wickPct >= spec.minWickPctA && bar.c > swept.price && nearOb) {
          return {
            sweep: {
              sweptLevel: swept.price,
              direction: 'BUY',
              timestampMs: bar.t,
              sweepExtreme: bar.l,
              method: 'METHOD_A_CLASSIC',
              detail: `Method A Classic Sweep: Swept ${swept.price.toFixed(spec.decimals)}, wick ${(wickPct * 100).toFixed(1)}% >= ${spec.minWickPctA * 100}%`,
            },
            waitReason: '',
          };
        }

        // Method B: Strong Reclaim (wick >= minWickPctB & decisive reclaim)
        if (wickPct >= spec.minWickPctB && bar.c >= swept.price && nearOb) {
          return {
            sweep: {
              sweptLevel: swept.price,
              direction: 'BUY',
              timestampMs: bar.t,
              sweepExtreme: bar.l,
              method: 'METHOD_B_RECLAIM',
              detail: `Method B Strong Reclaim: Swept ${swept.price.toFixed(spec.decimals)}, wick ${(wickPct * 100).toFixed(1)}% >= ${spec.minWickPctB * 100}% with reclaim`,
            },
            waitReason: '',
          };
        }

        // Method C: Sweep + Displacement (strong directional body closure)
        const bodySize = Math.abs(bar.c - bar.o);
        if (bodySize >= range * 0.45 && bar.c > swept.price) {
          return {
            sweep: {
              sweptLevel: swept.price,
              direction: 'BUY',
              timestampMs: bar.t,
              sweepExtreme: bar.l,
              method: 'METHOD_C_DISPLACEMENT',
              detail: `Method C Sweep + Displacement: Swept ${swept.price.toFixed(spec.decimals)} with strong body expansion`,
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

      const nearOb = !ob || (bar.h >= ob.low * 0.996 && bar.c <= ob.high * 1.004);
      const swept = highFractals.find((f) => bar.h > f.price);

      if (swept) {
        if (wickPct >= spec.minWickPctA && bar.c < swept.price && nearOb) {
          return {
            sweep: {
              sweptLevel: swept.price,
              direction: 'SELL',
              timestampMs: bar.t,
              sweepExtreme: bar.h,
              method: 'METHOD_A_CLASSIC',
              detail: `Method A Classic Sweep: Swept ${swept.price.toFixed(spec.decimals)}, wick ${(wickPct * 100).toFixed(1)}%`,
            },
            waitReason: '',
          };
        }

        if (wickPct >= spec.minWickPctB && bar.c <= swept.price && nearOb) {
          return {
            sweep: {
              sweptLevel: swept.price,
              direction: 'SELL',
              timestampMs: bar.t,
              sweepExtreme: bar.h,
              method: 'METHOD_B_RECLAIM',
              detail: `Method B Strong Reclaim: Swept ${swept.price.toFixed(spec.decimals)}, wick ${(wickPct * 100).toFixed(1)}% with reclaim`,
            },
            waitReason: '',
          };
        }

        const bodySize = Math.abs(bar.c - bar.o);
        if (bodySize >= range * 0.45 && bar.c < swept.price) {
          return {
            sweep: {
              sweptLevel: swept.price,
              direction: 'SELL',
              timestampMs: bar.t,
              sweepExtreme: bar.h,
              method: 'METHOD_C_DISPLACEMENT',
              detail: `Method C Sweep + Displacement: Swept ${swept.price.toFixed(spec.decimals)} with displacement`,
            },
            waitReason: '',
          };
        }
      }
    }
  }

  return {
    sweep: null,
    waitReason: 'WAIT (Filter 3): Awaiting valid liquidity sweep with method A (35% wick), B (25% reclaim), or C (displacement)',
  };
}

function detectM15BosAndFvg(
  m15: OhlcBar[],
  bias: SignalDirection,
  currentPrice: number = 0,
): {
  bosConfirmed: boolean;
  fvg: { top: number; bottom: number; midpoint: number; direction: SignalDirection; timestampMs: number } | null;
  waitReason: string;
} {
  if (m15.length < 24) {
    return { bosConfirmed: false, fvg: null, waitReason: 'Insufficient M15 bars for BOS & FVG detection' };
  }

  const recent = m15.slice(-28);
  const priorSlice = recent.slice(0, -6);
  const lastSlice = recent.slice(-10);

  const priorSwingHigh = Math.max(...priorSlice.map((b) => b.h));
  const priorSwingLow = Math.min(...priorSlice.map((b) => b.l));

  const bosConfirmed =
    bias === 'BUY'
      ? lastSlice.some((b) => b.c > priorSwingHigh)
      : lastSlice.some((b) => b.c < priorSwingLow);

  const fvgs: { top: number; bottom: number; midpoint: number; direction: SignalDirection; timestampMs: number; distance: number }[] = [];

  for (let i = m15.length - 1; i >= Math.max(2, m15.length - 20); i--) {
    const c0 = m15[i - 2];
    const c2 = m15[i];
    if (bias === 'BUY' && c0.h < c2.l) {
      const midpoint = (c2.l + c0.h) / 2;
      const distance = currentPrice > 0 ? Math.abs(midpoint - currentPrice) : 0;
      fvgs.push({
        top: c2.l,
        bottom: c0.h,
        midpoint,
        direction: 'BUY',
        timestampMs: m15[i - 1].t,
        distance,
      });
    }
    if (bias === 'SELL' && c0.l > c2.h) {
      const midpoint = (c0.l + c2.h) / 2;
      const distance = currentPrice > 0 ? Math.abs(midpoint - currentPrice) : 0;
      fvgs.push({
        top: c0.l,
        bottom: c2.h,
        midpoint,
        direction: 'SELL',
        timestampMs: m15[i - 1].t,
        distance,
      });
    }
  }

  let fvg: { top: number; bottom: number; midpoint: number; direction: SignalDirection; timestampMs: number } | null = null;
  if (fvgs.length > 0) {
    fvgs.sort((a, b) => a.distance - b.distance);
    fvg = fvgs[0];
  }

  if (!bosConfirmed) {
    return { bosConfirmed: false, fvg, waitReason: 'WAIT (Filter 4): M15 Break of Structure (BOS) not yet confirmed' };
  }
  if (!fvg) {
    return { bosConfirmed: true, fvg: null, waitReason: 'WAIT (Filter 4): M15 BOS confirmed, awaiting Fair Value Gap (FVG) midpoint' };
  }

  return { bosConfirmed: true, fvg, waitReason: '' };
}

export function evaluateFiveFilterStrategy(params: {
  pair: MetalPair;
  m15: OhlcBar[];
  h1: OhlcBar[];
  h4: OhlcBar[];
  nowMs?: number;
  dailyRisk?: DailyRiskState;
  usdLock?: UsdLockState;
}): PairEvaluation {
  const { pair, m15, h1, h4, nowMs = Date.now(), dailyRisk, usdLock } = params;
  const spec = PAIR_SPECS[pair];

  const h4Closes = h4.map((b) => b.c);
  const ema50 = computeEma(h4Closes, 50);
  const ema200 = computeEma(h4Closes, Math.min(200, Math.max(55, h4Closes.length)));
  const lastH4Close = h4Closes[h4Closes.length - 1] ?? m15[m15.length - 1]?.c ?? 0;
  const currentPrice = m15[m15.length - 1]?.c ?? h1[h1.length - 1]?.c ?? 0;

  // Filter 1: H4 Trend Structure
  let bias: SignalDirection | 'NEUTRAL' = 'NEUTRAL';
  let filter1Reason = '';
  if (ema50 !== null && ema200 !== null && lastH4Close > 0) {
    if (lastH4Close > ema50 && lastH4Close > ema200) {
      bias = 'BUY';
    } else if (lastH4Close < ema50 && lastH4Close < ema200) {
      bias = 'SELL';
    } else {
      filter1Reason = `H4 price (${lastH4Close.toFixed(spec.decimals)}) is between EMA50 (${ema50.toFixed(spec.decimals)}) and EMA200 (${ema200.toFixed(spec.decimals)})`;
    }
  } else {
    filter1Reason = 'Insufficient H4 candles for EMA 50/200 calculation';
  }

  const filter1Passed = bias !== 'NEUTRAL';
  const filter1Status = filter1Passed ? 'STRICT PASS' : 'WAIT';
  const filter1: FilterResult = {
    id: 1,
    name: 'H4 Trend Structure',
    passed: filter1Passed,
    bias,
    summary: filter1Passed ? `${bias} Institutional Trend` : filter1Reason,
    detail: filter1Passed
      ? `H4 Close aligned above/below EMA 50 & 200`
      : `WAIT: ${filter1Reason}`,
  };

  const h1Atr = computeAtr(h1, 14);
  const m15Atr = computeAtr(m15, 14);

  // Filter 2: Adaptive H1 Order Block
  const obRes = bias !== 'NEUTRAL' ? detectFreshH1OrderBlock(h1, bias, h1Atr, true, currentPrice) : { ob: null, waitReason: 'H4 trend is neutral' };
  const ob = obRes.ob;
  const filter2Passed = Boolean(ob);
  const filter2Status = ob ? (ob.mode === 'STRICT' ? 'STRICT PASS' : 'ADAPTIVE PASS') : 'WAIT';

  const filter2: FilterResult = {
    id: 2,
    name: 'H1 Order Block',
    passed: filter2Passed,
    summary: ob ? `${ob.mode} OB (${ob.impulseRatio}x ATR)` : obRes.waitReason,
    detail: ob
      ? `Zone ${ob.low.toFixed(spec.decimals)} – ${ob.high.toFixed(spec.decimals)} (${ob.touches} touch)`
      : `WAIT: ${obRes.waitReason}`,
  };

  // Filter 3: Adaptive Liquidity Confirmation (Methods A, B, C)
  const sweepRes = bias !== 'NEUTRAL' ? detectLiquidityConfirmation(m15, h1, bias, ob, pair) : { sweep: null, waitReason: 'H4 trend is neutral' };
  const sweep = sweepRes.sweep;
  const filter3Passed = Boolean(sweep);
  const filter3Status = sweep ? 'ADAPTIVE PASS' : 'WAIT';

  const filter3: FilterResult = {
    id: 3,
    name: 'Liquidity Sweep & Wick',
    passed: filter3Passed,
    summary: sweep ? sweep.detail : sweepRes.waitReason,
    detail: sweep ? `Confirmed via ${sweep.method}` : `WAIT: ${sweepRes.waitReason}`,
  };

  // Filter 4: M15 BOS + FVG
  const m15Check = bias !== 'NEUTRAL' ? detectM15BosAndFvg(m15, bias, currentPrice) : { bosConfirmed: false, fvg: null, waitReason: 'H4 trend is neutral' };
  const filter4Passed = Boolean(m15Check.bosConfirmed && m15Check.fvg);
  const filter4Status = filter4Passed ? 'STRICT PASS' : m15Check.bosConfirmed ? 'ADAPTIVE PASS' : 'WAIT';

  const filter4: FilterResult = {
    id: 4,
    name: 'M15 BOS + FVG Entry',
    passed: filter4Passed,
    summary: filter4Passed
      ? `FVG Mid @ ${m15Check.fvg!.midpoint.toFixed(spec.decimals)}`
      : m15Check.waitReason,
    detail: filter4Passed
      ? `BOS confirmed + Fair Value Gap active`
      : `WAIT: ${m15Check.waitReason}`,
  };

  // Filter 5: Session, News & Risk Management
  const marketHours = getMarketHoursState(nowMs);
  const newsGuard = evaluateNewsGuard(nowMs);
  const usdBias = bias === 'NEUTRAL' ? null : getUsdBias(bias);
  const lockActive = Boolean(usdBias && usdLock?.[usdBias]?.locked && usdLock[usdBias].pair !== pair);
  const capReached = Boolean(dailyRisk && (dailyRisk.halted || dailyRisk.signalsToday >= dailyRisk.maxSignalsPerDay));

  let blockedReason: string | null = null;
  if (!marketHours.isOpen) blockedReason = marketHours.reason;
  else if (newsGuard.inBlackout) blockedReason = `USD News Blackout: ${newsGuard.activeEvent?.title}`;
  else if (newsGuard.cancelPendingWindow) blockedReason = 'Pre-News 15m Guard Active';
  else if (capReached) {
    blockedReason = dailyRisk?.halted ? 'Daily Halt: 2 SL hits reached' : 'Daily Cap: Max 2 signals/day reached';
  } else if (lockActive && usdBias) {
    blockedReason = `USD Correlation Lock (${usdBias} active on ${usdLock![usdBias].pair})`;
  }

  const filter5Passed = !blockedReason;
  const filter5Status = filter5Passed ? 'STRICT PASS' : 'FAIL';

  const filter5: FilterResult = {
    id: 5,
    name: 'Session, News & Risk Gate',
    passed: filter5Passed,
    summary: blockedReason ? `FAIL: ${blockedReason}` : `${marketHours.session.replace(/_/g, ' ')} Clear`,
    detail: blockedReason || `${marketHours.gmtTimeFormatted} · News Clear · Daily Caps & USD Lock OK`,
  };

  const filters = [filter1, filter2, filter3, filter4, filter5];
  const allPassed = filters.every((f) => f.passed);

  let proposedSetup: PairEvaluation['proposedSetup'] = null;
  if (bias !== 'NEUTRAL' && ob && m15Check.fvg) {
    let entryRaw = m15Check.fvg.midpoint;
    if (bias === 'BUY' && entryRaw > currentPrice) {
      entryRaw = currentPrice;
    } else if (bias === 'SELL' && entryRaw < currentPrice) {
      entryRaw = currentPrice;
    }
    const entryPrice = roundPrice(pair, entryRaw);
    const slBuffer = roundPrice(pair, Math.max(0.5 * m15Atr, spec.minStopBuffer));
    const anchor =
      bias === 'BUY'
        ? Math.min(ob.low, sweep?.sweepExtreme ?? ob.low)
        : Math.max(ob.high, sweep?.sweepExtreme ?? ob.high);

    const stopLoss = roundPrice(pair, bias === 'BUY' ? anchor - slBuffer : anchor + slBuffer);
    const riskDistance = roundPrice(pair, Math.abs(entryPrice - stopLoss));

    if (riskDistance > spec.pipSize) {
      const tp1 = roundPrice(pair, bias === 'BUY' ? entryPrice + 1.5 * riskDistance : entryPrice - 1.5 * riskDistance);
      const tp2 = roundPrice(pair, bias === 'BUY' ? entryPrice + 3.0 * riskDistance : entryPrice - 3.0 * riskDistance);
      proposedSetup = {
        direction: bias,
        entryPrice,
        stopLoss,
        tp1,
        tp2,
        riskDistance,
        slBuffer,
      };
    }
  }

  const annotations: ChartAnnotations = {
    ema50H4: ema50 ? roundPrice(pair, ema50) : null,
    ema200H4: ema200 ? roundPrice(pair, ema200) : null,
    h1Atr: roundPrice(pair, h1Atr),
    m15Atr: roundPrice(pair, m15Atr),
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
    fvg: m15Check.fvg
      ? {
          top: roundPrice(pair, m15Check.fvg.top),
          bottom: roundPrice(pair, m15Check.fvg.bottom),
          midpoint: roundPrice(pair, m15Check.fvg.midpoint),
          direction: m15Check.fvg.direction,
          timestampMs: m15Check.fvg.timestampMs,
        }
      : null,
  };

  return {
    pair,
    filters,
    allPassed,
    bias,
    usdBias,
    annotations,
    proposedSetup,
    blockedReason,
    evaluatedAt: nowMs,
  };
}
