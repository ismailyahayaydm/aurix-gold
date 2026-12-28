import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { FeedData, FeedId, MetalPair, PreferredSession, Timeframe, TradingSignal } from '../../lib/aurix/types';
import {
  auth,
  completeGoogleRedirectIfPending,
  db,
  handleFirestoreError,
  OperationType,
  testFirestoreConnection,
} from '../lib/firebase';

export const COVER_PRESETS = [
  {
    id: 'gold-bullion',
    label: '24K Gold Bullion',
    url: '/src/assets/images/cover_gold_bullion_1797239585186.jpg',
  },
  {
    id: 'silver-ingots',
    label: '999.9 Fine Silver',
    url: '/src/assets/images/cover_silver_ingots_1797239585047.jpg',
  },
  {
    id: 'trading-desk',
    label: 'London Dusk Desk',
    url: '/src/assets/images/cover_trading_desk_1797239585109.jpg',
  },
];

export const DEFAULT_AVATAR_URL = '/src/assets/images/avatar_aurix_trader_1797239584975.jpg';

export interface UserProfileData {
  uid: string;
  displayName: string;
  handle: string;
  bio: string;
  avatarUrl: string;
  coverUrl: string;
  preferredSession: PreferredSession;
  riskPercent: number;
  pushAlertsEnabled: boolean;
  theme: 'dark' | 'light';
}

export interface JournalEntryRecord {
  id: string;
  uid: string;
  signalId: string;
  pair: MetalPair;
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  riskPercent: number;
  status: TradingSignal['status'];
  outcomePoints: number;
  rMultiple: number;
  notes: string;
  timeframe: Timeframe;
  createdAtMs: number;
}

interface FirebaseContextValue {
  authReady: boolean;
  user: User | null;
  profile: UserProfileData;
  journal: JournalEntryRecord[];
  savingProfile: boolean;
  updateProfileSettings: (patch: Partial<Omit<UserProfileData, 'uid'>>) => Promise<void>;
  saveSignalToJournal: (signal: TradingSignal, notes?: string) => Promise<void>;
  syncJournalSignals: (signals: TradingSignal[]) => Promise<void>;
  updateJournalNotes: (entryId: string, notes: string) => Promise<void>;
  deleteJournalEntry: (entryId: string) => Promise<void>;
  mirrorFeedToFirestore: (feed: FeedData) => Promise<void>;
  hydrateBackendFromFirestore: () => Promise<number>;
}

const DEFAULT_PROFILE: UserProfileData = {
  uid: '',
  displayName: 'Institutional Desk',
  handle: 'aurix_desk',
  bio: 'Automated XAU/USD & XAG/USD Smart Money Concepts desk.',
  avatarUrl: DEFAULT_AVATAR_URL,
  coverUrl: COVER_PRESETS[0].url,
  preferredSession: 'BOTH',
  riskPercent: 1,
  pushAlertsEnabled: false,
  theme: 'dark',
};

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

function sanitizeHandle(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 40);
  return cleaned.length >= 2 ? cleaned : 'aurix_trader';
}

