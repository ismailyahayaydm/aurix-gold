import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import type { DashboardSnapshot, LiveQuote, MarketHoursState, MetalPair, Timeframe, UsdLockState } from '../lib/aurix/types';
import { BacktestTab } from './components/BacktestTab';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FirebaseProvider, useFirebase } from './components/FirebaseProvider';
import { ProfileSettingsTab } from './components/ProfileSettingsTab';
import { OfflineIndicator } from './components/PWAControls';
import { SignalsTab } from './components/SignalsTab';
import { TrackRecordTab } from './components/TrackRecordTab';

type ActiveTab = 'signals' | 'track-record' | 'backtest' | 'profile';

function AurixGoldApp() {
  const { user, profile, updateProfileSettings } = useFirebase();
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
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const knownSignalIdsRef = useRef<Set<string>>(new Set());
  const toastTimerRef = useRef<number | null>(null);

  // Sync Tailwind v4 dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (profile.theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
  }, [profile.theme]);

  const showInAppNotify = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMessage(null), 5000);
  }, []);

  const dispatchSignalAlert = useCallback(
    async (title: string, body: string) => {
      showInAppNotify(`${title} — ${body}`);
      if (profile.pushAlertsEnabled && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification(title, { body, icon: '/pwa-192x192.png' });
        } catch {
          // In-app fallback already displayed
        }
      }
    },
    [profile.pushAlertsEnabled, showInAppNotify],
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

      // Alert on newly detected live signals
      if (knownSignalIdsRef.current.size > 0) {
        for (const sig of data.signals) {
          if (!knownSignalIdsRef.current.has(sig.id)) {
            dispatchSignalAlert(
              `Aurix Gold · ${sig.pair} ${sig.direction} (${sig.entryTimeframe || sig.timeframe} · ${sig.signalTier === 'TIER_B_CONTINUATION' ? 'Tier B' : 'Tier A'})`,
              `Entry ${sig.entryPrice} · SL ${sig.stopLoss}`,
            );
          }
        }
      }
      knownSignalIdsRef.current = new Set(data.signals.map((s) => s.id));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to reach Aurix Gold engine');
    } finally {
      setLoading(false);
    }
  }, [dispatchSignalAlert]);

  useEffect(() => {
    loadDashboard();
    // Refresh full MTF structure & signals every 60 seconds
    const interval = setInterval(loadDashboard, 60_000);
    return () => clearInterval(interval);
  }, [loadDashboard]);

  // 2-Second SSE Live Quote Stream with automatic 2.2s GET /api/quotes fallback polling
  useEffect(() => {
    let es: EventSource | null = null;
    let pollTimer: number | null = null;
    let closed = false;

    const applyQuoteUpdate = (payload: {
      quotes: Record<MetalPair, LiveQuote>;
      marketHours: MarketHoursState;
      newsGuard: DashboardSnapshot['newsGuard'];
      usdLock: UsdLockState;
    }) => {
      setSnapshot((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          quotes: payload.quotes,
          marketHours: payload.marketHours,
          newsGuard: payload.newsGuard,
          usdLock: payload.usdLock,
        };
      });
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
  }, []);

  const handleManualTick = async () => {
    setTickLoading(true);
    try {
      const res = await fetch('/api/tick', { method: 'POST' });
      if (res.ok) {
        const json = (await res.json()) as { snapshot: DashboardSnapshot };
        setSnapshot(json.snapshot);
        showInAppNotify('1-minute tick check completed across XAU/USD and XAG/USD.');
      }
    } catch {
      showInAppNotify('Tick check failed — retrying on next interval.');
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
    showInAppNotify(next ? 'Signal alerts enabled.' : 'Signal alerts muted.');
  };

  const handleTestAlert = async () => {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      await Notification.requestPermission().catch(() => {});
    }
    const price = snapshot?.quotes[selectedPair].mid ?? '';
    await dispatchSignalAlert(`Aurix Gold Test Alert · ${selectedPair}`, `Live mark ${price} · Alerts operational.`);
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

      {/* In-App Alert Toast Fallback */}
      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-4 right-4 z-50 max-w-sm rounded-lg border border-amber-500/40 bg-slate-900 text-slate-100 px-4 py-3 text-xs font-medium shadow-xl flex items-center justify-between gap-3"
        >
          <span>{toastMessage}</span>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            aria-label="Close alert"
            className="text-slate-400 hover:text-white cursor-pointer"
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
