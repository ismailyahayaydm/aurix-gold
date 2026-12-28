import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  BookmarkCheck,
  BookmarkPlus,
  Check,
  Clock,
  Copy,
  Moon,
  RefreshCw,
  Share2,
  ShieldAlert,
  Sun,
  Unlock,
} from 'lucide-react';
import { formatPrice, pointsToPips } from '../../lib/aurix/instruments';
import type { DashboardSnapshot, MetalPair, Timeframe, TradingSignal } from '../../lib/aurix/types';
import type { SignalAlertItem } from '../App';
import { COVER_PRESETS, useFirebase } from './FirebaseProvider';
import { MultiTimeframeChart } from './MultiTimeframeChart';
import { PWAInstallButton } from './PWAControls';

interface SignalsTabProps {
  snapshot: DashboardSnapshot;
  selectedPair: MetalPair;
  onSelectPair: (pair: MetalPair) => void;
  timeframe: Timeframe;
  onTimeframeChange: (tf: Timeframe) => void;
  onManualTick: () => Promise<void>;
  tickLoading: boolean;
  streamConnected: boolean;
  onToggleTheme: () => void;
  onTogglePushAlerts: () => Promise<void>;
  onInAppNotify: (msg: string) => void;
  recentAlerts?: SignalAlertItem[];
}

