import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Play, RotateCw } from 'lucide-react';
import { formatPrice } from '../../lib/aurix/instruments';
import type {
  BacktestMode,
  BacktestResult,
  FeedData,
  FeedStatus,
  MetalPair,
  TradingSessionBucket,
} from '../../lib/aurix/types';
import { EquityCurveChart } from './EquityCurveChart';
import { useFirebase } from './FirebaseProvider';

const BACKTEST_MODES: { id: BacktestMode; shortLabel: string; description: string }[] = [
  {
    id: 'MODE_A_M15_ONLY',
    shortLabel: 'Mode A · M15 Only',
    description: 'Original M15 BOS + FVG confirmation',
  },
  {
    id: 'MODE_B_M5_WITH_M15_CONTEXT',
    shortLabel: 'Mode B · M5 + M15 Context',
    description: 'M5 entry confirmation aligned with M15 trend',
  },
  {
    id: 'MODE_C_M15_WITH_M5_REFINEMENT',
    shortLabel: 'Mode C · M15 + M5 Refine',
    description: 'M15 BOS with tight M5 FVG refinement',
  },
];

const SESSION_LABELS: Record<TradingSessionBucket, string> = {
  LONDON: 'London (07:00–12:00)',
  LONDON_NY_OVERLAP: 'LDN / NY Overlap (12:00–16:00)',
  NEW_YORK: 'New York (16:00–22:00)',
};

