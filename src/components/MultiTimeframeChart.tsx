import React, { useMemo, useState } from 'react';
import { formatPrice } from '../../lib/aurix/instruments';
import type {
  ChartAnnotations,
  LiveQuote,
  MetalPair,
  OhlcBar,
  Timeframe,
  TradingSignal,
} from '../../lib/aurix/types';

interface MultiTimeframeChartProps {
  pair: MetalPair;
  timeframe: Timeframe;
  onTimeframeChange: (tf: Timeframe) => void;
  candles: Record<Timeframe, OhlcBar[]>;
  annotations: ChartAnnotations;
  quote: LiveQuote;
  activeSignal?: TradingSignal | null;
}

export const MultiTimeframeChart: React.FC<MultiTimeframeChartProps> = ({
  pair,
  timeframe,
  onTimeframeChange,
  candles,
  annotations,
  quote,
  activeSignal,
}) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const bars = useMemo(() => {
    const raw = candles[timeframe] || [];
    const sliced = raw.slice(-72);
    if (!sliced.length) return [];
    // Ensure rightmost forming candle tracks live mid price cleanly
    const out = sliced.slice();
    const last = out[out.length - 1];
    out[out.length - 1] = {
      ...last,
      h: Math.max(last.h, quote.mid),
      l: Math.min(last.l, quote.mid),
      c: quote.mid,
    };
    return out;
  }, [candles, quote.mid, timeframe]);

  const width = 920;
  const height = 360;
  const padLeft = 16;
  const padRight = 76;
  const padTop = 20;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const { minP, maxP } = useMemo(() => {
    if (!bars.length) return { minP: 0, maxP: 1 };
    let lo = Infinity;
    let hi = -Infinity;
    for (const b of bars) {
      if (b.l < lo) lo = b.l;
      if (b.h > hi) hi = b.h;
    }
    if (annotations.orderBlock) {
      lo = Math.min(lo, annotations.orderBlock.low);
      hi = Math.max(hi, annotations.orderBlock.high);
    }
    if (annotations.fvg) {
      lo = Math.min(lo, annotations.fvg.bottom);
      hi = Math.max(hi, annotations.fvg.top);
    }
    if (activeSignal) {
      lo = Math.min(lo, activeSignal.stopLoss, activeSignal.tp2);
      hi = Math.max(hi, activeSignal.stopLoss, activeSignal.tp2);
    }
    const span = Math.max(hi - lo, 0.001);
    return { minP: lo - span * 0.08, maxP: hi + span * 0.08 };
  }, [activeSignal, annotations.fvg, annotations.orderBlock, bars]);

  const priceToY = (price: number) => {
    const ratio = (price - minP) / Math.max(1e-9, maxP - minP);
    return padTop + plotH - ratio * plotH;
  };

  const stepX = bars.length > 0 ? plotW / bars.length : plotW;
  const candleW = Math.max(3, Math.min(10, stepX * 0.65));

  const gridLevels = useMemo(() => {
    const levels: number[] = [];
    for (let i = 0; i <= 4; i++) {
      levels.push(minP + ((maxP - minP) * i) / 4);
    }
    return levels;
  }, [maxP, minP]);

  const hoveredBar = hoverIdx !== null && bars[hoverIdx] ? bars[hoverIdx] : bars[bars.length - 1];

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!bars.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const xSvg = ((e.clientX - rect.left) / rect.width) * width;
    const idx = Math.floor((xSvg - padLeft) / stepX);
    if (idx >= 0 && idx < bars.length) {
      setHoverIdx(idx);
    } else {
      setHoverIdx(null);
    }
  };

  return (
    <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {pair} Multi-Timeframe Structure
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {timeframe} Live Candles · H1 OB · {annotations.fvg ? `${annotations.fvg.timeframe} FVG` : 'M5/M15 FVG'} · H4 EMA 50/200
            </span>
          </div>
          {hoveredBar && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
              <span>{new Date(hoveredBar.t).toUTCString().slice(5, 22)} GMT</span>
              <span>O {formatPrice(pair, hoveredBar.o)}</span>
              <span>H {formatPrice(pair, hoveredBar.h)}</span>
              <span>L {formatPrice(pair, hoveredBar.l)}</span>
              <span className={hoveredBar.c >= hoveredBar.o ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                C {formatPrice(pair, hoveredBar.c)}
              </span>
            </div>
          )}
        </div>

        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-stone-100 dark:bg-slate-800/90 border border-stone-200 dark:border-slate-700/60">
          {(['M5', 'M15', 'H1', 'H4'] as Timeframe[]).map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => onTimeframeChange(tf)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                timeframe === tf
                  ? 'bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {tf}
            </button>
          ))}
        </div>
      </div>

      {bars.length === 0 ? (
        <div className="h-[320px] flex items-center justify-center text-sm text-slate-500 dark:text-slate-400">
          Loading {pair} {timeframe} market bars...
        </div>
      ) : (
        <div className="w-full overflow-hidden">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto select-none"
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoverIdx(null)}
            role="img"
            aria-label={`${pair} ${timeframe} candlestick chart with SMC order block and fair value gap overlays`}
          >
            {/* Horizontal grid & price axis */}
            {gridLevels.map((lvl, idx) => {
              const y = priceToY(lvl);
              return (
                <g key={idx}>
                  <line
                    x1={padLeft}
                    x2={width - padRight}
                    y1={y}
                    y2={y}
                    stroke="currentColor"
                    className="text-stone-200 dark:text-slate-800"
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                  <text
                    x={width - padRight + 8}
                    y={y + 4}
                    fontSize="10"
                    className="fill-slate-500 dark:fill-slate-400 font-mono"
                  >
                    {formatPrice(pair, lvl)}
                  </text>
                </g>
              );
            })}

            {/* H4 EMA 50 & EMA 200 Reference Lines */}
            {annotations.ema50H4 !== null && annotations.ema50H4 >= minP && annotations.ema50H4 <= maxP && (
              <g>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={priceToY(annotations.ema50H4)}
                  y2={priceToY(annotations.ema50H4)}
                  stroke="#F59E0B"
                  strokeWidth="1.2"
                  strokeDasharray="6 4"
                  opacity="0.75"
                />
                <text
                  x={padLeft + 6}
                  y={priceToY(annotations.ema50H4) - 4}
                  fontSize="10"
                  fill="#F59E0B"
                  className="font-mono"
                >
                  H4 EMA50 {formatPrice(pair, annotations.ema50H4)}
                </text>
              </g>
            )}

            {annotations.ema200H4 !== null && annotations.ema200H4 >= minP && annotations.ema200H4 <= maxP && (
              <g>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={priceToY(annotations.ema200H4)}
                  y2={priceToY(annotations.ema200H4)}
                  stroke="#64748B"
                  strokeWidth="1.2"
                  strokeDasharray="4 4"
                  opacity="0.8"
                />
                <text
                  x={padLeft + 6}
                  y={priceToY(annotations.ema200H4) + 12}
                  fontSize="10"
                  fill="#94A3B8"
                  className="font-mono"
                >
                  H4 EMA200 {formatPrice(pair, annotations.ema200H4)}
                </text>
              </g>
            )}

            {/* H1 Order Block Zone */}
            {annotations.orderBlock && (
              <g>
                <rect
                  x={padLeft}
                  y={priceToY(annotations.orderBlock.high)}
                  width={plotW}
                  height={Math.max(4, priceToY(annotations.orderBlock.low) - priceToY(annotations.orderBlock.high))}
                  fill={annotations.orderBlock.direction === 'BUY' ? 'rgba(16, 185, 129, 0.14)' : 'rgba(244, 63, 94, 0.14)'}
                  stroke={annotations.orderBlock.direction === 'BUY' ? 'rgba(16, 185, 129, 0.45)' : 'rgba(244, 63, 94, 0.45)'}
                  strokeWidth="1"
                />
                <text
                  x={width - padRight - 140}
                  y={priceToY(annotations.orderBlock.high) + 11}
                  fontSize="9.5"
                  fill={annotations.orderBlock.direction === 'BUY' ? '#10B981' : '#F43F5E'}
                  className="font-mono"
                >
                  H1 OB ({annotations.orderBlock.direction})
                </text>
              </g>
            )}

            {/* M15 Fair Value Gap Zone */}
            {annotations.fvg && (
              <g>
                <rect
                  x={padLeft + plotW * 0.45}
                  y={priceToY(annotations.fvg.top)}
                  width={plotW * 0.55}
                  height={Math.max(3, priceToY(annotations.fvg.bottom) - priceToY(annotations.fvg.top))}
                  fill="rgba(245, 158, 11, 0.15)"
                  stroke="rgba(245, 158, 11, 0.5)"
                  strokeDasharray="3 2"
                  strokeWidth="1"
                />
                <line
                  x1={padLeft + plotW * 0.45}
                  x2={width - padRight}
                  y1={priceToY(annotations.fvg.midpoint)}
                  y2={priceToY(annotations.fvg.midpoint)}
                  stroke="#F59E0B"
                  strokeWidth="1"
                  strokeDasharray="2 2"
                />
                <text
                  x={padLeft + plotW * 0.46}
                  y={priceToY(annotations.fvg.top) - 3}
                  fontSize="9.5"
                  fill="#F59E0B"
                  className="font-mono"
                >
                  {annotations.fvg.timeframe} FVG Mid {formatPrice(pair, annotations.fvg.midpoint)}
                </text>
              </g>
            )}

            {/* Active Signal Entry / SL / TP1 / TP2 */}
            {activeSignal && (
              <g>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={priceToY(activeSignal.entryPrice)}
                  y2={priceToY(activeSignal.entryPrice)}
                  stroke="#38BDF8"
                  strokeWidth="1.25"
                />
                <text
                  x={padLeft + 6}
                  y={priceToY(activeSignal.entryPrice) - 3}
                  fontSize="9.5"
                  fill="#38BDF8"
                  className="font-mono"
                >
                  ENTRY {formatPrice(pair, activeSignal.entryPrice)}
                </text>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={priceToY(activeSignal.stopLoss)}
                  y2={priceToY(activeSignal.stopLoss)}
                  stroke={activeSignal.movedToBreakeven ? '#10B981' : '#EF4444'}
                  strokeWidth="1.25"
                  strokeDasharray="4 2"
                />
                <text
                  x={padLeft + 6}
                  y={priceToY(activeSignal.stopLoss) - 3}
                  fontSize="9.5"
                  fill={activeSignal.movedToBreakeven ? '#10B981' : '#EF4444'}
                  className="font-mono"
                >
                  {activeSignal.movedToBreakeven ? 'SL (BE)' : 'SL'} {formatPrice(pair, activeSignal.stopLoss)}
                </text>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={priceToY(activeSignal.tp1)}
                  y2={priceToY(activeSignal.tp1)}
                  stroke="#10B981"
                  strokeWidth="1.25"
                  strokeDasharray="4 2"
                />
                <text
                  x={padLeft + 6}
                  y={priceToY(activeSignal.tp1) - 3}
                  fontSize="9.5"
                  fill="#10B981"
                  className="font-mono"
                >
                  {activeSignal.status === 'TP1_HIT' ? 'TP1 HIT' : 'TP1'} {formatPrice(pair, activeSignal.tp1)}
                </text>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={priceToY(activeSignal.tp2)}
                  y2={priceToY(activeSignal.tp2)}
                  stroke="#22C55E"
                  strokeWidth="1.5"
                />
                <text
                  x={padLeft + 6}
                  y={priceToY(activeSignal.tp2) - 3}
                  fontSize="9.5"
                  fill="#22C55E"
                  className="font-mono"
                >
                  TP2 {formatPrice(pair, activeSignal.tp2)}
                </text>
              </g>
            )}

            {/* Candlesticks */}
            {bars.map((b, i) => {
              const cx = padLeft + i * stepX + stepX / 2;
              const yOpen = priceToY(b.o);
              const yClose = priceToY(b.c);
              const yHigh = priceToY(b.h);
              const yLow = priceToY(b.l);
              const bullish = b.c >= b.o;
              const color = bullish ? '#16A34A' : '#DC2626';
              const bodyTop = Math.min(yOpen, yClose);
              const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
              const isLast = i === bars.length - 1;

              return (
                <g key={b.t + '_' + i}>
                  <line x1={cx} x2={cx} y1={yHigh} y2={yLow} stroke={color} strokeWidth="1.2" />
                  <rect
                    x={cx - candleW / 2}
                    y={bodyTop}
                    width={candleW}
                    height={bodyH}
                    fill={color}
                    opacity={isLast ? 1 : 0.9}
                    rx="0.75"
                  />
                </g>
              );
            })}

            {/* Live Mid Price Marker */}
            <g>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={priceToY(quote.mid)}
                y2={priceToY(quote.mid)}
                stroke="#F59E0B"
                strokeWidth="1"
                strokeDasharray="2 3"
              />
              <rect
                x={width - padRight + 2}
                y={priceToY(quote.mid) - 9}
                width={70}
                height={18}
                rx="4"
                fill="#D97706"
              />
              <text
                x={width - padRight + 8}
                y={priceToY(quote.mid) + 3.5}
                fontSize="10"
                fontWeight="600"
                fill="#FFFFFF"
                className="font-mono"
              >
                {formatPrice(pair, quote.mid)}
              </text>
            </g>

            {/* Hover Crosshair */}
            {hoverIdx !== null && bars[hoverIdx] && (
              <line
                x1={padLeft + hoverIdx * stepX + stepX / 2}
                x2={padLeft + hoverIdx * stepX + stepX / 2}
                y1={padTop}
                y2={height - padBottom}
                stroke="currentColor"
                className="text-slate-400 dark:text-slate-500"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
            )}
          </svg>
        </div>
      )}

      {/* Compact Legend */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-2 border-t border-stone-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
        <span>H1 ATR: <strong className="font-mono text-slate-900 dark:text-slate-100">{formatPrice(pair, annotations.h1Atr)}</strong></span>
        <span>M15 ATR: <strong className="font-mono text-slate-900 dark:text-slate-100">{formatPrice(pair, annotations.m15Atr)}</strong></span>
        <span>M5 ATR: <strong className="font-mono text-slate-900 dark:text-slate-100">{formatPrice(pair, annotations.m5Atr)}</strong></span>
        {annotations.orderBlock && (
          <span>
            H1 OB: <strong className="font-mono text-slate-900 dark:text-slate-100">
              {formatPrice(pair, annotations.orderBlock.low)}–{formatPrice(pair, annotations.orderBlock.high)}
            </strong>
          </span>
        )}
        {annotations.fvg && (
          <span>
            {annotations.fvg.timeframe} FVG Mid: <strong className="font-mono text-amber-600 dark:text-amber-400">
              {formatPrice(pair, annotations.fvg.midpoint)}
            </strong>
          </span>
        )}
      </div>
    </section>
  );
};
