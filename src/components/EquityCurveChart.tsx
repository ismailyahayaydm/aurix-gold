import React from 'react';

interface EquityPoint {
  index: number;
  timestamp: number;
  cumulativeR: number;
  label?: string;
}

interface EquityCurveChartProps {
  points: EquityPoint[];
  emptyMessage: string;
}

export const EquityCurveChart: React.FC<EquityCurveChartProps> = ({ points, emptyMessage }) => {
  if (!points.length) {
    return (
      <div className="h-52 flex items-center justify-center rounded-lg border border-dashed border-stone-300 dark:border-slate-700 text-sm text-slate-500 dark:text-slate-400 px-4 text-center">
        {emptyMessage}
      </div>
    );
  }

  const width = 820;
  const height = 220;
  const padL = 48;
  const padR = 20;
  const padT = 18;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const series = [{ index: 0, timestamp: points[0].timestamp, cumulativeR: 0 }, ...points];
  const values = series.map((p) => p.cumulativeR);
  const minR = Math.min(0, ...values);
  const maxR = Math.max(0.5, ...values);
  const span = Math.max(1, maxR - minR);

  const toX = (i: number) => padL + (i / Math.max(1, series.length - 1)) * plotW;
  const toY = (r: number) => padT + plotH - ((r - minR) / span) * plotH;

  const linePath = series.map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(p.cumulativeR).toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${toX(series.length - 1).toFixed(1)} ${toY(0).toFixed(1)} L ${toX(0).toFixed(1)} ${toY(0).toFixed(1)} Z`;

  const lastR = series[series.length - 1].cumulativeR;
  const strokeColor = lastR >= 0 ? '#16A34A' : '#DC2626';

  return (
    <div className="w-full overflow-hidden">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto" role="img" aria-label="Cumulative R-Multiple Equity Curve">
        <line
          x1={padL}
          x2={width - padR}
          y1={toY(0)}
          y2={toY(0)}
          stroke="currentColor"
          className="text-stone-300 dark:text-slate-700"
          strokeDasharray="4 4"
        />
        <text x={8} y={toY(0) + 4} fontSize="10" className="fill-slate-500 dark:fill-slate-400 font-mono">
          0.0R
        </text>
        <text x={8} y={padT + 8} fontSize="10" className="fill-slate-500 dark:fill-slate-400 font-mono">
          {maxR.toFixed(1)}R
        </text>
        <text x={8} y={height - padB} fontSize="10" className="fill-slate-500 dark:fill-slate-400 font-mono">
          {minR.toFixed(1)}R
        </text>

        <path d={areaPath} fill={lastR >= 0 ? 'rgba(22,163,74,0.14)' : 'rgba(220,38,38,0.14)'} />
        <path d={linePath} fill="none" stroke={strokeColor} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />

        {series.map((p, i) => (
          <circle
            key={i}
            cx={toX(i)}
            cy={toY(p.cumulativeR)}
            r={i === series.length - 1 ? 4 : 2.5}
            fill={strokeColor}
          />
        ))}
      </svg>
    </div>
  );
};