export const FirebaseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfileData>(() => {
    try {
      const savedTheme = localStorage.getItem('aurix_theme');
      const savedRisk = Number(localStorage.getItem('aurix_risk_pct'));
      return {
        ...DEFAULT_PROFILE,
        theme: savedTheme === 'light' ? 'light' : 'dark',
        riskPercent: Number.isFinite(savedRisk) && savedRisk >= 0.1 && savedRisk <= 10 ? savedRisk : 1,
      };
    } catch {
      return DEFAULT_PROFILE;
    }
  });
  const [journal, setJournal] = useState<JournalEntryRecord[]>([]);
  const [savingProfile, setSavingProfile] = useState(false);

  useEffect(() => {
    testFirestoreConnection();
    completeGoogleRedirectIfPending();

    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Ensure parent profile exists and subscribe to profile & journal when signed in
  useEffect(() => {
    if (!authReady || !user) {
      setJournal([]);
      return;
    }

    const uid = user.uid;
    const profileRef = doc(db, 'profiles', uid);
    let active = true;
    let unsubJournal: (() => void) | undefined;

    (async () => {
      try {
        const snap = await getDoc(profileRef);
        if (!active) return;

        if (!snap.exists()) {
          const baseName = (user.displayName || user.email?.split('@')[0] || 'Aurix Trader').slice(0, 80);
          const baseHandle = sanitizeHandle(user.email?.split('@')[0] || `trader_${uid.slice(0, 6)}`);
          const initialPayload = {
            uid,
            displayName: baseName,
            handle: baseHandle,
            bio: DEFAULT_PROFILE.bio,
            avatarUrl: user.photoURL && user.photoURL.startsWith('https://') ? user.photoURL.slice(0, 500) : DEFAULT_AVATAR_URL,
            coverUrl: COVER_PRESETS[0].url,
            preferredSession: 'BOTH' as PreferredSession,
            riskPercent: profile.riskPercent || 1,
            pushAlertsEnabled: false,
            theme: profile.theme || 'dark',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          await setDoc(profileRef, initialPayload);
          if (active) {
            setProfile({
              uid,
              displayName: initialPayload.displayName,
              handle: initialPayload.handle,
              bio: initialPayload.bio,
              avatarUrl: initialPayload.avatarUrl,
              coverUrl: initialPayload.coverUrl,
              preferredSession: initialPayload.preferredSession,
              riskPercent: initialPayload.riskPercent,
              pushAlertsEnabled: initialPayload.pushAlertsEnabled,
              theme: initialPayload.theme,
            });
          }
        } else {
          const data = snap.data();
          if (active && data) {
            setProfile({
              uid,
              displayName: String(data.displayName || DEFAULT_PROFILE.displayName),
              handle: String(data.handle || DEFAULT_PROFILE.handle),
              bio: String(data.bio || ''),
              avatarUrl: String(data.avatarUrl || DEFAULT_AVATAR_URL),
              coverUrl: String(data.coverUrl || COVER_PRESETS[0].url),
              preferredSession: (data.preferredSession as PreferredSession) || 'BOTH',
              riskPercent: Number(data.riskPercent ?? 1),
              pushAlertsEnabled: Boolean(data.pushAlertsEnabled),
              theme: data.theme === 'light' ? 'light' : 'dark',
            });
          }
        }

        // Subscribe to bounded trade journal subcollection (sorted client-side to avoid composite index requirement)
        const journalPath = `profiles/${uid}/journal`;
        const q = query(
          collection(db, 'profiles', uid, 'journal'),
          where('uid', '==', uid),
          limit(100),
        );
        unsubJournal = onSnapshot(
          q,
          (snapshot) => {
            const items: JournalEntryRecord[] = snapshot.docs
              .map((d) => {
                const data = d.data();
                const ts = data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now();
                return {
                  id: d.id,
                  uid: String(data.uid),
                  signalId: String(data.signalId),
                  pair: data.pair as MetalPair,
                  direction: data.direction as 'BUY' | 'SELL',
                  entryPrice: Number(data.entryPrice),
                  stopLoss: Number(data.stopLoss),
                  tp1: Number(data.tp1),
                  tp2: Number(data.tp2),
                  riskPercent: Number(data.riskPercent ?? 1),
                  status: data.status as TradingSignal['status'],
                  outcomePoints: Number(data.outcomePoints ?? 0),
                  rMultiple: Number(data.rMultiple ?? 0),
                  notes: String(data.notes ?? ''),
                  timeframe: (data.timeframe as Timeframe) || 'M15',
                  createdAtMs: ts,
                };
              })
              .sort((a, b) => b.createdAtMs - a.createdAtMs);
            setJournal(items);
          },
          (err) => {
            handleFirestoreError(err, OperationType.LIST, journalPath);
          },
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `profiles/${uid}`);
      }
    })();

    return () => {
      active = false;
      if (unsubJournal) unsubJournal();
    };
  }, [authReady, user]);

  const updateProfileSettings = useCallback(
    async (patch: Partial<Omit<UserProfileData, 'uid'>>) => {
      const next: UserProfileData = {
        ...profile,
        ...patch,
        displayName: (patch.displayName ?? profile.displayName).trim().slice(0, 80) || 'Aurix Trader',
        handle: sanitizeHandle(patch.handle ?? profile.handle),
        bio: (patch.bio ?? profile.bio).slice(0, 280),
        // Preserve avatarUrl explicitly when coverUrl or other settings change
        avatarUrl: (patch.avatarUrl !== undefined ? patch.avatarUrl : profile.avatarUrl).slice(0, 500),
        coverUrl: (patch.coverUrl !== undefined ? patch.coverUrl : profile.coverUrl).slice(0, 500),
        riskPercent: Math.min(10, Math.max(0.1, Number(patch.riskPercent ?? profile.riskPercent) || 1)),
      };

      setProfile(next);
      try {
        localStorage.setItem('aurix_theme', next.theme);
        localStorage.setItem('aurix_risk_pct', String(next.riskPercent));
      } catch {
        // Ignore storage restrictions
      }

      if (!user) return;
      setSavingProfile(true);
      const path = `profiles/${user.uid}`;
      try {
        await updateDoc(doc(db, 'profiles', user.uid), {
          displayName: next.displayName,
          handle: next.handle,
          bio: next.bio,
          avatarUrl: next.avatarUrl,
          coverUrl: next.coverUrl,
          preferredSession: next.preferredSession,
          riskPercent: next.riskPercent,
          pushAlertsEnabled: next.pushAlertsEnabled,
          theme: next.theme,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      } finally {
        setSavingProfile(false);
      }
    },
    [profile, user],
  );

  const saveSignalToJournal = useCallback(
    async (signal: TradingSignal, notes: string = '') => {
      if (!user) {
        throw new Error('Sign in on the Profile & Settings tab to save trades to your Firestore Journal.');
      }
      const uid = user.uid;
      const entryId = signal.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      const path = `profiles/${uid}/journal/${entryId}`;
      try {
        const ref = doc(db, 'profiles', uid, 'journal', entryId);
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            notes: notes.slice(0, 1000),
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            uid,
            signalId: entryId.slice(0, 100),
            pair: signal.pair,
            direction: signal.direction,
            entryPrice: signal.entryPrice,
            stopLoss: signal.stopLoss,
            tp1: signal.tp1,
            tp2: signal.tp2,
            riskPercent: profile.riskPercent,
            status: signal.status,
            outcomePoints: signal.outcomePoints,
            rMultiple: signal.rMultiple,
            notes: notes.slice(0, 1000),
            timeframe: signal.timeframe,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, path);
      }
    },
    [profile.riskPercent, user],
  );

  const syncJournalSignals = useCallback(
    async (signals: TradingSignal[]) => {
      if (!user || journal.length === 0 || signals.length === 0) return;
      const terminal = new Set<TradingSignal['status']>(['TP2_HIT', 'SL_HIT', 'EXPIRED', 'SETTLED']);
      const bySafeId = new Map<string, TradingSignal>();
      for (const s of signals) {
        const safeId = s.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
        bySafeId.set(safeId, s);
      }

      for (const entry of journal) {
        if (terminal.has(entry.status)) continue;
        const live = bySafeId.get(entry.signalId);
        if (!live) continue;
        const statusChanged = live.status !== entry.status;
        const slChanged = Math.abs(live.stopLoss - entry.stopLoss) > 1e-6;
        const rChanged = Math.abs(live.rMultiple - entry.rMultiple) > 1e-4;
        const ptsChanged = Math.abs(live.outcomePoints - entry.outcomePoints) > 1e-4;
        if (!statusChanged && !slChanged && !rChanged && !ptsChanged) continue;

        const path = `profiles/${user.uid}/journal/${entry.id}`;
        try {
          await updateDoc(doc(db, 'profiles', user.uid, 'journal', entry.id), {
            status: live.status,
            outcomePoints: live.outcomePoints,
            rMultiple: live.rMultiple,
            stopLoss: live.stopLoss,
            notes: entry.notes,
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          console.warn(`Journal lifecycle sync skipped for ${path}:`, err);
        }
      }
    },
    [journal, user],
  );

  const updateJournalNotes = useCallback(
    async (entryId: string, notes: string) => {
      if (!user) return;
      const path = `profiles/${user.uid}/journal/${entryId}`;
      try {
        await updateDoc(doc(db, 'profiles', user.uid, 'journal', entryId), {
          notes: notes.slice(0, 1000),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [user],
  );

  const deleteJournalEntry = useCallback(
    async (entryId: string) => {
      if (!user) return;
      const path = `profiles/${user.uid}/journal/${entryId}`;
      try {
        await deleteDoc(doc(db, 'profiles', user.uid, 'journal', entryId));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    },
    [user],
  );

  const mirrorFeedToFirestore = useCallback(
    async (feed: FeedData) => {
      if (!user || !feed.bars.length) return;
      const uid = user.uid;
      const path = `profiles/${uid}/candle_cache/${feed.feedId}`;
      const boundedBars = feed.bars.slice(-1800).map((b) => ({
        t: b.t,
        o: b.o,
        h: b.h,
        l: b.l,
        c: b.c,
      }));
      try {
        await setDoc(doc(db, 'profiles', uid, 'candle_cache', feed.feedId), {
          uid,
          feedId: feed.feedId,
          pair: feed.pair,
          interval: feed.interval,
          source: feed.source.slice(0, 40),
          barCount: boundedBars.length,
          bars: boundedBars,
          syncedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, path);
      }
    },
    [user],
  );

  const hydrateBackendFromFirestore = useCallback(async (): Promise<number> => {
    if (!user) return 0;
    const uid = user.uid;
    const path = `profiles/${uid}/candle_cache`;
    try {
      const q = query(collection(db, 'profiles', uid, 'candle_cache'), where('uid', '==', uid), limit(8));
      const snap = await getDocs(q);
      let hydrated = 0;
      for (const d of snap.docs) {
        const data = d.data();
        if (!Array.isArray(data.bars) || data.bars.length === 0) continue;
        await fetch('/api/backtest/hydrate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            feedId: data.feedId as FeedId,
            pair: data.pair,
            interval: data.interval,
            bars: data.bars,
          }),
        });
        hydrated += 1;
      }
      return hydrated;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  }, [user]);

  const value = useMemo(
    () => ({
      authReady,
      user,
      profile,
      journal,
      savingProfile,
      updateProfileSettings,
      saveSignalToJournal,
      syncJournalSignals,
      updateJournalNotes,
      deleteJournalEntry,
      mirrorFeedToFirestore,
      hydrateBackendFromFirestore,
    }),
    [
      authReady,
      user,
      profile,
      journal,
      savingProfile,
      updateProfileSettings,
      saveSignalToJournal,
      syncJournalSignals,
      updateJournalNotes,
      deleteJournalEntry,
      mirrorFeedToFirestore,
      hydrateBackendFromFirestore,
    ],
  );

  return <FirebaseContext.Provider value={value}>{children}</FirebaseContext.Provider>;
};

export function useFirebase() {
  const ctx = useContext(FirebaseContext);
  if (!ctx) throw new Error('useFirebase must be used inside FirebaseProvider');
  return ctx;
}