export const SignalsTab: React.FC<SignalsTabProps> = ({
  snapshot,
  selectedPair,
  onSelectPair,
  timeframe,
  onTimeframeChange,
  onManualTick,
  tickLoading,
  streamConnected,
  onToggleTheme,
  onTogglePushAlerts,
  onInAppNotify,
  recentAlerts = [],
}) => {
  const { user, profile, journal, saveSignalToJournal } = useFirebase();
  const [clockNow, setClockNow] = useState(Date.now());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [savingSignalId, setSavingSignalId] = useState<string | null>(null);
  const [coverError, setCoverError] = useState(false);

  // Price direction flash tracking
  const prevMidRef = useRef<Record<MetalPair, number>>({
    'XAU/USD': snapshot.quotes['XAU/USD'].mid,
    'XAG/USD': snapshot.quotes['XAG/USD'].mid,
  });
  const [flashDir, setFlashDir] = useState<Record<MetalPair, 'up' | 'down' | null>>({
    'XAU/USD': null,
    'XAG/USD': null,
  });

  useEffect(() => {
    const timer = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const nextFlash: Record<MetalPair, 'up' | 'down' | null> = { 'XAU/USD': null, 'XAG/USD': null };
    for (const pair of ['XAU/USD', 'XAG/USD'] as MetalPair[]) {
      const prev = prevMidRef.current[pair];
      const curr = snapshot.quotes[pair].mid;
      if (curr > prev) nextFlash[pair] = 'up';
      else if (curr < prev) nextFlash[pair] = 'down';
      prevMidRef.current[pair] = curr;
    }
    if (nextFlash['XAU/USD'] || nextFlash['XAG/USD']) {
      setFlashDir(nextFlash);
      const t = setTimeout(() => setFlashDir({ 'XAU/USD': null, 'XAG/USD': null }), 600);
      return () => clearTimeout(t);
    }
  }, [snapshot.quotes]);

  const activeQuote = snapshot.quotes[selectedPair];
  const activeEval = snapshot.evaluations[selectedPair];
  const activePairSignals = snapshot.signals.filter(
    (s) => s.pair === selectedPair && (s.status === 'PENDING' || s.status === 'ACTIVE' || s.status === 'TP1_HIT'),
  );
  const allOpenSignals = snapshot.signals.filter(
    (s) => s.status === 'PENDING' || s.status === 'ACTIVE' || s.status === 'TP1_HIT',
  );
  const recentOutcomeSignals = snapshot.signals
    .filter(
      (s) =>
        (s.status === 'TP2_HIT' || s.status === 'SL_HIT' || s.status === 'SETTLED') &&
        s.closeReason !== 'Superseded by Market Order execution mode',
    )
    .slice(0, 5);

  const gmtString = useMemo(() => {
    const d = new Date(clockNow);
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(
      d.getUTCSeconds(),
    ).padStart(2, '0')} GMT`;
  }, [clockNow]);

  const localTimezone = useMemo(() => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const localTime = new Date(clockNow).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return `${localTime} (${tz})`;
    } catch {
      return new Date(clockNow).toLocaleTimeString();
    }
  }, [clockNow]);

  const heroCoverUrl = useMemo(() => {
    if (profile.coverUrl && profile.coverUrl !== COVER_PRESETS[0].url) return profile.coverUrl;
    return selectedPair === 'XAU/USD' ? COVER_PRESETS[0].url : COVER_PRESETS[1].url;
  }, [profile.coverUrl, selectedPair]);

  const copyValue = async (key: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      onInAppNotify(`Copied ${label}: ${value}`);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      onInAppNotify(`${label}: ${value}`);
    }
  };

  const handleShare = async (platform: 'x' | 'telegram' | 'whatsapp' | 'linkedin' | 'copy') => {
    const text = `Aurix Gold · ${selectedPair} Live ${formatPrice(selectedPair, activeQuote.mid)} (Bid ${formatPrice(
      selectedPair,
      activeQuote.bid,
    )} / Ask ${formatPrice(selectedPair, activeQuote.ask)}) · Institutional 5-Filter SMC Engine`;
    const url = window.location.origin;
    if (platform === 'copy') {
      await copyValue('share', `${text} — ${url}`, 'Signal summary');
      return;
    }
    const shareUrls: Record<'x' | 'telegram' | 'whatsapp' | 'linkedin', string> = {
      x: `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`,
      telegram: `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`,
      whatsapp: `https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`,
      linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`,
    };
    const link = document.createElement('a');
    link.href = shareUrls[platform];
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.click();
  };

  const handleSaveJournal = async (signal: TradingSignal) => {
    setSavingSignalId(signal.id);
    try {
      await saveSignalToJournal(signal);
      onInAppNotify(`Saved ${signal.pair} ${signal.direction} setup to your Firestore Trade Journal.`);
    } catch (err) {
      onInAppNotify(err instanceof Error ? err.message : 'Sign in on Profile & Settings to save to Journal.');
    } finally {
      setSavingSignalId(null);
    }
  };

  const savedIds = useMemo(() => new Set(journal.map((j) => j.signalId)), [journal]);

  return (
    <div className="space-y-6">
      {/* Cover Hero Banner */}
      <section className="relative overflow-hidden rounded-xl border border-stone-200 dark:border-slate-800 bg-slate-950 text-white">
        {!coverError ? (
          <img
            src={heroCoverUrl}
            alt={`${selectedPair} bullion institutional backdrop`}
            referrerPolicy="no-referrer"
            onError={() => setCoverError(true)}
            className="absolute inset-0 w-full h-full object-cover opacity-45"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-slate-900 via-amber-950/30 to-slate-950" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/95 via-slate-950/70 to-slate-950/45" />

        <div className="relative z-10 p-5 sm:p-7 space-y-6">
          {/* Workspace Controls Row */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-200">
              <span className="inline-flex items-center gap-2 font-medium">
                <span
                  className={`w-2 h-2 rounded-full ${
                    streamConnected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
                  }`}
                  aria-hidden="true"
                />
                {streamConnected ? 'Live Interbank Stream' : '2.2s Polling Fallback'}
              </span>
              <span aria-hidden="true" className="text-slate-500">·</span>
              <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                <Clock className="w-3.5 h-3.5 text-amber-400" />
                {gmtString}
              </span>
              <span aria-hidden="true" className="text-slate-500">·</span>
              <span className="text-slate-300 font-mono tabular-nums">{localTimezone}</span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <PWAInstallButton />
              <button
                type="button"
                onClick={onTogglePushAlerts}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-white/15 bg-black/40 hover:bg-black/60 text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {profile.pushAlertsEnabled ? (
                  <Bell className="w-3.5 h-3.5 text-amber-400" />
                ) : (
                  <BellOff className="w-3.5 h-3.5 text-slate-400" />
                )}
                {profile.pushAlertsEnabled ? 'Alerts On' : 'Alerts Off'}
              </button>
              <button
                type="button"
                onClick={onToggleTheme}
                aria-label="Toggle dark or light theme"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-white/15 bg-black/40 hover:bg-black/60 text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {profile.theme === 'dark' ? (
                  <>
                    <Sun className="w-3.5 h-3.5 text-amber-300" />
                    Light
                  </>
                ) : (
                  <>
                    <Moon className="w-3.5 h-3.5 text-slate-200" />
                    Dark
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Primary Price Anchor + Social Share */}
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div className="space-y-2">
              <p className="text-xs font-medium text-amber-300/90">
                {selectedPair === 'XAU/USD' ? 'Gold Spot · 1 Pip = $0.10' : 'Silver Spot · 1 Pip = $0.01'} ·{' '}
                {snapshot.marketHours.session.replace(/_/g, ' ')}
              </p>
              <div className="flex flex-wrap items-baseline gap-4">
                <h1
                  className={`text-4xl sm:text-5xl font-bold tracking-tight font-mono tabular-nums rounded px-1 -mx-1 transition-colors ${
                    flashDir[selectedPair] === 'up'
                      ? 'animate-flash-up text-emerald-300'
                      : flashDir[selectedPair] === 'down'
                        ? 'animate-flash-down text-rose-300'
                        : 'text-white'
                  }`}
                >
                  {formatPrice(selectedPair, activeQuote.mid)}
                  <span className="ml-2 text-xl align-middle">
                    {flashDir[selectedPair] === 'up' ? '▲' : flashDir[selectedPair] === 'down' ? '▼' : ''}
                  </span>
                </h1>
                <span className="text-sm font-mono tabular-nums text-slate-300">
                  {activeQuote.changePct >= 0 ? '+' : ''}
                  {activeQuote.changePct.toFixed(2)}%
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs sm:text-sm font-mono tabular-nums text-slate-300">
                <span>Bid {formatPrice(selectedPair, activeQuote.bid)}</span>
                <span>Ask {formatPrice(selectedPair, activeQuote.ask)}</span>
                <span>Spread {formatPrice(selectedPair, activeQuote.spread)} ({activeQuote.spreadPips} pips)</span>
                <span className="text-slate-400">Feed: {activeQuote.source}</span>
              </div>
            </div>

            {/* Social Share Bar */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-xs text-slate-400 mr-1">
                <Share2 className="w-3.5 h-3.5" /> Share
              </span>
              {(['x', 'telegram', 'whatsapp', 'linkedin'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => handleShare(p)}
                  className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-white/15 bg-black/35 hover:bg-black/55 text-slate-200 transition-colors capitalize whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {p === 'x' ? 'X' : p}
                </button>
              ))}
              <button
                type="button"
                onClick={() => handleShare('copy')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-white/15 bg-black/35 hover:bg-black/55 text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                Copy
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 2-Pair Switcher Cards + USD Correlation Advisory Bar */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch">
        {(['XAU/USD', 'XAG/USD'] as MetalPair[]).map((pair) => {
          const q = snapshot.quotes[pair];
          const ev = snapshot.evaluations[pair];
          const isSelected = selectedPair === pair;
          const passedCount = ev.filters.filter((f) => f.passed).length;

          return (
            <button
              key={pair}
              type="button"
              onClick={() => onSelectPair(pair)}
              className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                isSelected
                  ? 'border-amber-500/70 bg-white dark:bg-slate-900'
                  : 'border-stone-200 dark:border-slate-800 bg-white/70 dark:bg-slate-900/50 hover:border-stone-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {pair} · {pair === 'XAU/USD' ? 'Gold' : 'Silver'}
                </span>
                <span
                  className={`text-xs font-medium ${
                    ev.bias === 'BUY'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : ev.bias === 'SELL'
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {ev.bias} · {passedCount}/5 Gates
                </span>
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {formatPrice(pair, q.mid)}
                </span>
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {formatPrice(pair, q.bid)} / {formatPrice(pair, q.ask)}
                </span>
              </div>
            </button>
          );
        })}

        {/* USD Correlation Split-Risk Advisory Card */}
        <div className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">USD Correlation Advisory</span>
            <span className="text-xs text-slate-500 dark:text-slate-400">Split-Risk · 0.5% Each</span>
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
              {snapshot.usdLock.USD_LONG.locked ? (
                <ShieldAlert className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              ) : (
                <Unlock className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              )}
              <span className="truncate">
                USD_LONG: {snapshot.usdLock.USD_LONG.locked ? `Active (${snapshot.usdLock.USD_LONG.pair})` : 'Clear'}
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
              {snapshot.usdLock.USD_SHORT.locked ? (
                <ShieldAlert className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              ) : (
                <Unlock className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              )}
              <span className="truncate">
                USD_SHORT: {snapshot.usdLock.USD_SHORT.locked ? `Active (${snapshot.usdLock.USD_SHORT.pair})` : 'Clear'}
              </span>
            </div>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {snapshot.dailyRisk.maxSignalsPerDay === null
              ? `Signals Today: ${snapshot.dailyRisk.signalsToday} (No Cap)`
              : `Daily Cap: ${snapshot.dailyRisk.signalsToday}/${snapshot.dailyRisk.maxSignalsPerDay} signals`}{' '}
            · {snapshot.dailyRisk.slHitsToday}/{snapshot.dailyRisk.maxSlHitsPerDay} SL hits
          </p>
        </div>
      </div>

      {/* News Blackout Alert if Active */}
      {(snapshot.newsGuard.inBlackout || snapshot.newsGuard.cancelPendingWindow) && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 flex items-center gap-3 text-sm text-amber-800 dark:text-amber-200">
          <ShieldAlert className="w-5 h-5 text-amber-500 shrink-0" />
          <div>
            <strong>USD News Blackout Guard Active:</strong>{' '}
            {snapshot.newsGuard.activeEvent?.title || 'High-impact USD release within 15m'} (±30m entry pause, pending setups cancelled 15m prior).
          </div>
        </div>
      )}

      {/* 5-Filter Institutional Gate Cards + Run 1-Min Tick Check */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              5-Filter Institutional SMC Gate ({selectedPair} ·{' '}
              {activeEval.signalTier === 'TIER_B_CONTINUATION' ? 'Tier B Continuation' : 'Tier A Reversal'})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              06:00–22:00 GMT Mon–Fri · ATR SL Buffer · TP1 1:1.5 (Break-Even) · TP2 1:3.0
            </p>
          </div>
          <button
            type="button"
            onClick={onManualTick}
            disabled={tickLoading}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${tickLoading ? 'animate-spin' : ''}`} />
            {tickLoading ? 'Checking Tick...' : 'Run 1-Min Tick Check'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
          {activeEval.filters.map((f) => {
            const badgeText =
              f.id === 4 && f.classification
                ? f.classification
                : f.id === 5 && !f.passed
                  ? 'FAIL'
                  : f.passed
                    ? f.signalTier === 'TIER_B_CONTINUATION' || f.summary.includes('ADAPTIVE')
                      ? 'ADAPTIVE PASS'
                      : 'STRICT PASS'
                    : 'WAIT';

            const badgeColor =
              f.passed
                ? 'text-emerald-600 dark:text-emerald-400'
                : badgeText === 'FAIL' || badgeText === 'INVALID SETUP'
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-amber-600 dark:text-amber-400';

            return (
              <div
                key={f.id}
                className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-2 flex flex-col justify-between"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-500 dark:text-slate-400">Filter {f.id}</span>
                    <span className={`font-semibold tracking-tight whitespace-nowrap ${badgeColor}`}>
                      {badgeText}
                    </span>
                  </div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{f.name}</h3>
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300">{f.summary}</p>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed pt-2 border-t border-stone-100 dark:border-slate-800">
                  {f.detail}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Interactive Multi-Timeframe SVG Chart */}
      <MultiTimeframeChart
        pair={selectedPair}
        timeframe={timeframe}
        onTimeframeChange={onTimeframeChange}
        candles={snapshot.candles[selectedPair]}
        annotations={activeEval.annotations}
        quote={activeQuote}
        activeSignal={activePairSignals[0] ?? null}
      />

      {/* Active / Pending Signal Cards */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Live Signal Executions ({allOpenSignals.length})
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Position Risk Calibration: {profile.riskPercent}% per trade
          </span>
        </div>

        {allOpenSignals.length === 0 ? (
          <div className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 text-center space-y-2">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              No active {selectedPair} Market Order setup meets all 5 institutional gates right now.
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xl mx-auto">
              Aurix Gold only issues Market Order signals when H4 EMA 50/200 trend, unmitigated H1 Order Block,
              adaptive liquidity sweep, M15 or M5 closed-candle BOS + clean FVG, and session, news &amp; daily risk rules align simultaneously.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {allOpenSignals.map((sig) => {
              const isSaved = savedIds.has(sig.id);
              const correlatedOverlap = allOpenSignals.find((o) => o.pair !== sig.pair && o.usdBias === sig.usdBias);
              const entryTf = sig.entryTimeframe || sig.timeframe;
              const isMarket = sig.executionMode === 'MARKET';
              const priceLevels = [
                {
                  key: 'entry',
                  label: isMarket ? 'Entry (Market)' : `Entry (${entryTf} FVG Mid)`,
                  value: formatPrice(sig.pair, sig.entryPrice),
                },
                {
                  key: 'sl',
                  label: sig.movedToBreakeven ? 'Stop-Loss (BE)' : 'Stop-Loss',
                  value: formatPrice(sig.pair, sig.stopLoss),
                },
                { key: 'tp1', label: 'TP1 (1:1.5)', value: formatPrice(sig.pair, sig.tp1) },
                { key: 'tp2', label: 'TP2 (1:3.0)', value: formatPrice(sig.pair, sig.tp2) },
              ];

              const liveQuote = snapshot.quotes[sig.pair];
              const liveMark = sig.direction === 'BUY' ? liveQuote.bid : liveQuote.ask;
              const floatingDiff = sig.direction === 'BUY' ? liveMark - sig.entryPrice : sig.entryPrice - liveMark;
              const floatingR = sig.riskPoints > 0 ? floatingDiff / sig.riskPoints : 0;
              const floatingPips = pointsToPips(sig.pair, floatingDiff);
              const tp1Reached = sig.status === 'TP1_HIT';
              const totalTargetSpan = Math.abs(sig.tp2 - sig.entryPrice);
              const progressPct =
                totalTargetSpan > 0
                  ? Math.max(0, Math.min(100, ((sig.direction === 'BUY' ? liveMark - sig.entryPrice : sig.entryPrice - liveMark) / totalTargetSpan) * 100))
                  : 0;
              const distToTp1 = sig.direction === 'BUY' ? sig.tp1 - liveMark : liveMark - sig.tp1;
              const distToTp2 = sig.direction === 'BUY' ? sig.tp2 - liveMark : liveMark - sig.tp2;
              const distToSl = sig.direction === 'BUY' ? liveMark - sig.stopLoss : sig.stopLoss - liveMark;

              return (
                <div
                  key={sig.id}
                  className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                        {sig.pair} · {sig.direction} · {entryTf} CONFIRMED
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {sig.signalTier === 'TIER_B_CONTINUATION' ? 'Tier B Continuation' : 'Tier A Reversal'} ·{' '}
                        {sig.usdBias} · {entryTf} Trigger · {isMarket ? 'MARKET' : 'LIMIT'} ·{' '}
                        <span
                          className={
                            tp1Reached
                              ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                              : 'font-semibold text-amber-600 dark:text-amber-400'
                          }
                        >
                          {tp1Reached ? 'TP1 HIT (TRACING TP2)' : sig.status.replace('_', ' ')}
                        </span>{' '}
                        · Risk {profile.riskPercent}%
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSaveJournal(sig)}
                      disabled={savingSignalId === sig.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-stone-300 dark:border-slate-700 hover:bg-stone-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {isSaved ? (
                        <>
                          <BookmarkCheck className="w-3.5 h-3.5 text-emerald-500" />
                          Saved in Journal
                        </>
                      ) : (
                        <>
                          <BookmarkPlus className="w-3.5 h-3.5" />
                          {user ? 'Save to Journal' : 'Sign in to Save'}
                        </>
                      )}
                    </button>
                  </div>

                  {/* Live TP1 / TP2 / SL Tracing Bar */}
                  <div className="rounded-lg border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-slate-950/60 p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
                      <span className="text-slate-600 dark:text-slate-300">
                        Live {sig.direction === 'BUY' ? 'Bid' : 'Ask'}:{' '}
                        <strong className="text-slate-900 dark:text-slate-100">{formatPrice(sig.pair, liveMark)}</strong>
                      </span>
                      <span
                        className={`font-semibold ${
                          floatingR > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : floatingR < 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {floatingR >= 0 ? '+' : ''}
                        {floatingR.toFixed(2)}R ({floatingPips >= 0 ? '+' : ''}
                        {floatingPips} pips)
                      </span>
                    </div>

                    <div className="relative h-2 rounded-full bg-stone-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full transition-all duration-300 ${
                          floatingR >= 0 ? 'bg-emerald-500' : 'bg-rose-500'
                        }`}
                        style={{ width: `${tp1Reached ? Math.max(50, progressPct) : progressPct}%` }}
                      />
                      <div className="absolute top-0 bottom-0 left-1/2 w-0.5 bg-white/80 dark:bg-slate-950" aria-hidden="true" />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      <span className={sig.movedToBreakeven ? 'text-emerald-600 dark:text-emerald-400 font-medium' : ''}>
                        {sig.movedToBreakeven
                          ? `SL @ BE (${formatPrice(sig.pair, sig.stopLoss)})`
                          : `SL ${distToSl > 0 ? `${formatPrice(sig.pair, distToSl)} away` : 'testing'}`}
                      </span>
                      <span className={tp1Reached ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : ''}>
                        {tp1Reached
                          ? 'TP1 HIT (+0.75R Locked)'
                          : `TP1 ${distToTp1 > 0 ? `${formatPrice(sig.pair, distToTp1)} away` : 'reached'}`}
                      </span>
                      <span>
                        TP2 {distToTp2 > 0 ? `${formatPrice(sig.pair, distToTp2)} away` : 'reached'}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {priceLevels.map((lvl) => {
                      const copyId = `${sig.id}_${lvl.key}`;
                      return (
                        <button
                          key={lvl.key}
                          type="button"
                          onClick={() => copyValue(copyId, lvl.value, lvl.label)}
                          className="text-left rounded-lg border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-slate-950/60 p-2.5 hover:border-amber-500/50 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                            <span>{lvl.label}</span>
                            {copiedKey === copyId ? (
                              <Check className="w-3 h-3 text-emerald-500" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </div>
                          <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {lvl.value}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {correlatedOverlap && (
                    <p className="text-xs text-amber-700 dark:text-amber-300 pt-2 border-t border-stone-200 dark:border-slate-800">
                      Split-Risk Advisory: {sig.pair} &amp; {correlatedOverlap.pair} share {sig.usdBias} — consider 0.5% risk per pair on a single account.
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 pt-2 border-t border-stone-200 dark:border-slate-800">
                    <span>SL Buffer: {formatPrice(sig.pair, sig.slBuffer)}</span>
                    <span>
                      Issued {new Date(sig.createdAt).toUTCString().slice(17, 22)} GMT
                      {sig.tp1HitAt
                        ? ` · TP1 ${new Date(sig.tp1HitAt).toUTCString().slice(17, 22)} GMT`
                        : isMarket
                          ? ' · Tracing to TP1 / TP2 / SL'
                          : ` · Expires ${new Date(sig.expiresAt).toUTCString().slice(17, 22)} GMT`}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Recent Traced Outcomes & Push Alerts Strip */}
        {(recentOutcomeSignals.length > 0 || recentAlerts.length > 0) && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2">
            {recentOutcomeSignals.length > 0 && (
              <div className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Recent Traced Outcomes (TP1 / TP2 / SL)
                  </h3>
                  <span className="text-xs text-slate-500 dark:text-slate-400">Latest {recentOutcomeSignals.length}</span>
                </div>
                <div className="divide-y divide-stone-200 dark:divide-slate-800 text-xs">
                  {recentOutcomeSignals.map((sig) => (
                    <div key={sig.id} className="py-2 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {sig.pair} · {sig.direction} ·{' '}
                          <span
                            className={
                              sig.rMultiple > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : sig.rMultiple < 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-500'
                            }
                          >
                            {sig.status === 'SETTLED' && sig.movedToBreakeven
                              ? 'TP1 + BE'
                              : sig.status.replace('_', ' ')}
                          </span>
                        </div>
                        <p className="text-slate-500 dark:text-slate-400 truncate">
                          {sig.closeReason || 'Closed'}
                        </p>
                      </div>
                      <div className="text-right font-mono tabular-nums shrink-0">
                        <div
                          className={`font-semibold ${
                            sig.rMultiple > 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : sig.rMultiple < 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-500'
                          }`}
                        >
                          {sig.rMultiple >= 0 ? '+' : ''}
                          {sig.rMultiple.toFixed(2)}R
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {sig.closedAt ? `${new Date(sig.closedAt).toUTCString().slice(17, 22)} GMT` : ''}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {recentAlerts.length > 0 && (
              <div className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Signal &amp; TP/SL Alerts Feed
                  </h3>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {profile.pushAlertsEnabled ? 'Push On' : 'In-App Only'}
                  </span>
                </div>
                <div className="divide-y divide-stone-200 dark:divide-slate-800 text-xs max-h-56 overflow-y-auto">
                  {recentAlerts.map((alert) => (
                    <div key={alert.id} className="py-2 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div
                          className={`font-semibold ${
                            alert.tone === 'tp'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : alert.tone === 'sl'
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {alert.title}
                        </div>
                        <p className="text-slate-500 dark:text-slate-400">{alert.body}</p>
                      </div>
                      <span className="font-mono tabular-nums text-[11px] text-slate-400 shrink-0">
                        {new Date(alert.timestamp).toUTCString().slice(17, 22)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
