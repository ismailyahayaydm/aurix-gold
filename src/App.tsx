import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import type {
  DailyRiskState,
  DashboardSnapshot,
  LiveQuote,
  MarketHoursState,
  MetalPair,
  SignalStatus,
  Timeframe,
  TrackRecordStats,
  TradingSignal,
  UsdLockState,
} from '../lib/aurix/types';
import { formatPrice } from '../lib/aurix/instruments';
import { BacktestTab } from './components/BacktestTab';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FirebaseProvider, useFirebase } from './components/FirebaseProvider';
import { ProfileSettingsTab } from './components/ProfileSettingsTab';
import { OfflineIndicator } from './components/PWAControls';
import { SignalsTab } from './components/SignalsTab';
import { TrackRecordTab } from './components/TrackRecordTab';

export interface SignalAlertItem {
  id: string;
  title: string;
  body: string;
  tone: 'entry' | 'tp' | 'sl' | 'info';
  timestamp: number;
}

type ActiveTab = 'signals' | 'track-record' | 'backtest' | 'profile';

function AurixGoldApp() {
  const { user, profile, updateProfileSettings, syncJournalSignals } = useFirebase();
  const [activeTab, setActiveTab] = useState<ActiveTab>('signals');
  const [selectedPair, setSelectedPair] = useState<MetalPair>('XAU/USD');
  const [timeframe, setTimeframe] = useState<Timeframe>('M15');
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tickLoading, setTickLoading] = useState(false);
  const [streamConnected, setStreamConnected] = useState(false);
  const [riskBannerDismissed, setRiskBannerDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('aurix_risk_dismissed') === '1';
    } catch {
      return false;
    }
  });
  const [toast, setToast] = useState<{ message: string; tone: SignalAlertItem['tone'] } | null>(null);
  const [recentAlerts, setRecentAlerts] = useState<SignalAlertItem[]>(() => {
    try {
      const raw = sessionStorage.getItem('aurix_signal_alerts');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.slice(0, 10);
      }
    } catch {
      // Ignore storage errors
    }
    return [];
  });
  const knownSignalStatesRef = useRef<Map<string, SignalStatus>>(new Map());
  const notifiedTransitionsRef = useRef<Set<string>>(new Set());
  const initializedSignalsRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  // Sync Tailwind v4 dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (profile.theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
  }, [profile.theme]);

  const showInAppNotify = useCallback((msg: string, tone: SignalAlertItem['tone'] = 'info') => {
    setToast({ message: msg, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 6500);
  }, []);

  const recordAlert = useCallback((item: SignalAlertItem) => {
    setRecentAlerts((prev) => {
      const next = [item, ...prev.filter((a) => a.id !== item.id)].slice(0, 10);
      try {
        sessionStorage.setItem('aurix_signal_alerts', JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const dispatchSignalAlert = useCallback(
    async (title: string, body: string, tone: SignalAlertItem['tone'] = 'entry', tag?: string) => {
      const alertId = tag || `${title}_${Date.now()}`;
      showInAppNotify(`${title} — ${body}`, tone);
      recordAlert({ id: alertId, title, body, tone, timestamp: Date.now() });

      if (profile.pushAlertsEnabled && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const notifOptions: NotificationOptions & { renotify?: boolean; vibrate?: number[] } = {
          body,
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
          tag: alertId,
          renotify: true,
          requireInteraction: tone === 'tp' || tone === 'sl',
        };
        try {
          if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
            const reg = await navigator.serviceWorker.ready.catch(() => null);
            if (reg && typeof reg.showNotification === 'function') {
              await reg.showNotification(title, notifOptions);
              return;
            }
          }
          new Notification(title, notifOptions);
        } catch {
          // In-app fallback toast & alerts strip already updated
        }
      }
    },
    [profile.pushAlertsEnabled, recordAlert, showInAppNotify],
  );

  const processSignalTransitions = useCallback(
    (signals: TradingSignal[]) => {
      // Seed baseline silently on initial load so page refresh does not spam old alerts
      if (!initializedSignalsRef.current) {
        const initialMap = new Map<string, SignalStatus>();
        for (const sig of signals) {
          initialMap.set(sig.id, sig.status);
          notifiedTransitionsRef.current.add(`${sig.id}:${sig.status}`);
        }
        knownSignalStatesRef.current = initialMap;
        initializedSignalsRef.current = true;
        return;
      }

      const prevStates = knownSignalStatesRef.current;
      const nextStates = new Map<string, SignalStatus>();

      for (const sig of signals) {
        nextStates.set(sig.id, sig.status);
        const prevStatus = prevStates.get(sig.id);
        const eventKey = `${sig.id}:${sig.status}`;
        if (notifiedTransitionsRef.current.has(eventKey)) continue;

        const tf = sig.entryTimeframe || sig.timeframe;
        const entryStr = formatPrice(sig.pair, sig.entryPrice);
        const slStr = formatPrice(sig.pair, sig.stopLoss);
        const tp1Str = formatPrice(sig.pair, sig.tp1);
        const tp2Str = formatPrice(sig.pair, sig.tp2);
        const modeLabel = sig.executionMode === 'MARKET' ? 'MARKET' : 'LIMIT';

        if (!prevStatus) {
          if (sig.status === 'ACTIVE' || sig.status === 'PENDING') {
            notifiedTransitionsRef.current.add(eventKey);
            dispatchSignalAlert(
              `New Signal · ${sig.pair} ${sig.direction} (${tf} · ${modeLabel})`,
              `Entry ${entryStr} · SL ${slStr} · TP1 ${tp1Str} · TP2 ${tp2Str}`,
              'entry',
              eventKey,
            );
          }
        } else if (prevStatus !== sig.status) {
          if (sig.status === 'TP1_HIT') {
            notifiedTransitionsRef.current.add(eventKey);
            dispatchSignalAlert(
              `TP1 Hit · ${sig.pair} ${sig.direction} (+0.75R Locked)`,
              `Target ${tp1Str} hit · SL moved to Break-Even (${entryStr}) · Tracing runner to TP2 ${tp2Str}`,
              'tp',
              eventKey,
            );
          } else if (sig.status === 'TP2_HIT') {
            notifiedTransitionsRef.current.add(eventKey);
            dispatchSignalAlert(
              `TP2 Hit · ${sig.pair} ${sig.direction} (+${sig.rMultiple.toFixed(2)}R)`,
              `Final target ${tp2Str} reached · Trade closed in full profit`,
              'tp',
              eventKey,
            );
          } else if (sig.status === 'SL_HIT') {
            notifiedTransitionsRef.current.add(eventKey);
            dispatchSignalAlert(
              `Stop-Loss Hit · ${sig.pair} ${sig.direction} (${sig.rMultiple.toFixed(2)}R)`,
              sig.closeReason || `Stop-Loss ${slStr} triggered · Trade closed`,
              'sl',
              eventKey,
            );
          } else if (sig.status === 'SETTLED') {
            notifiedTransitionsRef.current.add(eventKey);
            dispatchSignalAlert(
              sig.rMultiple > 0
                ? `TP1 + Break-Even Exit · ${sig.pair} ${sig.direction} (+${sig.rMultiple.toFixed(2)}R)`
                : `Position Settled · ${sig.pair} ${sig.direction} (${sig.rMultiple >= 0 ? '+' : ''}${sig.rMultiple.toFixed(2)}R)`,
              sig.closeReason || 'Position closed automatically',
              sig.rMultiple >= 0 ? 'tp' : 'sl',
              eventKey,
            );
          } else if (sig.status === 'ACTIVE' && prevStatus === 'PENDING') {
            notifiedTransitionsRef.current.add(eventKey);
            dispatchSignalAlert(
              `Order Activated · ${sig.pair} ${sig.direction}`,
              `Entry ${entryStr} filled · SL ${slStr} · TP1 ${tp1Str} · TP2 ${tp2Str}`,
              'entry',
              eventKey,
            );
          }
        }
      }

      knownSignalStatesRef.current = nextStates;
      if (user) {
        syncJournalSignals(signals).catch(() => {});
      }
    },
    [dispatchSignalAlert, syncJournalSignals, user],
  );

  const loadDashboard = useCallback(async () => {
    try {
      const res = await fetch('/api/dashboard');
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || `Dashboard fetch failed (HTTP ${res.status})`);
      }
      const data = (await res.json()) as DashboardSnapshot;
      setSnapshot(data);
      setLoadError(null);
      processSignalTransitions(data.signals);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to reach Aurix Gold engine');
    } finally {
      setLoading(false);
    }
  }, [processSignalTransitions]);

  useEffect(() => {
    loadDashboard();
    // Refresh full MTF structure & signals every 60 seconds
    const interval = setInterval(loadDashboard, 60_000);
    return () => clearInterval(interval);
  }, [loadDashboard]);

  // 2-Second SSE Live Quote & Signal Outcome Stream with automatic 2.2s GET /api/quotes fallback polling
  useEffect(() => {
    let es: EventSource | null = null;
    let pollTimer: number | null = null;
    let closed = false;

    const applyQuoteUpdate = (payload: {
      quotes: Record<MetalPair, LiveQuote>;
      marketHours: MarketHoursState;
      newsGuard: DashboardSnapshot['newsGuard'];
      usdLock: UsdLockState;
      dailyRisk?: DailyRiskState;
      trackRecord?: TrackRecordStats;
      signals?: TradingSignal[];
    }) => {
      setSnapshot((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          quotes: payload.quotes,
          marketHours: payload.marketHours,
          newsGuard: payload.newsGuard,
          usdLock: payload.usdLock,
          dailyRisk: payload.dailyRisk ?? prev.dailyRisk,
          trackRecord: payload.trackRecord ?? prev.trackRecord,
          signals: payload.signals ?? prev.signals,
        };
      });
      if (payload.signals) {
        processSignalTransitions(payload.signals);
      }
    };

    const applySignalsUpdate = (payload: {
      signals: TradingSignal[];
      trackRecord: TrackRecordStats;
      usdLock: UsdLockState;
      dailyRisk: DailyRiskState;
    }) => {
      setSnapshot((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          signals: payload.signals,
          trackRecord: payload.trackRecord,
          usdLock: payload.usdLock,
          dailyRisk: payload.dailyRisk,
        };
      });
      processSignalTransitions(payload.signals);
    };

    const startFallbackPolling = () => {
      if (pollTimer !== null || closed) return;
      setStreamConnected(false);
      pollTimer = window.setInterval(async () => {
        try {
          const res = await fetch('/api/quotes');
          if (res.ok) {
            const payload = await res.json();
            applyQuoteUpdate(payload);
          }
        } catch {
          // Ignore transient poll drop
        }
      }, 2200);
    };

    const stopFallbackPolling = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    if (typeof EventSource !== 'undefined') {
      es = new EventSource('/api/quotes/stream');
      es.addEventListener('quote', (event) => {
        try {
          const payload = JSON.parse((event as MessageEvent).data);
          setStreamConnected(true);
          stopFallbackPolling();
          applyQuoteUpdate(payload);
        } catch {
          // Ignore malformed event
        }
      });
      es.addEventListener('signals', (event) => {
        try {
          const payload = JSON.parse((event as MessageEvent).data);
          applySignalsUpdate(payload);
        } catch {
          // Ignore malformed event
        }
      });
      es.onerror = () => {
        setStreamConnected(false);
        startFallbackPolling();
      };
    } else {
      startFallbackPolling();
    }

    return () => {
      closed = true;
      if (es) es.close();
      stopFallbackPolling();
    };
  }, [processSignalTransitions]);

  const handleManualTick = async () => {
    setTickLoading(true);
    try {
      const res = await fetch('/api/tick', { method: 'POST' });
      if (res.ok) {
        const json = (await res.json()) as { snapshot: DashboardSnapshot };
        setSnapshot(json.snapshot);
        processSignalTransitions(json.snapshot.signals);
        showInAppNotify('1-minute tick check completed across XAU/USD and XAG/USD.', 'info');
      }
    } catch {
      showInAppNotify('Tick check failed — retrying on next interval.', 'sl');
    } finally {
      setTickLoading(false);
    }
  };

  const handleToggleTheme = () => {
    const nextTheme = profile.theme === 'dark' ? 'light' : 'dark';
    updateProfileSettings({ theme: nextTheme }).catch(() => {});
  };

  const handleTogglePushAlerts = async () => {
    const next = !profile.pushAlertsEnabled;
    if (next && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      await Notification.requestPermission().catch(() => {});
    }
    await updateProfileSettings({ pushAlertsEnabled: next });
    showInAppNotify(
      next ? 'Push alerts enabled for Entry, TP1, TP2, and Stop-Loss hits.' : 'Signal alerts muted.',
      next ? 'tp' : 'info',
    );
  };

  const handleTestAlert = async () => {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      await Notification.requestPermission().catch(() => {});
    }
    const price = snapshot?.quotes[selectedPair].mid ?? 0;
    await dispatchSignalAlert(
      `Aurix Gold Test Alert · ${selectedPair}`,
      `Live mark ${formatPrice(selectedPair, price)} · Entry, TP1, TP2 & SL push alerts operational.`,
      'tp',
      `test_${Date.now()}`,
    );
  };

  const navItems: { id: ActiveTab; label: string }[] = [
    { id: 'signals', label: 'Signals' },
    { id: 'track-record', label: 'Track Record' },
    { id: 'backtest', label: 'Backtest' },
    { id: 'profile', label: 'Profile & Settings' },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-stone-50 text-slate-900 dark:bg-[#0B0F17] dark:text-slate-100">
      {/* 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 border-b border-stone-200 dark:border-slate-800/80 bg-white/95 dark:bg-[#0B0F17]/95 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          {/* Zone 1: Single-element Brand Wordmark */}
          <a
            href="#signals"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('signals');
            }}
            className="text-lg font-bold tracking-tight font-display text-slate-900 dark:text-amber-400 whitespace-nowrap shrink-0"
          >
            Aurix Gold
          </a>

          {/* Zone 2: Clean single-line text nav links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-1 transition-colors border-b-2 whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === item.id
                    ? 'border-amber-500 text-slate-900 dark:text-white'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="flex items-center shrink-0">
            {activeTab === 'signals' ? (
              <button
                type="button"
                onClick={handleManualTick}
                disabled={tickLoading}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${tickLoading ? 'animate-spin' : ''}`} />
                Tick Check
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveTab(user ? 'signals' : 'profile')}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {user ? 'Live Desk' : 'Sign In'}
              </button>
            )}
          </div>
        </div>

        {/* Compact Mobile Navigation Row (<15% viewport height) */}
        <nav className="md:hidden border-t border-stone-200 dark:border-slate-800/80 px-2 flex items-center justify-around">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`py-2.5 px-2 text-xs font-medium border-b-2 whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === item.id
                  ? 'border-amber-500 text-amber-600 dark:text-amber-400'
                  : 'border-transparent text-slate-600 dark:text-slate-400'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      {/* Dismissible Compliance Banner */}
      {!riskBannerDismissed && (
        <div className="border-b border-stone-200 dark:border-slate-800 bg-stone-100 dark:bg-slate-900/90">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2 flex items-center justify-between gap-4 text-xs text-slate-600 dark:text-slate-300">
            <p>
              <strong>Risk Disclosure:</strong> Educational purposes only — Not financial advice. Trading leveraged Gold (XAU/USD) and Silver (XAG/USD) involves significant risk.
            </p>
            <button
              type="button"
              onClick={() => {
                setRiskBannerDismissed(true);
                try {
                  sessionStorage.setItem('aurix_risk_dismissed', '1');
                } catch {
                  // Ignore
                }
              }}
              aria-label="Dismiss compliance notice"
              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">
        {loading && !snapshot ? (
          <div className="space-y-4">
            <div className="h-56 rounded-xl bg-stone-200 dark:bg-slate-900 animate-pulse" />
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="h-28 rounded-xl bg-stone-200 dark:bg-slate-900 animate-pulse" />
              <div className="h-28 rounded-xl bg-stone-200 dark:bg-slate-900 animate-pulse" />
              <div className="h-28 rounded-xl bg-stone-200 dark:bg-slate-900 animate-pulse" />
            </div>
          </div>
        ) : loadError && !snapshot ? (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-center space-y-3">
            <p className="text-sm font-medium text-rose-700 dark:text-rose-300">{loadError}</p>
            <button
              type="button"
              onClick={loadDashboard}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-rose-600 text-white hover:bg-rose-500 cursor-pointer"
            >
              Retry Connection
            </button>
          </div>
        ) : (
          snapshot && (
            <>
              {activeTab === 'signals' && (
                <SignalsTab
                  snapshot={snapshot}
                  selectedPair={selectedPair}
                  onSelectPair={setSelectedPair}
                  timeframe={timeframe}
                  onTimeframeChange={setTimeframe}
                  onManualTick={handleManualTick}
                  tickLoading={tickLoading}
                  streamConnected={streamConnected}
                  onToggleTheme={handleToggleTheme}
                  onTogglePushAlerts={handleTogglePushAlerts}
                  onInAppNotify={showInAppNotify}
                  recentAlerts={recentAlerts}
                />
              )}
              {activeTab === 'track-record' && <TrackRecordTab snapshot={snapshot} />}
              {activeTab === 'backtest' && <BacktestTab />}
              {activeTab === 'profile' && (
                <ProfileSettingsTab onTestAlert={handleTestAlert} onInAppNotify={showInAppNotify} />
              )}
            </>
          )
        )}
      </main>

      {/* Quiet Compliance Footer */}
      <footer className="border-t border-stone-200 dark:border-slate-800/80 py-5 px-4 sm:px-6 text-xs text-slate-500 dark:text-slate-400">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <span>Aurix Gold · XAU/USD &amp; XAG/USD Institutional Signal Engine</span>
          <span>Educational purposes only · Not financial advice · Past performance is not indicative of future results.</span>
        </div>
      </footer>

      {/* In-App Alert Toast Fallback (Color-coded for Entry / TP / SL) */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-4 right-4 z-50 max-w-sm rounded-lg border px-4 py-3 text-xs font-medium shadow-xl flex items-center justify-between gap-3 ${
            toast.tone === 'tp'
              ? 'border-emerald-500/60 bg-emerald-950 text-emerald-50'
              : toast.tone === 'sl'
                ? 'border-rose-500/60 bg-rose-950 text-rose-50'
                : toast.tone === 'entry'
                  ? 'border-amber-500/60 bg-slate-900 text-amber-50'
                  : 'border-slate-600/60 bg-slate-900 text-slate-100'
          }`}
        >
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Close alert"
            className="text-slate-300 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <FirebaseProvider>
        <AurixGoldApp />
      </FirebaseProvider>
    </ErrorBoundary>
  );
}