export const BacktestTab: React.FC = () => {
  const { user, mirrorFeedToFirestore, hydrateBackendFromFirestore } = useFirebase();
  const [feeds, setFeeds] = useState<FeedStatus[]>([]);
  const [syncedCount, setSyncedCount] = useState(0);
  const [totalFeeds, setTotalFeeds] = useState(8);
  const [syncing, setSyncing] = useState(false);
  const [running, setRunning] = useState(false);
  const [strategyMode, setStrategyMode] = useState<BacktestMode>('MODE_B_M5_WITH_M15_CONTEXT');
  const [statusMessage, setStatusMessage] = useState<string>(
    'Ready to sync 8 historical feeds (XAU/USD & XAG/USD · 4h, 1h, 15min, 5min).'
  );
  const [result, setResult] = useState<BacktestResult | null>(null);
  const abortRef = useRef(false);

  const refreshFeeds = useCallback(async () => {
    try {
      const res = await fetch('/api/backtest/feeds');
      if (!res.ok) return;
      const data = (await res.json()) as {
        feeds: FeedStatus[];
        syncedCount: number;
        totalFeeds?: number;
      };
      setFeeds(data.feeds);
      setSyncedCount(data.syncedCount);
      if (data.totalFeeds) setTotalFeeds(data.totalFeeds);
    } catch {
      // Ignore transient error
    }
  }, []);

  useEffect(() => {
    (async () => {
      await refreshFeeds();
      if (user) {
        const hydrated = await hydrateBackendFromFirestore();
        if (hydrated > 0) await refreshFeeds();
      }
    })();
  }, [hydrateBackendFromFirestore, refreshFeeds, user]);

  useEffect(() => {
    return () => {
      abortRef.current = true;
    };
  }, []);

  const handleSyncAndRun = async (mode: BacktestMode = strategyMode) => {
    if (syncing || running) return;
    abortRef.current = false;
    setSyncing(true);
    setStatusMessage('Checking cached 4H / 1H / M15 / M5 feeds and starting staggered sync...');

    try {
      const initialRes = await fetch('/api/backtest/feeds');
      const initialData = (await initialRes.json()) as {
        feeds: FeedStatus[];
        syncedCount: number;
        totalFeeds?: number;
      };
      const expectedTotal = initialData.totalFeeds ?? (initialData.feeds.length || 8);
      setTotalFeeds(expectedTotal);
      let currentFeeds = initialData.feeds;
      setFeeds(currentFeeds);
      setSyncedCount(initialData.syncedCount);

      const pendingFeeds = currentFeeds.filter((f) => !f.cached || f.barCount < 50);
      for (let i = 0; i < pendingFeeds.length; i++) {
        if (abortRef.current) break;
        const target = pendingFeeds[i];
        setStatusMessage(
          `Syncing ${Math.min(expectedTotal, initialData.syncedCount + i + 1)}/${expectedTotal} feeds (${target.pair} ${target.interval})...`
        );

        const syncRes = await fetch('/api/backtest/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ feedId: target.feedId }),
        });
        if (syncRes.ok) {
          const syncJson = (await syncRes.json()) as {
            syncedFeed: FeedData;
            syncedCount: number;
            totalFeeds?: number;
            feeds: FeedStatus[];
            cooldownRemainingMs: number;
          };
          currentFeeds = syncJson.feeds;
          setFeeds(syncJson.feeds);
          setSyncedCount(syncJson.syncedCount);
          if (syncJson.totalFeeds) setTotalFeeds(syncJson.totalFeeds);

          if (user && syncJson.syncedFeed?.bars?.length) {
            mirrorFeedToFirestore(syncJson.syncedFeed).catch(() => {});
          }

          if (syncJson.cooldownRemainingMs > 0 && i < pendingFeeds.length - 1) {
            setStatusMessage('Respecting TwelveData 10s rate spacing before next feed...');
            await new Promise((r) => setTimeout(r, Math.min(syncJson.cooldownRemainingMs, 10_000)));
          }
        }
      }

      setSyncing(false);
      setRunning(true);
      setStatusMessage('Running 5-filter walk-forward simulation across Mode A, Mode B, and Mode C (M5 & M15)...');

      const btRes = await fetch('/api/backtest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ strategyMode: mode, compareAll: true }),
      });
      if (btRes.ok) {
        const btData = (await btRes.json()) as BacktestResult;
        setResult(btData);
        setStatusMessage(
          `Walk-forward simulation complete for ${btData.summary.label} across ${btData.totalBarsScanned.toLocaleString()} closed M5/M15 bars.`
        );
      } else {
        setStatusMessage('Backtest failed to complete. Click Sync / Run Backtest to resume.');
      }
    } catch {
      setStatusMessage('Sync interrupted. Click Sync / Run Backtest to resume.');
    } finally {
      setSyncing(false);
      setRunning(false);
    }
  };

  const denom = Math.max(1, totalFeeds);
  const progressPct = Math.min(100, Math.round((syncedCount / denom) * 100));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
            Dual-Timeframe Walk-Forward Backtester
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Compare Mode A (M15 Only), Mode B (M5 Entry + M15 Context), and Mode C (M15 BOS + M5 Refinement) on real M5/M15 bars with spread &amp; slippage.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-stone-100 dark:bg-slate-800 border border-stone-200 dark:border-slate-700">
            {BACKTEST_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                title={m.description}
                onClick={() => setStrategyMode(m.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  strategyMode === m.id
                    ? 'bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {m.shortLabel}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => handleSyncAndRun(strategyMode)}
            disabled={syncing || running}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {syncing || running ? <RotateCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            {syncing
              ? `Syncing ${syncedCount}/${totalFeeds} feeds...`
              : running
                ? 'Simulating A/B/C...'
                : 'Sync / Run Backtest'}
          </button>

          <a
            href="/api/backtest/csv"
            download="aurix-gold-backtest.csv"
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-stone-300 dark:border-slate-700 hover:bg-stone-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </a>
        </div>
      </div>

      {/* Staggered 8-Feed Sync Progress Panel */}
      <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
            {syncing
              ? `Syncing ${syncedCount}/${totalFeeds} historical feeds...`
              : `Historical Feeds Cached: ${syncedCount}/${totalFeeds} (H4, H1, M15, M5)`}
          </span>
          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">{progressPct}%</span>
        </div>

        <div className="h-2 w-full rounded-full bg-stone-200 dark:bg-slate-800 overflow-hidden">
          <div
            className="h-full bg-amber-500 transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400">{statusMessage}</p>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
          {feeds.map((f) => (
            <div
              key={f.feedId}
              className="rounded-lg border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-slate-950/60 p-3 space-y-1"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100">{f.pair}</span>
                <span className={f.cached ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-slate-400'}>
                  {f.interval}
                </span>
              </div>
              <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {f.cached ? `${f.barCount} bars · ${f.source}` : 'Not synced'}
              </p>
            </div>
          ))}
        </div>
      </section>

      {result && (
        <>
          {/* Summary KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-3">
            {[
              {
                label: 'Qualified Trades',
                value: String(result.summary.totalTrades),
                sub: `${result.summary.m5Trades} M5 · ${result.summary.m15Trades} M15 · ${result.summary.tierATrades ?? 0}A/${result.summary.tierBTrades ?? 0}B`,
              },
              {
                label: 'Win Rate',
                value: `${result.summary.winRatePct}%`,
                sub: `${result.summary.wins}W / ${result.summary.losses}L / ${result.summary.breakevens}BE`,
              },
              {
                label: 'Expectancy',
                value: `${result.summary.expectancyR >= 0 ? '+' : ''}${result.summary.expectancyR.toFixed(2)}R`,
                sub: `Total ${result.summary.totalR >= 0 ? '+' : ''}${result.summary.totalR}R`,
              },
              {
                label: 'Profit Factor',
                value: result.summary.profitFactor.toFixed(2),
                sub: 'Gross win / loss',
              },
              {
                label: 'Avg R:R',
                value: `${result.summary.avgRR >= 0 ? '+' : ''}${result.summary.avgRR.toFixed(2)}R`,
                sub: `${result.summary.totalPoints.toFixed(1)} pts`,
              },
              {
                label: 'Max Drawdown',
                value: `-${result.summary.maxDrawdownR.toFixed(2)}R`,
                sub: 'Peak-to-trough',
              },
              {
                label: 'False Breakout',
                value: `${result.summary.falseBreakoutRatePct}%`,
                sub: 'SL loss ratio',
              },
            ].map((k) => (
              <div
                key={k.label}
                className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-1"
              >
                <p className="text-xs text-slate-500 dark:text-slate-400">{k.label}</p>
                <p className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {k.value}
                </p>
                <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {k.sub}
                </p>
              </div>
            ))}
          </div>

          {/* Mode A vs Mode B vs Mode C Comparison Table */}
          {result.comparison && (
            <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden">
              <div className="px-5 py-4 border-b border-stone-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Mode A vs Mode B vs Mode C Comparison
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Controlled comparison over the identical historical feed window with spread and slippage enabled
                  </p>
                </div>
                <span className="text-xs font-mono tabular-nums text-amber-600 dark:text-amber-400">
                  Active: {result.summary.label}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-stone-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-3 px-4 font-medium">Mode</th>
                      <th className="py-3 px-4 font-medium text-right">Trades</th>
                      <th className="py-3 px-4 font-medium text-right">M5 / M15</th>
                      <th className="py-3 px-4 font-medium text-right">Win Rate</th>
                      <th className="py-3 px-4 font-medium text-right">Profit Factor</th>
                      <th className="py-3 px-4 font-medium text-right">Expectancy</th>
                      <th className="py-3 px-4 font-medium text-right">Avg R:R</th>
                      <th className="py-3 px-4 font-medium text-right">Max DD</th>
                      <th className="py-3 px-4 font-medium text-right">False BO %</th>
                      <th className="py-3 px-4 font-medium text-right">Net R</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-200 dark:divide-slate-800 font-mono tabular-nums">
                    {BACKTEST_MODES.map((m) => {
                      const row = result.comparison?.[m.id];
                      if (!row) return null;
                      const isCurrent = row.mode === result.strategyMode;
                      return (
                        <tr
                          key={m.id}
                          className={
                            isCurrent
                              ? 'bg-amber-50/70 dark:bg-amber-950/20'
                              : 'hover:bg-stone-50 dark:hover:bg-slate-800/40'
                          }
                        >
                          <td className="py-2.5 px-4 font-sans font-semibold text-slate-900 dark:text-slate-100">
                            {row.label}
                          </td>
                          <td className="py-2.5 px-4 text-right">{row.totalTrades}</td>
                          <td className="py-2.5 px-4 text-right text-slate-600 dark:text-slate-300">
                            {row.m5Trades} / {row.m15Trades}
                          </td>
                          <td className="py-2.5 px-4 text-right">{row.winRatePct}%</td>
                          <td className="py-2.5 px-4 text-right">{row.profitFactor.toFixed(2)}</td>
                          <td className="py-2.5 px-4 text-right">
                            {row.expectancyR >= 0 ? '+' : ''}
                            {row.expectancyR.toFixed(2)}R
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            {row.avgRR >= 0 ? '+' : ''}
                            {row.avgRR.toFixed(2)}R
                          </td>
                          <td className="py-2.5 px-4 text-right text-rose-600 dark:text-rose-400">
                            -{row.maxDrawdownR.toFixed(2)}R
                          </td>
                          <td className="py-2.5 px-4 text-right">{row.falseBreakoutRatePct}%</td>
                          <td
                            className={`py-2.5 px-4 text-right font-semibold ${
                              row.totalR >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {row.totalR >= 0 ? '+' : ''}
                            {row.totalR.toFixed(2)}R
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Out-of-Sample Validation + Session Performance */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Out-of-Sample Walk-Forward Split
                </h2>
                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  Split: {new Date(result.outOfSample.splitTimestamp).toUTCString().slice(5, 22)} GMT
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[
                  { title: 'In-Sample (60%)', data: result.outOfSample.inSample },
                  { title: 'Out-of-Sample (40%)', data: result.outOfSample.outOfSample },
                ].map((block) => (
                  <div
                    key={block.title}
                    className="rounded-lg border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-slate-950/60 p-4 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">{block.title}</span>
                      <span
                        className={`text-xs font-mono tabular-nums font-semibold ${
                          block.data.totalR >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {block.data.totalR >= 0 ? '+' : ''}
                        {block.data.totalR.toFixed(2)}R
                      </span>
                    </div>
                    <div className="text-xs font-mono tabular-nums space-y-1 text-slate-600 dark:text-slate-300">
                      <div className="flex justify-between">
                        <span>Trades (M5 / M15)</span>
                        <span>
                          {block.data.totalTrades} ({block.data.m5Trades}/{block.data.m15Trades})
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>Win Rate</span>
                        <span>{block.data.winRatePct}%</span>
                      </div>
                      <div className="flex justify-between">
                        <span>Expectancy</span>
                        <span>
                          {block.data.expectancyR >= 0 ? '+' : ''}
                          {block.data.expectancyR.toFixed(2)}R
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>Profit Factor</span>
                        <span>{block.data.profitFactor.toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span>False Breakout</span>
                        <span>{block.data.falseBreakoutRatePct}%</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Performance by Trading Session
              </h2>
              <div className="space-y-2.5">
                {(['LONDON', 'LONDON_NY_OVERLAP', 'NEW_YORK'] as TradingSessionBucket[]).map((bucket) => {
                  const s = result.perSession[bucket];
                  return (
                    <div
                      key={bucket}
                      className="rounded-lg border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-slate-950/60 p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <p className="font-semibold text-slate-900 dark:text-slate-100">{SESSION_LABELS[bucket]}</p>
                        <p className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                          {s.trades} trades · {s.wins}W / {s.losses}L / {s.breakevens}BE · WR {s.winRatePct}% · PF {s.profitFactor.toFixed(2)}
                        </p>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <p
                          className={`font-semibold ${
                            s.totalR >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {s.totalR >= 0 ? '+' : ''}
                          {s.totalR.toFixed(2)}R
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Exp {s.expectancyR >= 0 ? '+' : ''}
                          {s.expectancyR.toFixed(2)}R
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>

          {/* Per-Pair Comparison + Filter Rejections */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Per-Instrument Breakdown</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(['XAU/USD', 'XAG/USD'] as MetalPair[]).map((pair) => {
                  const ps = result.perPair[pair];
                  return (
                    <div
                      key={pair}
                      className="rounded-lg border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-slate-950/60 p-4 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">{pair}</span>
                        <span className="text-xs font-mono tabular-nums text-amber-600 dark:text-amber-400">
                          {ps.totalR >= 0 ? '+' : ''}
                          {ps.totalR}R
                        </span>
                      </div>
                      <div className="text-xs font-mono tabular-nums space-y-1 text-slate-600 dark:text-slate-300">
                        <div className="flex justify-between">
                          <span>Trades</span>
                          <span>
                            {ps.trades} ({ps.wins}W / {ps.losses}L / {ps.breakevens}BE)
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span>Win Rate</span>
                          <span>{ps.winRatePct}%</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Expectancy</span>
                          <span>
                            {ps.expectancyR >= 0 ? '+' : ''}
                            {ps.expectancyR.toFixed(2)}R
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span>Profit Factor</span>
                          <span>{ps.profitFactor.toFixed(2)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>False Breakout</span>
                          <span>{ps.falseBreakoutRatePct}%</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Total Pips</span>
                          <span>{ps.totalPips}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Filter Rejection Telemetry</h2>
              <div className="space-y-2 text-xs font-mono tabular-nums">
                {[
                  { name: 'Filter 1 · H4 EMA 50/200 Trend', count: result.filterRejections.filter1H4Trend },
                  { name: 'Filter 2 · H1 Order Block', count: result.filterRejections.filter2H1OrderBlock },
                  { name: 'Filter 3 · Fractal Liquidity Sweep', count: result.filterRejections.filter3LiquiditySweep },
                  { name: 'Filter 4 · M5/M15 BOS + FVG Midpoint', count: result.filterRejections.filter4BosFvg },
                  { name: 'Filter 5 · Session / News / Daily Cap', count: result.filterRejections.filter5SessionNewsCap },
                  { name: 'USD Split-Risk Overlap Advisories', count: result.filterRejections.usdCorrelationLock },
                ].map((item) => (
                  <div
                    key={item.name}
                    className="flex items-center justify-between py-1.5 border-b border-stone-200 dark:border-slate-800 last:border-0"
                  >
                    <span className="font-sans text-slate-700 dark:text-slate-300">{item.name}</span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">{item.count.toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Equity Curve */}
          <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Walk-Forward Equity Curve (Cumulative R)
            </h2>
            <EquityCurveChart
              points={result.equityCurve}
              emptyMessage="No trades met all 5 institutional filters across the synced historical window."
            />
          </section>

          {/* Backtest Trade Table */}
          <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden">
            <div className="px-5 py-4 border-b border-stone-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Walk-Forward Trade Ledger</h2>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {result.trades.length} simulated trades
              </span>
            </div>
            {result.trades.length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">
                Zero setups qualified across the synced window under the 5-filter ruleset.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-96">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-stone-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-3 px-4 font-medium">Pair</th>
                      <th className="py-3 px-4 font-medium">TF / Tier</th>
                      <th className="py-3 px-4 font-medium">Session</th>
                      <th className="py-3 px-4 font-medium">Side</th>
                      <th className="py-3 px-4 font-medium">Outcome</th>
                      <th className="py-3 px-4 font-medium text-right">Entry</th>
                      <th className="py-3 px-4 font-medium text-right">Exit</th>
                      <th className="py-3 px-4 font-medium text-right">R</th>
                      <th className="py-3 px-4 font-medium text-right">Pips</th>
                      <th className="py-3 px-4 font-medium text-right">Exit Time (GMT)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-200 dark:divide-slate-800 font-mono tabular-nums">
                    {result.trades.slice(0, 100).map((t) => (
                      <tr key={t.id} className="hover:bg-stone-50 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-4 font-sans font-semibold text-slate-900 dark:text-slate-100">
                          {t.pair}
                        </td>
                        <td className="py-2.5 px-4 font-semibold text-amber-600 dark:text-amber-400 whitespace-nowrap">
                          {t.entryTimeframe} · {t.signalTier === 'TIER_B_CONTINUATION' ? 'B' : 'A'}
                        </td>
                        <td className="py-2.5 px-4 font-sans text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {t.session === 'LONDON_NY_OVERLAP' ? 'LDN/NY' : t.session === 'LONDON' ? 'London' : 'New York'}
                        </td>
                        <td
                          className={`py-2.5 px-4 font-semibold ${
                            t.direction === 'BUY'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {t.direction}
                        </td>
                        <td className="py-2.5 px-4 font-sans text-slate-700 dark:text-slate-300">{t.status}</td>
                        <td className="py-2.5 px-4 text-right">{formatPrice(t.pair, t.entryPrice)}</td>
                        <td className="py-2.5 px-4 text-right">{formatPrice(t.pair, t.exitPrice)}</td>
                        <td
                          className={`py-2.5 px-4 text-right font-semibold ${
                            t.rMultiple > 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : t.rMultiple < 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-500'
                          }`}
                        >
                          {t.rMultiple >= 0 ? '+' : ''}
                          {t.rMultiple.toFixed(2)}R
                        </td>
                        <td className="py-2.5 px-4 text-right">{t.pips}</td>
                        <td className="py-2.5 px-4 text-right text-slate-500 dark:text-slate-400">
                          {new Date(t.exitTime).toUTCString().slice(5, 22)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
};
