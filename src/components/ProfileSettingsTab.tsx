import React, { useEffect, useState } from 'react';
import { Bell, LogIn, LogOut, Save, Trash2 } from 'lucide-react';
import { formatPrice } from '../../lib/aurix/instruments';
import type { PreferredSession } from '../../lib/aurix/types';
import {
  auth,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithGoogleWithFallback,
  signOut,
} from '../lib/firebase';
import { COVER_PRESETS, DEFAULT_AVATAR_URL, useFirebase } from './FirebaseProvider';

interface ProfileSettingsTabProps {
  onTestAlert: () => Promise<void>;
  onInAppNotify: (msg: string) => void;
}

export const ProfileSettingsTab: React.FC<ProfileSettingsTabProps> = ({ onTestAlert, onInAppNotify }) => {
  const {
    user,
    profile,
    journal,
    savingProfile,
    updateProfileSettings,
    updateJournalNotes,
    deleteJournalEntry,
  } = useFirebase();

  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [displayName, setDisplayName] = useState(profile.displayName);
  const [handle, setHandle] = useState(profile.handle);
  const [bio, setBio] = useState(profile.bio);
  const [avatarUrl, setAvatarUrl] = useState(profile.avatarUrl);
  const [coverUrl, setCoverUrl] = useState(profile.coverUrl);
  const [customCoverInput, setCustomCoverInput] = useState('');
  const [preferredSession, setPreferredSession] = useState<PreferredSession>(profile.preferredSession);
  const [riskPercent, setRiskPercent] = useState<number>(profile.riskPercent);
  const [editingNotes, setEditingNotes] = useState<Record<string, string>>({});
  const [avatarError, setAvatarError] = useState(false);

  useEffect(() => {
    setDisplayName(profile.displayName);
    setHandle(profile.handle);
    setBio(profile.bio);
    setAvatarUrl(profile.avatarUrl);
    setCoverUrl(profile.coverUrl);
    setPreferredSession(profile.preferredSession);
    setRiskPercent(profile.riskPercent);
    setAvatarError(false);
  }, [profile]);

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      if (authMode === 'signup') {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        await sendEmailVerification(cred.user).catch(() => {});
        onInAppNotify('Account created. Verification email sent if enabled.');
      } else {
        await signInWithEmailAndPassword(auth, email.trim(), password);
        onInAppNotify('Signed in to Aurix Gold.');
      }
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/operation-not-allowed') {
        setAuthError(
          'Email/Password sign-in must be enabled in Firebase Console -> Authentication -> Sign-in method -> Email/Password.',
        );
      } else {
        setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleGoogleAuth = async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      const cred = await signInWithGoogleWithFallback();
      if (cred?.user) {
        onInAppNotify(`Signed in with Google (${cred.user.email || 'Account'}).`);
      }
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/unauthorized-domain') {
        setAuthError(
          `Add "${window.location.hostname}" to Firebase Console -> Authentication -> Settings -> Authorized domains to enable Google Sign-In on this domain.`,
        );
      } else if (code === 'auth/popup-closed-by-user') {
        setAuthError('Google sign-in popup was closed before completing.');
      } else {
        setAuthError(err instanceof Error ? err.message : 'Google Sign-In failed.');
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await updateProfileSettings({
        displayName,
        handle,
        bio,
        avatarUrl,
        coverUrl,
        preferredSession,
        riskPercent,
      });
      onInAppNotify('Profile & risk preferences saved.');
    } catch (err) {
      onInAppNotify(err instanceof Error ? err.message : 'Failed to save profile.');
    }
  };

  const handleSelectCoverPreset = async (presetUrl: string) => {
    setCoverUrl(presetUrl);
    // Explicitly preserve current avatarUrl when switching cover photos
    await updateProfileSettings({ coverUrl: presetUrl, avatarUrl });
    onInAppNotify('Cover theme updated while preserving avatar.');
  };

  const handleApplyCustomCover = async () => {
    const trimmed = customCoverInput.trim();
    if (!trimmed.startsWith('https://')) {
      onInAppNotify('Custom cover URL must start with https://');
      return;
    }
    setCoverUrl(trimmed);
    await updateProfileSettings({ coverUrl: trimmed, avatarUrl });
    onInAppNotify('Custom HTTPS cover photo saved.');
  };

  const handleToggleBrowserPush = async () => {
    const next = !profile.pushAlertsEnabled;
    if (next && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      await Notification.requestPermission().catch(() => {});
    }
    await updateProfileSettings({ pushAlertsEnabled: next });
    onInAppNotify(next ? 'Signal alerts enabled (OS push + in-app banner).' : 'Signal alerts paused.');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">Profile &amp; Settings</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Account authentication, session &amp; risk calibration, push alerts, and Firestore Trade Journal.
          </p>
        </div>

        {user && (
          <button
            type="button"
            onClick={() => signOut(auth)}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-stone-300 dark:border-slate-700 hover:bg-stone-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out ({user.email || 'Trader'})
          </button>
        )}
      </div>

      {/* Authentication Card when signed out */}
      {!user && (
        <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="space-y-3">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Sign in to Sync Profile, Trade Journal &amp; Feed Cache
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Connect your Firebase account to persist custom risk settings, Trade Journal annotations, and historical
              candle caches across devices.
            </p>
            <button
              type="button"
              onClick={handleGoogleAuth}
              disabled={authBusy}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white transition-colors cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              Continue with Google
            </button>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Uses popup authentication with automatic redirect fallback.
            </p>
          </div>

          <form onSubmit={handleEmailAuth} className="space-y-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setAuthMode('signin')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                  authMode === 'signin'
                    ? 'bg-slate-900 text-white dark:bg-slate-800'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                Email Sign In
              </button>
              <button
                type="button"
                onClick={() => setAuthMode('signup')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                  authMode === 'signup'
                    ? 'bg-slate-900 text-white dark:bg-slate-800'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                Create Account
              </button>
            </div>

            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="trader@domain.com"
              className="w-full px-3 py-2 text-sm rounded-lg border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password (min 6 chars)"
              className="w-full px-3 py-2 text-sm rounded-lg border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />

            {authError && <p className="text-xs text-rose-600 dark:text-rose-400">{authError}</p>}

            <button
              type="submit"
              disabled={authBusy}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-stone-300 dark:border-slate-700 hover:bg-stone-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100 transition-colors cursor-pointer"
            >
              {authMode === 'signin' ? 'Sign In with Email' : 'Create Account'}
            </button>
          </form>
        </section>
      )}

      {/* Profile Identity + Risk & Session Preferences */}
      <form
        onSubmit={handleSaveProfile}
        className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-6"
      >
        <div className="flex flex-wrap items-center gap-4">
          {!avatarError ? (
            <img
              src={avatarUrl || DEFAULT_AVATAR_URL}
              alt={displayName}
              referrerPolicy="no-referrer"
              onError={() => setAvatarError(true)}
              className="w-16 h-16 rounded-full object-cover border border-stone-300 dark:border-slate-700"
            />
          ) : (
            <div className="w-16 h-16 rounded-full bg-amber-600/20 border border-amber-500/40 flex items-center justify-center text-lg font-bold text-amber-500">
              {displayName.slice(0, 2).toUpperCase()}
            </div>
          )}
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{displayName}</h2>
            <p className="text-xs font-mono text-slate-500 dark:text-slate-400">@{handle}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="space-y-1.5 text-xs">
            <span className="font-medium text-slate-700 dark:text-slate-300">Display Name</span>
            <input
              type="text"
              maxLength={80}
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1.5 text-xs">
            <span className="font-medium text-slate-700 dark:text-slate-300">Handle</span>
            <input
              type="text"
              maxLength={40}
              required
              pattern="^[a-zA-Z0-9_.\-]+$"
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1.5 text-xs md:col-span-2">
            <span className="font-medium text-slate-700 dark:text-slate-300">Trader Bio</span>
            <textarea
              rows={2}
              maxLength={280}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1.5 text-xs">
            <span className="font-medium text-slate-700 dark:text-slate-300">Avatar Image URL (preserved across cover changes)</span>
            <input
              type="text"
              maxLength={500}
              value={avatarUrl}
              onChange={(e) => {
                setAvatarError(false);
                setAvatarUrl(e.target.value);
              }}
              className="w-full px-3 py-2 text-sm rounded-lg border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1.5 text-xs">
            <span className="font-medium text-slate-700 dark:text-slate-300">Preferred Trading Session</span>
            <select
              value={preferredSession}
              onChange={(e) => setPreferredSession(e.target.value as PreferredSession)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              <option value="LONDON">LONDON (06:00–16:00 GMT)</option>
              <option value="NEW_YORK">NEW YORK (13:00–22:00 GMT)</option>
              <option value="BOTH">BOTH (Full 06:00–22:00 GMT)</option>
            </select>
          </label>
        </div>

        {/* Order Execution Mode */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-stone-200 dark:border-slate-800">
          <div>
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">Order Execution Mode</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              All confirmed signals execute immediately as Market Orders at live Bid/Ask so setups do not expire waiting for pullbacks.
            </p>
          </div>
          <span className="px-3 py-1.5 text-xs font-semibold rounded-md border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
            Market Order (Immediate)
          </span>
        </div>

        {/* Customizable Risk / Trade (%) */}
        <div className="space-y-2 pt-2 border-t border-stone-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="risk-input" className="text-sm font-medium text-slate-900 dark:text-slate-100">
              Risk / Trade (%)
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              {[0.5, 1, 2, 3, 5].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setRiskPercent(pct)}
                  className={`px-2.5 py-1 text-xs font-mono rounded-md border transition-colors cursor-pointer ${
                    riskPercent === pct
                      ? 'border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-400'
                      : 'border-stone-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {pct}%
                </button>
              ))}
              <input
                id="risk-input"
                type="number"
                min={0.1}
                max={10}
                step={0.1}
                value={riskPercent}
                onChange={(e) => setRiskPercent(Number(e.target.value))}
                className="w-20 px-2.5 py-1 text-xs font-mono tabular-nums rounded-md border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>
        </div>

        {/* Cover Photo Presets + Custom HTTPS URL */}
        <div className="space-y-3 pt-2 border-t border-stone-200 dark:border-slate-800">
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">Cover Photo Presets</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {COVER_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectCoverPreset(preset.url)}
                className={`group relative overflow-hidden rounded-lg border text-left transition-colors cursor-pointer ${
                  coverUrl === preset.url
                    ? 'border-amber-500 ring-1 ring-amber-500'
                    : 'border-stone-200 dark:border-slate-800'
                }`}
              >
                <img
                  src={preset.url}
                  alt={preset.label}
                  referrerPolicy="no-referrer"
                  className="w-full h-24 object-cover"
                />
                <div className="p-2 text-xs font-medium text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-900">
                  {preset.label}
                </div>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="url"
              value={customCoverInput}
              onChange={(e) => setCustomCoverInput(e.target.value)}
              placeholder="https://example.com/custom-bullion-cover.jpg"
              className="flex-1 min-w-[240px] px-3 py-2 text-xs rounded-lg border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
            <button
              type="button"
              onClick={handleApplyCustomCover}
              className="px-3 py-2 text-xs font-medium rounded-lg border border-stone-300 dark:border-slate-700 hover:bg-stone-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 cursor-pointer"
            >
              Apply HTTPS Cover
            </button>
          </div>
        </div>

        {/* Push Notification Settings */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-stone-200 dark:border-slate-800">
          <div>
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">Push Notification Alerts</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              OS push notifications (desktop &amp; mobile PWA) plus in-app alerts for New Entries, TP1 Hit (SL to Break-Even), TP2 Hit, and Stop-Loss Hit.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleToggleBrowserPush}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-stone-300 dark:border-slate-700 hover:bg-stone-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100 cursor-pointer"
            >
              <Bell className="w-3.5 h-3.5 text-amber-500" />
              {profile.pushAlertsEnabled ? 'Disable Push' : 'Enable Push'}
            </button>
            <button
              type="button"
              onClick={onTestAlert}
              className="px-3 py-2 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white cursor-pointer"
            >
              Test Alert
            </button>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingProfile}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white transition-colors cursor-pointer"
          >
            <Save className="w-4 h-4" />
            {savingProfile ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </form>

      {/* Firestore-Persisted Trade Journal */}
      <section className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Firestore Trade Journal</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Saved XAU/USD and XAG/USD signals persisted to your private Firestore profile.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">{journal.length} entries</span>
        </div>

        {!user ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Sign in above to view and save Trade Journal entries.
          </p>
        ) : journal.length === 0 ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Your Trade Journal is empty. Click "Save to Journal" on any signal card in the Signals tab.
          </p>
        ) : (
          <div className="space-y-3">
            {journal.map((entry) => {
              const draftNote = editingNotes[entry.id] ?? entry.notes;
              return (
                <div
                  key={entry.id}
                  className="rounded-lg border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-slate-950/60 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-3 text-sm">
                      <span className="font-bold text-slate-900 dark:text-slate-100">{entry.pair}</span>
                      <span className={entry.direction === 'BUY' ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : 'text-rose-600 dark:text-rose-400 font-semibold'}>
                        {entry.direction}
                      </span>
                      <span
                        className={`text-xs font-semibold ${
                          entry.status === 'TP2_HIT' || entry.status === 'TP1_HIT' || (entry.status === 'SETTLED' && entry.rMultiple > 0)
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : entry.status === 'SL_HIT'
                              ? 'text-rose-600 dark:text-rose-400'
                              : entry.status === 'ACTIVE'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {entry.status === 'TP1_HIT'
                          ? 'TP1 HIT · RUNNER'
                          : entry.status === 'SETTLED' && entry.rMultiple >= 0.75
                            ? 'TP1 + BE'
                            : entry.status.replace('_', ' ')}
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        · Risk {entry.riskPercent}%
                        {entry.rMultiple !== 0
                          ? ` · ${entry.rMultiple > 0 ? '+' : ''}${entry.rMultiple.toFixed(2)}R`
                          : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => deleteJournalEntry(entry.id)}
                      aria-label={`Delete journal entry ${entry.signalId}`}
                      className="p-1.5 text-slate-400 hover:text-rose-500 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    <span>Entry {formatPrice(entry.pair, entry.entryPrice)}</span>
                    <span>
                      {Math.abs(entry.stopLoss - entry.entryPrice) < 1e-6 && (entry.status === 'TP1_HIT' || entry.rMultiple > 0)
                        ? `SL (BE) ${formatPrice(entry.pair, entry.stopLoss)}`
                        : `SL ${formatPrice(entry.pair, entry.stopLoss)}`}
                    </span>
                    <span>TP1 {formatPrice(entry.pair, entry.tp1)}</span>
                    <span>TP2 {formatPrice(entry.pair, entry.tp2)}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      maxLength={1000}
                      value={draftNote}
                      onChange={(e) => setEditingNotes((prev) => ({ ...prev, [entry.id]: e.target.value }))}
                      placeholder="Execution notes, confluence observations..."
                      className="flex-1 min-w-[220px] px-3 py-1.5 text-xs rounded-md border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        await updateJournalNotes(entry.id, draftNote);
                        onInAppNotify('Journal note saved.');
                      }}
                      className="px-3 py-1.5 text-xs font-medium rounded-md border border-stone-300 dark:border-slate-700 hover:bg-stone-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 cursor-pointer"
                    >
                      Save Note
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
