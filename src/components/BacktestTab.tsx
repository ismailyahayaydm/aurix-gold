import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Play, RotateCw } from 'lucide-react';
import { formatPrice } from '../../lib/aurix/instruments';
import type { BacktestResult, FeedData, FeedStatus, MetalPair } from '../../lib/aurix/types';
import { EquityCurveChart } from './EquityCurveChart';
import { useFirebase } from './FirebaseProvider';

export const BacktestTab: React.FC = () => {
  const { user, mirrorFeedToFirestore, hydrateBackendFromFirestore } = useFirebase();
  const [feeds, setFeeds] = useState<FeedStatus[]>([]);
  const [syncedCount, setSyncedCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [running, setRunning] = useState(false);
  const [strategyMode, setStrategyMode] = useState<'STRATEGY_A' | 'STRATEGY_B' | 'STRATEGY_C'>('STRATEGY_B');
  const [statusMessage, setStatusMessage] = useState<string>('Ready to sync 6 historical feeds (XAU/USD & XAG/USD · 4h, 1h, 15min).');
  const [result, setResult] = useState<BacktestResult | null>(null);
  const abortRef = useRef(false);

  const refreshFeeds = useCallback(async () => {
    try {
      const res = await fetch('/api/backtest/feeds');
      if (!res.ok) return;
      const data = (await res.json()) as { feeds: FeedStatus[]; syncedCount: number };
      setFeeds(data.feeds);
      setSyncedCount(data.syncedCount);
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

  const handleSyncAndRun = async (mode: 'STRATEGY_A' | 'STRATEGY_B' | 'STRATEGY_C' = strategyMode) => {
    if (syncing || running) return;
    abortRef.current = false;
    setSyncing(true);
    setStatusMessage('Checking cached feeds and starting non-blocking staggered sync...');

    try {
      const initialRes = await fetch('/api/backtest/feeds');
      const initialData = (await initialRes.json()) as { feeds: FeedStatus[]; syncedCount: number };
      let currentFeeds = initialData.feeds;
      setFeeds(currentFeeds);
      setSyncedCount(initialData.syncedCount);

      const pendingFeeds = currentFeeds.filter((f) => !f.cached || f.barCount < 50);
      for (let i = 0; i < pendingFeeds.length; i++) {
        if (abortRef.current) break;
        const target = pendingFeeds[i];
        setStatusMessage(`Syncing ${initialData.syncedCount + i + 1}/6 feeds (${target.pair} ${target.interval})...`);

        const syncRes = await fetch('/api/backtest/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ feedId: target.feedId }),
        });
        if (syncRes.ok) {
          const syncJson = (await syncRes.json()) as {
            syncedFeed: FeedData;
            syncedCount: number;
            feeds: FeedStatus[];
            cooldownRemainingMs: number;
          };
          currentFeeds = syncJson.feeds;
          setFeeds(syncJson.feeds);
          setSyncedCount(syncJson.syncedCount);

          if (user && syncJson.syncedFeed?.bars?.length) {
            mirrorFeedToFirestore(syncJson.syncedFeed).catch(() => {});
          }

          if (syncJson.cooldownRemainingMs > 0 && i < pendingFeeds.length - 1) {
            setStatusMessage(`Respecting TwelveData 10s rate spacing before next feed...`);
            await new Promise((r) => setTimeout(r, Math.min(syncJson.cooldownRemainingMs, 10_000)));
          }
        }
      }

      setSyncing(false);
      setRunning(true);
      setStatusMessage(`Running 5-filter walk-forward simulation (${mode})...`);

      const btRes = await fetch('/api/backtest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ strategyMode: mode }),
      });
      if (btRes.ok) {
        const btData = (await btRes.json()) as BacktestResult;
        setResult(btData);
        setStatusMessage(`Walk-forward backtest complete for ${mode} across ${btData.totalBarsScanned.toLocaleString()} bars.`);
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

  const progressPct = Math.round((syncedCount / 6) * 100);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">Walk-Forward Historical Backtester</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Compare Strategy A (Classic 35%), Strategy B (Adaptive 25% + Reclaim), and Strategy C (Sweep + Displacement).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-stone-100 dark:bg-slate-800 border border-stone-200 dark:border-slate-700">
            {(['STRATEGY_A', 'STRATEGY_B', 'STRATEGY_C'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setStrategyMode(m)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  strategyMode === m
                    ? 'bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {m === 'STRATEGY_A' ? 'Strategy A (Classic)' : m === 'STRATEGY_B' ? 'Strategy B (Adaptive)' : 'Strategy C (Displacement)'}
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
            {syncing ? `Syncing ${syncedCount}/6 feeds...` : running ? 'Simulating...' : 'Sync / Run Backtest'}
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

      {/* Staggered 6-Feed Sync Progress Panel */}
      <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
            {syncing ? `Syncing ${syncedCount}/6 feeds...` : `Historical Feeds Cached: ${syncedCount}/6`}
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

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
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
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            {[
              { label: 'Total Trades', value: String(result.summary.totalTrades) },
              { label: 'Win Rate', value: `${result.summary.winRatePct}%` },
              { label: 'Total Return', value: `${result.summary.totalR >= 0 ? '+' : ''}${result.summary.totalR}R` },
              { label: 'Profit Factor', value: result.summary.profitFactor.toFixed(2) },
              { label: 'Avg R:R', value: `${result.summary.avgRR >= 0 ? '+' : ''}${result.summary.avgRR}R` },
              { label: 'Max Drawdown', value: `-${result.summary.maxDrawdownR}R` },
            ].map((k) => (
              <div
                key={k.label}
                className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-1"
              >
                <p className="text-xs text-slate-500 dark:text-slate-400">{k.label}</p>
                <p className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">{k.value}</p>
              </div>
            ))}
          </div>

          {/* Per-Pair Comparison + Filter Rejections */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Per-Pair Breakdown</h2>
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
                          <span>{ps.trades} ({ps.wins}W / {ps.losses}L / {ps.breakevens}BE)</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Win Rate</span>
                          <span>{ps.winRatePct}%</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Profit Factor</span>
                          <span>{ps.profitFactor.toFixed(2)}</span>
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
                  { name: 'Filter 4 · M15 BOS + FVG Midpoint', count: result.filterRejections.filter4M15BosFvg },
                  { name: 'Filter 5 · Session / News / Daily Cap', count: result.filterRejections.filter5SessionNewsCap },
                  { name: 'USD Correlation Lock Blocks', count: result.filterRejections.usdCorrelationLock },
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
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Walk-Forward Equity Curve (Cumulative R)</h2>
            <EquityCurveChart
              points={result.equityCurve}
              emptyMessage="No trades met all 5 institutional filters across the synced historical window."
            />
          </section>

          {/* Backtest Trade Table */}
          <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden">
            <div className="px-5 py-4 border-b border-stone-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Walk-Forward Trade Ledger</h2>
              <span className="text-xs text-slate-500 dark:text-slate-400">{result.trades.length} simulated trades</span>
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
                        <td className="py-2.5 px-4 font-sans font-semibold text-slate-900 dark:text-slate-100">{t.pair}</td>
                        <td className={`py-2.5 px-4 font-semibold ${t.direction === 'BUY' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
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
