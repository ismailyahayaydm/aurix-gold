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

interface DetectedOb {
  high: number;
  low: number;
  direction: SignalDirection;
  touches: number;
  impulseRatio: number;
  timestampMs: number;
  index: number;
}

function detectFreshH1OrderBlock(h1: OhlcBar[], bias: SignalDirection, h1Atr: number): DetectedOb | null {
  if (h1.length < 20 || h1Atr <= 0) return null;
  const start = Math.max(2, h1.length - 48);

  // Scan most recent valid unmitigated Order Block first
  for (let i = h1.length - 2; i >= start; i--) {
    const impulse = h1[i];
    const obCandle = h1[i - 1];
    const range = impulse.h - impulse.l;
    const body = Math.abs(impulse.c - impulse.o);
    const impulseRatio = Math.max(range, body) / h1Atr;

    if (impulseRatio <= 1.5) continue;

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
      if (!invalidated && touches <= 1) {
        return {
          high: obHigh,
          low: obLow,
          direction: 'BUY',
          touches,
          impulseRatio: Number(impulseRatio.toFixed(2)),
          timestampMs: obCandle.t,
          index: i - 1,
        };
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
      if (!invalidated && touches <= 1) {
        return {
          high: obHigh,
          low: obLow,
          direction: 'SELL',
          touches,
          impulseRatio: Number(impulseRatio.toFixed(2)),
          timestampMs: obCandle.t,
          index: i - 1,
        };
      }
    }
  }
  return null;
}

function detectLiquiditySweep(
  m15: OhlcBar[],
  h1: OhlcBar[],
  bias: SignalDirection,
  ob: DetectedOb | null,
): { sweptLevel: number; direction: SignalDirection; timestampMs: number; sweepExtreme: number } | null {
  const source = m15.length >= 25 ? m15 : h1;
  if (source.length < 20) return null;

  // Identify 3-bar fractal lows/highs in the lookback window before the last 8 bars
  const fractals: { price: number; idx: number; kind: 'HIGH' | 'LOW' }[] = [];
  const lookbackStart = Math.max(2, source.length - 55);
  const lookbackEnd = source.length - 5;

  for (let i = lookbackStart; i < lookbackEnd; i++) {
    if (source[i].l < source[i - 1].l && source[i].l < source[i + 1].l) {
      fractals.push({ price: source[i].l, idx: i, kind: 'LOW' });
    }
    if (source[i].h > source[i - 1].h && source[i].h > source[i + 1].h) {
      fractals.push({ price: source[i].h, idx: i, kind: 'HIGH' });
    }
  }

  const recentBars = source.slice(-10);
  if (bias === 'BUY') {
    const lowFractals = fractals.filter((f) => f.kind === 'LOW');
    for (let r = recentBars.length - 1; r >= 0; r--) {
      const bar = recentBars[r];
      const range = Math.max(1e-9, bar.h - bar.l);
      const lowerWick = Math.min(bar.o, bar.c) - bar.l;
      if (lowerWick / range < 0.35) continue;

      const nearOb = !ob || (bar.l <= ob.high * 1.0025 && bar.c >= ob.low * 0.998);
      const swept = lowFractals.find((f) => bar.l < f.price && bar.c > f.price);
      if (nearOb && swept) {
        return { sweptLevel: swept.price, direction: 'BUY', timestampMs: bar.t, sweepExtreme: bar.l };
      }
    }
  } else {
    const highFractals = fractals.filter((f) => f.kind === 'HIGH');
    for (let r = recentBars.length - 1; r >= 0; r--) {
      const bar = recentBars[r];
      const range = Math.max(1e-9, bar.h - bar.l);
      const upperWick = bar.h - Math.max(bar.o, bar.c);
      if (upperWick / range < 0.35) continue;

      const nearOb = !ob || (bar.h >= ob.low * 0.9975 && bar.c <= ob.high * 1.002);
      const swept = highFractals.find((f) => bar.h > f.price && bar.c < f.price);
      if (nearOb && swept) {
        return { sweptLevel: swept.price, direction: 'SELL', timestampMs: bar.t, sweepExtreme: bar.h };
      }
    }
  }
  return null;
}

