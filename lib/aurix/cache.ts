import fs from 'fs';
import path from 'path';
import type { BacktestResult, FeedData, FeedId, LiveQuote, MetalPair, TradingSignal } from './types.js';

// Writable cache root inside /tmp (works in both local Express and Vercel Serverless)
const CACHE_ROOT = path.resolve('/tmp', 'aurix-gold-cache');
const FEEDS_DIR = path.join(CACHE_ROOT, 'feeds');
const SIGNALS_FILE = path.join(CACHE_ROOT, 'signals.json');
const QUOTES_FILE = path.join(CACHE_ROOT, 'quotes.json');
const BACKTEST_FILE = path.join(CACHE_ROOT, 'backtest.json');
const TD_RATE_FILE = path.join(CACHE_ROOT, 'twelvedata_last_req.json');

interface MemoryStore {
  quotes: Partial<Record<MetalPair, LiveQuote>>;
  feeds: Partial<Record<FeedId, FeedData>>;
  signals: TradingSignal[] | null;
  backtest: BacktestResult | null;
  lastTwelveDataReqMs: number;
}

const mem: MemoryStore = {
  quotes: {},
  feeds: {},
  signals: null,
  backtest: null,
  lastTwelveDataReqMs: 0,
};

function ensureDirs(): void {
  try {
    fs.mkdirSync(FEEDS_DIR, { recursive: true });
  } catch {
    // Ignore read-only environments gracefully; memory cache remains active
  }
}

export function readCachedQuotes(): Partial<Record<MetalPair, LiveQuote>> {
  if (Object.keys(mem.quotes).length > 0) return mem.quotes;
  try {
    if (fs.existsSync(QUOTES_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(QUOTES_FILE, 'utf8'));
      mem.quotes = parsed || {};
    }
  } catch {
    // Ignore corrupt cache
  }
  return mem.quotes;
}

export function writeCachedQuotes(quotes: Partial<Record<MetalPair, LiveQuote>>): void {
  mem.quotes = { ...mem.quotes, ...quotes };
  ensureDirs();
  try {
    fs.writeFileSync(QUOTES_FILE, JSON.stringify(mem.quotes));
  } catch {
    // Best-effort tmp write
  }
}

export function readCachedFeed(feedId: FeedId): FeedData | null {
  if (mem.feeds[feedId]) return mem.feeds[feedId]!;
  try {
    const file = path.join(FEEDS_DIR, `${feedId}.json`);
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as FeedData;
      if (parsed && Array.isArray(parsed.bars)) {
        mem.feeds[feedId] = parsed;
        return parsed;
      }
    }
  } catch {
    // Ignore corrupt feed file
  }
  return null;
}

export function writeCachedFeed(feed: FeedData): void {
  mem.feeds[feed.feedId] = feed;
  ensureDirs();
  try {
    const safeFile = path.resolve(FEEDS_DIR, `${feed.feedId}.json`);
    if (safeFile.startsWith(FEEDS_DIR + path.sep)) {
      fs.writeFileSync(safeFile, JSON.stringify(feed));
    }
  } catch {
    // Best-effort tmp write
  }
}

export function readSignals(): TradingSignal[] {
  if (mem.signals !== null) return mem.signals;
  try {
    if (fs.existsSync(SIGNALS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SIGNALS_FILE, 'utf8'));
      if (Array.isArray(parsed)) {
        mem.signals = parsed;
        return parsed;
      }
    }
  } catch {
    // Ignore corrupt file
  }
  mem.signals = [];
  return [];
}

export function writeSignals(signals: TradingSignal[]): void {
  mem.signals = signals;
  ensureDirs();
  try {
    fs.writeFileSync(SIGNALS_FILE, JSON.stringify(signals));
  } catch {
    // Best-effort tmp write
  }
}

export function readCachedBacktest(): BacktestResult | null {
  if (mem.backtest) return mem.backtest;
  try {
    if (fs.existsSync(BACKTEST_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(BACKTEST_FILE, 'utf8')) as BacktestResult;
      if (parsed && Array.isArray(parsed.trades)) {
        mem.backtest = parsed;
        return parsed;
      }
    }
  } catch {
    // Ignore
  }
  return null;
}

export function writeCachedBacktest(result: BacktestResult): void {
  mem.backtest = result;
  ensureDirs();
  try {
    fs.writeFileSync(BACKTEST_FILE, JSON.stringify(result));
  } catch {
    // Best-effort tmp write
  }
}

export function getLastTwelveDataRequestMs(): number {
  if (mem.lastTwelveDataReqMs > 0) return mem.lastTwelveDataReqMs;
  try {
    if (fs.existsSync(TD_RATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(TD_RATE_FILE, 'utf8'));
      if (typeof parsed?.ts === 'number') {
        mem.lastTwelveDataReqMs = parsed.ts;
        return parsed.ts;
      }
    }
  } catch {
    // Ignore
  }
  return 0;
}

export function markTwelveDataRequestMs(ts: number = Date.now()): void {
  mem.lastTwelveDataReqMs = ts;
  ensureDirs();
  try {
    fs.writeFileSync(TD_RATE_FILE, JSON.stringify({ ts }));
  } catch {
    // Best-effort tmp write
  }
}
