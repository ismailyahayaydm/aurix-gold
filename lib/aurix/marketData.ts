import {
  getLastTwelveDataRequestMs,
  markTwelveDataRequestMs,
  readCachedFeed,
  readCachedQuotes,
  writeCachedFeed,
  writeCachedQuotes,
} from './cache.js';
import { ALL_FEEDS, METAL_PAIRS, PAIR_SPECS, pointsToPips, roundPrice } from './instruments.js';
import type { FeedData, FeedId, FeedInterval, LiveQuote, MetalPair, OhlcBar, Timeframe } from './types.js';

const TWELVEDATA_MIN_GAP_MS = 10_000; // Strictly space TwelveData requests 10s apart (max 6 RPM)

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs: number = 6500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'User-Agent': 'AurixGold-Engine/1.0',
        Accept: 'application/json',
        ...(init.headers || {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Primary Quote Source: Swissquote BBO Interbank Feed
 */
async function fetchSwissquoteBbo(pair: MetalPair): Promise<LiveQuote | null> {
  const [base, quote] = PAIR_SPECS[pair].swissquotePair;
  const url = `https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/${base}/${quote}`;
  try {
    const res = await fetchWithTimeout(url, {}, 5000);
    if (!res.ok) return null;
    const data = (await res.json()) as Array<{
      ts?: number;
      spreadProfilePrices?: Array<{ spreadProfile?: string; bid?: number; ask?: number }>;
    }>;
    if (!Array.isArray(data) || data.length === 0) return null;

    for (const venue of data) {
      const profiles = venue?.spreadProfilePrices;
      if (!Array.isArray(profiles) || profiles.length === 0) continue;
      const preferred =
        profiles.find((p) => p.spreadProfile === 'premium' || p.spreadProfile === 'prime') || profiles[0];
      const bid = Number(preferred?.bid);
      const ask = Number(preferred?.ask);
      if (Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid) {
        const mid = roundPrice(pair, (bid + ask) / 2);
        const spread = roundPrice(pair, ask - bid);
        const cached = readCachedQuotes()[pair];
        const refMid = cached?.mid && cached.mid > 0 ? cached.mid : mid;
        const changePct = Number((((mid - refMid) / refMid) * 100).toFixed(3));
        return {
          pair,
          bid: roundPrice(pair, bid),
          ask: roundPrice(pair, ask),
          mid,
          spread,
          spreadPips: pointsToPips(pair, spread),
          changePct: Number.isFinite(changePct) ? changePct : 0,
          source: 'swissquote',
          timestamp: Date.now(),
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Fallback 1: TradingView Scanner
 */
async function fetchTradingViewQuotes(): Promise<Partial<Record<MetalPair, LiveQuote>>> {
  const out: Partial<Record<MetalPair, LiveQuote>> = {};
  try {
    const res = await fetchWithTimeout(
      'https://scanner.tradingview.com/cfd/scan',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbols: { tickers: ['OANDA:XAUUSD', 'TVC:GOLD', 'OANDA:XAGUSD', 'TVC:SILVER'] },
          columns: ['close', 'change'],
        }),
      },
      5000,
    );
    if (!res.ok) return out;
    const json = (await res.json()) as { data?: Array<{ s?: string; d?: [number, number] }> };
    for (const row of json.data || []) {
      const ticker = row.s || '';
      const price = Number(row.d?.[0]);
      const chg = Number(row.d?.[1] ?? 0);
      if (!Number.isFinite(price) || price <= 0) continue;
      const pair: MetalPair | null =
        ticker.includes('XAU') || ticker.includes('GOLD')
          ? 'XAU/USD'
          : ticker.includes('XAG') || ticker.includes('SILVER')
            ? 'XAG/USD'
            : null;
      if (!pair || out[pair]) continue;
      const halfSpread = pair === 'XAU/USD' ? 0.18 : 0.015;
      const bid = roundPrice(pair, price - halfSpread);
      const ask = roundPrice(pair, price + halfSpread);
      out[pair] = {
        pair,
        bid,
        ask,
        mid: roundPrice(pair, price),
        spread: roundPrice(pair, ask - bid),
        spreadPips: pointsToPips(pair, ask - bid),
        changePct: Number(chg.toFixed(2)),
        source: 'tradingview',
        timestamp: Date.now(),
      };
    }
  } catch {
    // Ignore
  }
  return out;
}

/**
 * Fallback 2: Yahoo Finance Quote (GC=F / XAUUSD=X and SI=F / XAGUSD=X)
 */
async function fetchYahooQuote(pair: MetalPair): Promise<LiveQuote | null> {
  for (const ticker of PAIR_SPECS[pair].yahooTickers) {
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1m&range=1d`;
      const res = await fetchWithTimeout(url, {}, 5500);
      if (!res.ok) continue;
      const json = (await res.json()) as {
        chart?: {
          result?: Array<{
            meta?: { regularMarketPrice?: number; chartPreviousClose?: number };
          }>;
        };
      };
      const meta = json.chart?.result?.[0]?.meta;
      const price = Number(meta?.regularMarketPrice);
      if (!Number.isFinite(price) || price <= 0) continue;
      const prev = Number(meta?.chartPreviousClose || price);
      const halfSpread = pair === 'XAU/USD' ? 0.2 : 0.015;
      const bid = roundPrice(pair, price - halfSpread);
      const ask = roundPrice(pair, price + halfSpread);
      return {
        pair,
        bid,
        ask,
        mid: roundPrice(pair, price),
        spread: roundPrice(pair, ask - bid),
        spreadPips: pointsToPips(pair, ask - bid),
        changePct: prev > 0 ? Number((((price - prev) / prev) * 100).toFixed(2)) : 0,
        source: 'yahoo',
        timestamp: Date.now(),
      };
    } catch {
      continue;
    }
  }
  return null;
}

export async function getLiveQuotes(): Promise<Record<MetalPair, LiveQuote>> {
  const cached = readCachedQuotes();
  const result: Partial<Record<MetalPair, LiveQuote>> = {};

  // 1. Try Swissquote BBO in parallel for both metals
  const [xauSq, xagSq] = await Promise.all([fetchSwissquoteBbo('XAU/USD'), fetchSwissquoteBbo('XAG/USD')]);
  if (xauSq) result['XAU/USD'] = xauSq;
  if (xagSq) result['XAG/USD'] = xagSq;

  // 2. TradingView fallback if any pair missed
  if (!result['XAU/USD'] || !result['XAG/USD']) {
    const tv = await fetchTradingViewQuotes();
    if (!result['XAU/USD'] && tv['XAU/USD']) result['XAU/USD'] = tv['XAU/USD'];
    if (!result['XAG/USD'] && tv['XAG/USD']) result['XAG/USD'] = tv['XAG/USD'];
  }

  // 3. Yahoo Finance fallback if still missing
  for (const pair of METAL_PAIRS) {
    if (!result[pair]) {
      const yq = await fetchYahooQuote(pair);
      if (yq) result[pair] = yq;
    }
  }

  // 4. Cached or feed-derived fallback if offline
  for (const pair of METAL_PAIRS) {
    if (!result[pair]) {
      if (cached[pair]) {
        result[pair] = { ...cached[pair]!, source: 'cached', timestamp: Date.now() };
      } else {
        const feed = readCachedFeed(pair === 'XAU/USD' ? 'XAU_USD_15min' : 'XAG_USD_15min');
        const lastBar = feed?.bars[feed.bars.length - 1];
        const mid = lastBar?.c ?? (pair === 'XAU/USD' ? 2650.0 : 30.5);
        const halfSpread = pair === 'XAU/USD' ? 0.2 : 0.015;
        result[pair] = {
          pair,
          bid: roundPrice(pair, mid - halfSpread),
          ask: roundPrice(pair, mid + halfSpread),
          mid: roundPrice(pair, mid),
          spread: roundPrice(pair, halfSpread * 2),
          spreadPips: pointsToPips(pair, halfSpread * 2),
          changePct: 0,
          source: 'cached',
          timestamp: Date.now(),
        };
      }
    }
  }

  writeCachedQuotes(result);
  return result as Record<MetalPair, LiveQuote>;
}

/**
 * Resamples 1h OHLC bars cleanly into 4h UTC buckets
 */
export function resample1hTo4h(bars1h: OhlcBar[]): OhlcBar[] {
  const buckets = new Map<number, OhlcBar>();
  const fourHoursMs = 4 * 3600_000;
  for (const b of bars1h) {
    const bucketTs = Math.floor(b.t / fourHoursMs) * fourHoursMs;
    const existing = buckets.get(bucketTs);
    if (!existing) {
      buckets.set(bucketTs, { t: bucketTs, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v ?? 0 });
    } else {
      existing.h = Math.max(existing.h, b.h);
      existing.l = Math.min(existing.l, b.l);
      existing.c = b.c;
      existing.v = (existing.v ?? 0) + (b.v ?? 0);
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.t - b.t);
}

/**
 * Zero-Warmup OHLC Fallback: Yahoo Finance historical bars (5m, 15m, 1h, and resampled 4h)
 */
async function fetchYahooOhlc(pair: MetalPair, interval: FeedInterval): Promise<OhlcBar[]> {
  const yahooInterval =
    interval === '5min' ? '5m' : interval === '15min' ? '15m' : '1h';
  const yahooRange =
    interval === '5min' ? '30d' : interval === '15min' ? '60d' : interval === '1h' ? '180d' : '730d';
  const maxBars = interval === '5min' ? 6500 : interval === '15min' ? 2500 : 1800;

  for (const ticker of PAIR_SPECS[pair].yahooTickers) {
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
        ticker,
      )}?interval=${yahooInterval}&range=${yahooRange}`;
      const res = await fetchWithTimeout(url, {}, 8500);
      if (!res.ok) continue;
      const json = (await res.json()) as {
        chart?: {
          result?: Array<{
            timestamp?: number[];
            indicators?: {
              quote?: Array<{
                open?: Array<number | null>;
                high?: Array<number | null>;
                low?: Array<number | null>;
                close?: Array<number | null>;
                volume?: Array<number | null>;
              }>;
            };
          }>;
        };
      };

      const item = json.chart?.result?.[0];
      const tsList = item?.timestamp || [];
      const q = item?.indicators?.quote?.[0];
      if (!tsList.length || !q) continue;

      const bars: OhlcBar[] = [];
      for (let i = 0; i < tsList.length; i++) {
        const o = q.open?.[i];
        const h = q.high?.[i];
        const l = q.low?.[i];
        const c = q.close?.[i];
        if (o == null || h == null || l == null || c == null) continue;
        if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue;
        bars.push({
          t: tsList[i] * 1000,
          o: roundPrice(pair, o),
          h: roundPrice(pair, h),
          l: roundPrice(pair, l),
          c: roundPrice(pair, c),
          v: Number(q.volume?.[i] ?? 0),
        });
      }

      if (bars.length < 30) continue;
      const finalBars = interval === '4h' ? resample1hTo4h(bars) : bars;
      return finalBars.slice(-maxBars);
    } catch {
      continue;
    }
  }
  return [];
}

/**
 * TwelveData staggered fetcher (strictly >= 10s apart; never exceeds 6 RPM)
 */
async function fetchTwelveDataOhlc(
  pair: MetalPair,
  interval: FeedInterval,
  respectCooldownOnly: boolean = false,
): Promise<{ bars: OhlcBar[]; rateLimited: boolean; cooldownRemainingMs: number }> {
  const apiKey = process.env.TWELVEDATA_API_KEY?.trim();
  if (!apiKey) {
    return { bars: [], rateLimited: false, cooldownRemainingMs: 0 };
  }

  const now = Date.now();
  const elapsed = now - getLastTwelveDataRequestMs();
  if (elapsed < TWELVEDATA_MIN_GAP_MS) {
    const remaining = TWELVEDATA_MIN_GAP_MS - elapsed;
    if (respectCooldownOnly) {
      return { bars: [], rateLimited: true, cooldownRemainingMs: remaining };
    }
    await new Promise((r) => setTimeout(r, remaining));
  }

  markTwelveDataRequestMs(Date.now());
  try {
    const symbol = PAIR_SPECS[pair].twelveDataSymbol;
    const outputsize = interval === '5min' ? 2000 : interval === '15min' ? 1200 : 1000;
    const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(
      symbol,
    )}&interval=${interval}&outputsize=${outputsize}&format=JSON&apikey=${encodeURIComponent(apiKey)}`;

    const res = await fetchWithTimeout(url, {}, 9000);
    if (!res.ok) return { bars: [], rateLimited: res.status === 429, cooldownRemainingMs: TWELVEDATA_MIN_GAP_MS };

    const json = (await res.json()) as {
      status?: string;
      code?: number;
      values?: Array<{ datetime: string; open: string; high: string; low: string; close: string; volume?: string }>;
    };

    if (json.code === 429 || json.status === 'error' || !Array.isArray(json.values)) {
      return { bars: [], rateLimited: json.code === 429, cooldownRemainingMs: TWELVEDATA_MIN_GAP_MS };
    }

    const bars: OhlcBar[] = json.values
      .map((v) => {
        const ts = Date.parse(v.datetime.replace(' ', 'T') + (v.datetime.includes('Z') ? '' : 'Z'));
        const o = Number(v.open);
        const h = Number(v.high);
        const l = Number(v.low);
        const c = Number(v.close);
        if (!Number.isFinite(ts) || !Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) {
          return null;
        }
        return {
          t: ts,
          o: roundPrice(pair, o),
          h: roundPrice(pair, h),
          l: roundPrice(pair, l),
          c: roundPrice(pair, c),
          v: Number(v.volume ?? 0),
        } as OhlcBar;
      })
      .filter((b): b is OhlcBar => b !== null)
      .sort((a, b) => a.t - b.t);

    return { bars, rateLimited: false, cooldownRemainingMs: TWELVEDATA_MIN_GAP_MS };
  } catch {
    return { bars: [], rateLimited: false, cooldownRemainingMs: TWELVEDATA_MIN_GAP_MS };
  }
}

export async function getFeedBars(
  feedId: FeedId,
  options: { forceRefresh?: boolean; preferTwelveData?: boolean } = {},
): Promise<{ feed: FeedData; cooldownRemainingMs: number }> {
  const meta = ALL_FEEDS.find((f) => f.feedId === feedId);
  if (!meta) {
    throw new Error(`Unsupported feedId: ${feedId}`);
  }

  const cached = readCachedFeed(feedId);
  const ttlMs =
    meta.interval === '5min'
      ? 2 * 60_000
      : meta.interval === '15min'
        ? 4 * 60_000
        : meta.interval === '1h'
          ? 12 * 60_000
          : 30 * 60_000;
  if (cached && cached.bars.length > 50 && !options.forceRefresh && Date.now() - cached.syncedAt < ttlMs) {
    return { feed: cached, cooldownRemainingMs: 0 };
  }

  let bars: OhlcBar[] = [];
  let source: FeedData['source'] = 'yahoo';
  let cooldownRemainingMs = 0;

  if (options.preferTwelveData && process.env.TWELVEDATA_API_KEY?.trim()) {
    const td = await fetchTwelveDataOhlc(meta.pair, meta.interval, true);
    cooldownRemainingMs = td.cooldownRemainingMs;
    if (td.bars.length >= 50) {
      bars = td.bars;
      source = 'twelvedata';
    }
  }

  if (bars.length < 50) {
    bars = await fetchYahooOhlc(meta.pair, meta.interval);
    source = 'yahoo';
  }

  if (bars.length < 50 && cached && cached.bars.length > 0) {
    return { feed: cached, cooldownRemainingMs };
  }

  const feedData: FeedData = {
    feedId,
    pair: meta.pair,
    interval: meta.interval,
    source,
    barCount: bars.length,
    bars,
    syncedAt: Date.now(),
  };

  if (bars.length > 0) {
    writeCachedFeed(feedData);
  }
  return { feed: feedData, cooldownRemainingMs };
}

/**
 * Fetches all 4 timeframes (M5, M15, H1, H4) for a MetalPair and folds the live Bid/Ask mid price
 * into the rightmost forming candle tick-by-tick.
 */
export async function getPairMultiTimeframeCandles(
  pair: MetalPair,
  liveQuote?: LiveQuote,
): Promise<Record<Timeframe, OhlcBar[]>> {
  const prefix = pair === 'XAU/USD' ? 'XAU_USD' : 'XAG_USD';
  const [f5, f15, f1h, f4h] = await Promise.all([
    getFeedBars(`${prefix}_5min` as FeedId),
    getFeedBars(`${prefix}_15min` as FeedId),
    getFeedBars(`${prefix}_1h` as FeedId),
    getFeedBars(`${prefix}_4h` as FeedId),
  ]);

  const applyLiveTick = (bars: OhlcBar[], bucketMs: number): OhlcBar[] => {
    if (!bars.length || !liveQuote) return bars;
    const copy = bars.slice(-160);
    const mid = liveQuote.mid;
    const nowBucket = Math.floor(liveQuote.timestamp / bucketMs) * bucketMs;
    const last = copy[copy.length - 1];
    if (last.t >= nowBucket) {
      copy[copy.length - 1] = {
        ...last,
        h: roundPrice(pair, Math.max(last.h, mid)),
        l: roundPrice(pair, Math.min(last.l, mid)),
        c: roundPrice(pair, mid),
      };
    } else {
      copy.push({
        t: nowBucket,
        o: last.c,
        h: roundPrice(pair, Math.max(last.c, mid)),
        l: roundPrice(pair, Math.min(last.c, mid)),
        c: roundPrice(pair, mid),
        v: 0,
      });
    }
    return copy;
  };

  return {
    M5: applyLiveTick(f5.feed.bars, 5 * 60_000),
    M15: applyLiveTick(f15.feed.bars, 15 * 60_000),
    H1: applyLiveTick(f1h.feed.bars, 3600_000),
    H4: applyLiveTick(f4h.feed.bars, 4 * 3600_000),
  };
}