function detectM15BosAndFvg(
  m15: OhlcBar[],
  bias: SignalDirection,
): {
  bosConfirmed: boolean;
  fvg: { top: number; bottom: number; midpoint: number; direction: SignalDirection; timestampMs: number } | null;
} {
  if (m15.length < 24) return { bosConfirmed: false, fvg: null };

  const recent = m15.slice(-24);
  const priorSlice = recent.slice(0, -4);
  const lastSlice = recent.slice(-8);

  const priorSwingHigh = Math.max(...priorSlice.map((b) => b.h));
  const priorSwingLow = Math.min(...priorSlice.map((b) => b.l));

  const bosConfirmed =
    bias === 'BUY'
      ? lastSlice.some((b) => b.c > priorSwingHigh)
      : lastSlice.some((b) => b.c < priorSwingLow);

  // Scan most recent 3-candle FVG in M15
  let fvg: { top: number; bottom: number; midpoint: number; direction: SignalDirection; timestampMs: number } | null =
    null;
  for (let i = m15.length - 1; i >= Math.max(2, m15.length - 14); i--) {
    const c0 = m15[i - 2];
    const c2 = m15[i];
    if (bias === 'BUY' && c0.h < c2.l) {
      fvg = {
        top: c2.l,
        bottom: c0.h,
        midpoint: (c2.l + c0.h) / 2,
        direction: 'BUY',
        timestampMs: m15[i - 1].t,
      };
      break;
    }
    if (bias === 'SELL' && c0.l > c2.h) {
      fvg = {
        top: c0.l,
        bottom: c2.h,
        midpoint: (c0.l + c2.h) / 2,
        direction: 'SELL',
        timestampMs: m15[i - 1].t,
      };
      break;
    }
  }

  return { bosConfirmed, fvg };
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

  // Filter 1: H4 Trend Structure (EMA 50 & EMA 200 alignment)
  let bias: SignalDirection | 'NEUTRAL' = 'NEUTRAL';
  if (ema50 !== null && ema200 !== null && lastH4Close > 0) {
    if (lastH4Close > ema50 && lastH4Close > ema200 && ema50 >= ema200) {
      bias = 'BUY';
    } else if (lastH4Close < ema50 && lastH4Close < ema200 && ema50 <= ema200) {
      bias = 'SELL';
    }
  }

  const filter1: FilterResult = {
    id: 1,
    name: 'H4 Trend Structure',
    passed: bias !== 'NEUTRAL',
    bias,
    summary: bias === 'NEUTRAL' ? 'Neutral / Range-Bound' : `${bias} Institutional Bias`,
    detail:
      ema50 && ema200
        ? `H4 Close ${lastH4Close.toFixed(spec.decimals)} vs EMA50 ${ema50.toFixed(spec.decimals)} / EMA200 ${ema200.toFixed(spec.decimals)}`
        : 'Insufficient H4 bars for EMA 50/200',
  };

  const h1Atr = computeAtr(h1, 14);
  const m15Atr = computeAtr(m15, 14);

  // Filter 2: Fresh, unmitigated H1 Order Block (> 1.5x H1 ATR impulse, <= 1 touch)
  const ob = bias !== 'NEUTRAL' ? detectFreshH1OrderBlock(h1, bias, h1Atr) : null;
  const filter2: FilterResult = {
    id: 2,
    name: 'H1 Order Block',
    passed: Boolean(ob),
    summary: ob ? `Fresh OB (${ob.impulseRatio}x ATR, ${ob.touches} touch)` : 'No Unmitigated H1 OB',
    detail: ob
      ? `Zone ${ob.low.toFixed(spec.decimals)} – ${ob.high.toFixed(spec.decimals)}`
      : `Requires >1.5x H1 ATR (${h1Atr.toFixed(spec.decimals)}) impulse & <=1 touch`,
  };

  // Filter 3: Fractal Liquidity Sweep + Wick Rejection into H1 Order Block
  const sweep = bias !== 'NEUTRAL' ? detectLiquiditySweep(m15, h1, bias, ob) : null;
  const filter3: FilterResult = {
    id: 3,
    name: 'Liquidity Sweep & Wick',
    passed: Boolean(sweep),
    summary: sweep ? `Swept @ ${sweep.sweptLevel.toFixed(spec.decimals)}` : 'Awaiting Fractal Sweep',
    detail: sweep
      ? `Rejection wick confirmed into H1 Order Block`
      : 'Requires stop-run beyond fractal swing + >=35% rejection wick',
  };

  // Filter 4: M15 Break of Structure (BOS) + FVG midpoint entry
  const m15Check = bias !== 'NEUTRAL' ? detectM15BosAndFvg(m15, bias) : { bosConfirmed: false, fvg: null };
  const filter4Passed = Boolean(m15Check.bosConfirmed && m15Check.fvg);
  const filter4: FilterResult = {
    id: 4,
    name: 'M15 BOS + FVG Entry',
    passed: filter4Passed,
    summary: filter4Passed
      ? `FVG Mid @ ${m15Check.fvg!.midpoint.toFixed(spec.decimals)}`
      : m15Check.bosConfirmed
        ? 'BOS Confirmed, No FVG'
        : 'Awaiting M15 BOS + FVG',
    detail: m15Check.fvg
      ? `Imbalance ${m15Check.fvg.bottom.toFixed(spec.decimals)} – ${m15Check.fvg.top.toFixed(spec.decimals)}`
      : 'Requires M15 Break of Structure + 3-bar Fair Value Gap',
  };

  // Filter 5: Market Hours (06:00-22:00 GMT Mon-Fri), USD News Blackout, Daily Caps & USD Lock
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

  const filter5: FilterResult = {
    id: 5,
    name: 'Session, News & Risk Gate',
    passed: !blockedReason,
    summary: blockedReason ? 'Gate Blocked' : `${marketHours.session.replace(/_/g, ' ')} Clear`,
    detail: blockedReason || `${marketHours.gmtTimeFormatted} · News Clear · Daily Caps & USD Lock OK`,
  };

  const filters = [filter1, filter2, filter3, filter4, filter5];
  const allPassed = filters.every((f) => f.passed);

  let proposedSetup: PairEvaluation['proposedSetup'] = null;
  if (bias !== 'NEUTRAL' && ob && m15Check.fvg) {
    const entryPrice = roundPrice(pair, m15Check.fvg.midpoint);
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
