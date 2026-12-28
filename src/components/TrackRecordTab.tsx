import React from 'react';
import { CalendarClock, ShieldAlert } from 'lucide-react';
import { formatPrice, pointsToPips } from '../../lib/aurix/instruments';
import type { DashboardSnapshot } from '../../lib/aurix/types';
import { EquityCurveChart } from './EquityCurveChart';

interface TrackRecordTabProps {
  snapshot: DashboardSnapshot;
}

export const TrackRecordTab: React.FC<TrackRecordTabProps> = ({ snapshot }) => {
  const { trackRecord, signals, newsGuard } = snapshot;

  const kpis = [
    { label: 'Win Rate', value: `${trackRecord.winRatePct}%` },
    { label: 'Total Points / Pips', value: `${trackRecord.totalPoints >= 0 ? '+' : ''}${trackRecord.totalPoints} (${trackRecord.totalPips} pips)` },
    { label: 'Avg R:R', value: `${trackRecord.avgRR >= 0 ? '+' : ''}${trackRecord.avgRR}R` },
    { label: 'Profit Factor', value: trackRecord.profitFactor.toFixed(2) },
    { label: 'Wins / Losses', value: `${trackRecord.wins}W / ${trackRecord.losses}L` },
    { label: 'Expired Pending', value: String(trackRecord.expiredPending) },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">Live Track Record</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Verified ledger of live XAU/USD and XAG/USD signals issued by the 5-filter engine (starts at 0 trades).
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
          Closed: {trackRecord.totalTrades} · Active: {trackRecord.activeOrPendingCount}
          {(trackRecord.tp1HitCount ?? 0) > 0 ? ` · TP1 Hit (Tracing TP2): ${trackRecord.tp1HitCount}` : ''}
        </span>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {kpis.map((k) => (
          <div
            key={k.label}
            className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-1"
          >
            <p className="text-xs text-slate-500 dark:text-slate-400">{k.label}</p>
            <p className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 truncate">
              {k.value}
            </p>
          </div>
        ))}
      </div>

      {/* Equity Curve */}
      <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Live Equity Curve (R-Multiple)</h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">Auto-logged live executions only</span>
        </div>
        <EquityCurveChart
          points={trackRecord.equityCurve}
          emptyMessage="0 live trades recorded yet. As real XAU/USD or XAG/USD setups trigger and settle, the verified equity curve populates automatically."
        />
      </section>

      {/* Live Signals Ledger */}
      <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-200 dark:border-slate-800 flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Live Signal Ledger</h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">{signals.length} total records</span>
        </div>

        {signals.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No live signals have been logged yet. Use the Signals tab or run a 1-minute tick check when all 5 gates align.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-stone-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4 font-medium">Pair</th>
                  <th className="py-3 px-4 font-medium">TF / Tier</th>
                  <th className="py-3 px-4 font-medium">Side</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium text-right">Entry</th>
                  <th className="py-3 px-4 font-medium text-right">SL</th>
                  <th className="py-3 px-4 font-medium text-right">TP1 / TP2</th>
                  <th className="py-3 px-4 font-medium text-right">Outcome</th>
                  <th className="py-3 px-4 font-medium text-right">Time (GMT)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200 dark:divide-slate-800 font-mono tabular-nums">
                {signals.map((s) => (
                  <tr key={s.id} className="hover:bg-stone-50 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4 font-sans font-semibold text-slate-900 dark:text-slate-100">{s.pair}</td>
                    <td className="py-3 px-4 font-mono text-amber-600 dark:text-amber-400 whitespace-nowrap">
                      {s.entryTimeframe || s.timeframe} · {s.signalTier === 'TIER_B_CONTINUATION' ? 'B' : 'A'}
                    </td>
                    <td className={`py-3 px-4 font-semibold ${s.direction === 'BUY' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                      {s.direction}
                    </td>
                    <td className="py-3 px-4 font-sans text-slate-700 dark:text-slate-300">
                      <div
                        className={`font-semibold whitespace-nowrap ${
                          s.status === 'TP2_HIT' || s.status === 'TP1_HIT' || (s.status === 'SETTLED' && s.rMultiple > 0)
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : s.status === 'SL_HIT'
                              ? 'text-rose-600 dark:text-rose-400'
                              : s.status === 'ACTIVE'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {s.status === 'TP1_HIT'
                          ? 'TP1 HIT · RUNNER'
                          : s.status === 'SETTLED' && s.movedToBreakeven
                            ? 'TP1 + BE'
                            : s.status.replace('_', ' ')}
                      </div>
                      {(s.closeReason || s.tp1HitAt) && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 max-w-[200px] truncate">
                          {s.closeReason || (s.tp1HitAt ? `TP1 @ ${new Date(s.tp1HitAt).toUTCString().slice(17, 22)} GMT` : '')}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right text-slate-800 dark:text-slate-200">{formatPrice(s.pair, s.entryPrice)}</td>
                    <td className="py-3 px-4 text-right text-slate-600 dark:text-slate-400">{formatPrice(s.pair, s.stopLoss)}</td>
                    <td className="py-3 px-4 text-right text-slate-600 dark:text-slate-400">
                      {formatPrice(s.pair, s.tp1)} / {formatPrice(s.pair, s.tp2)}
                    </td>
                    <td
                      className={`py-3 px-4 text-right font-semibold ${
                        s.rMultiple > 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : s.rMultiple < 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {s.rMultiple >= 0 ? '+' : ''}
                      {s.rMultiple.toFixed(2)}R ({pointsToPips(s.pair, s.outcomePoints)}p)
                    </td>
                    <td className="py-3 px-4 text-right text-slate-500 dark:text-slate-400">
                      {new Date(s.createdAt).toUTCString().slice(5, 22)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* USD News Blackout Schedule */}
      <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-amber-500" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              USD Macro News Blackout Schedule
            </h2>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            ±30m Entry Blackout · 15m Pre-Release Pending Cancel
          </span>
        </div>

        <div className="divide-y divide-stone-200 dark:divide-slate-800">
          {newsGuard.upcomingEvents.map((ev) => (
            <div key={ev.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-sm">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">{ev.title}</span>
                  <span className="text-xs text-slate-500 dark:text-slate-400">· USD {ev.category}</span>
                </div>
                <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {new Date(ev.timestampMs).toUTCString()} · Local: {new Date(ev.timestampMs).toLocaleString()}
                </p>
              </div>
              <div className="text-xs font-medium">
                {ev.inBlackout ? (
                  <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400">
                    <ShieldAlert className="w-3.5 h-3.5" /> Blackout Active (±30m)
                  </span>
                ) : ev.cancelPendingWindow ? (
                  <span className="text-amber-600 dark:text-amber-400">Pre-News Guard (&lt;15m)</span>
                ) : (
                  <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {ev.minutesAway >= 60
                      ? `In ${Math.round(ev.minutesAway / 60)}h`
                      : `In ${ev.minutesAway}m`}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
