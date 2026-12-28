import fs from 'fs';
import path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';
import { backtestToCsv, getLatestBacktestOrEmpty, runWalkForwardBacktest } from './backtester.js';
import { readCachedFeed, writeCachedFeed, writeSignals } from './cache.js';
import { getMarketHoursState } from './calendar.js';
import { runTickEvaluation, syncLiveSignalOutcomes } from './engine.js';
import { ALL_FEEDS, isValidFeedId, isValidMetalPair } from './instruments.js';
import { getFeedBars, getLiveQuotes } from './marketData.js';
import type { FeedId, FeedStatus, OhlcBar } from './types.js';

export interface ApiRequest extends IncomingMessage {
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
}

export interface ApiResponse extends ServerResponse {
  status?: (code: number) => ApiResponse;
  json?: (data: unknown) => void;
  send?: (data: unknown) => void;
}

export function sendJson(res: ApiResponse, statusCode: number, payload: unknown): void {
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    const r = res.status(statusCode);
    if (typeof r.json === 'function') {
      r.json(payload);
      return;
    }
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

export async function parseBody(req: ApiRequest): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === 'object') {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return await new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

export async function handleHealth(_req: ApiRequest, res: ApiResponse): Promise<void> {
  const marketHours = getMarketHoursState();
  sendJson(res, 200, {
    ok: true,
    service: 'Aurix Gold Institutional Engine',
    pairs: ['XAU/USD', 'XAG/USD'],
    marketOpen: marketHours.isOpen,
    session: marketHours.session,
    twelveDataConfigured: Boolean(process.env.TWELVEDATA_API_KEY?.trim()),
    timestamp: Date.now(),
  });
}

export async function handleQuotes(_req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    const now = Date.now();
    const quotes = await getLiveQuotes();
    const synced = syncLiveSignalOutcomes(quotes, now);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    sendJson(res, 200, {
      quotes,
      marketHours: synced.marketHours,
      newsGuard: synced.newsGuard,
      usdLock: synced.usdLock,
      dailyRisk: synced.dailyRisk,
      trackRecord: synced.trackRecord,
      signals: synced.signals,
      timestamp: now,
    });
  } catch {
    sendJson(res, 500, { error: 'Failed to retrieve live metal quotes' });
  }
}

export async function handleQuotesStream(req: ApiRequest, res: ApiResponse): Promise<void> {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  let closed = false;
  req.on('close', () => {
    closed = true;
  });

  let lastSignalsSignature = '';

  const pushTick = async () => {
    if (closed) return;
    try {
      const now = Date.now();
      const quotes = await getLiveQuotes();
      const synced = syncLiveSignalOutcomes(quotes, now);
      const quotePayload = JSON.stringify({
        quotes,
        marketHours: synced.marketHours,
        newsGuard: synced.newsGuard,
        usdLock: synced.usdLock,
        dailyRisk: synced.dailyRisk,
        timestamp: now,
      });
      res.write(`event: quote\ndata: ${quotePayload}\n\n`);

      const sigSignature = synced.signals
        .slice(0, 20)
        .map((s) => `${s.id}:${s.status}:${s.stopLoss}:${s.rMultiple}`)
        .join('|');
      if (synced.changed || sigSignature !== lastSignalsSignature) {
        lastSignalsSignature = sigSignature;
        const sigPayload = JSON.stringify({
          signals: synced.signals,
          trackRecord: synced.trackRecord,
          usdLock: synced.usdLock,
          dailyRisk: synced.dailyRisk,
          timestamp: now,
        });
        res.write(`event: signals\ndata: ${sigPayload}\n\n`);
      }
    } catch {
      res.write(`event: ping\ndata: ${JSON.stringify({ timestamp: Date.now() })}\n\n`);
    }
  };

  res.write('retry: 2500\n\n');
  await pushTick();

  // In serverless environments close cleanly after ~48s so EventSource auto-reconnects gracefully
  const isServerless = Boolean(process.env.VERCEL);
  const startedAt = Date.now();
  const interval = setInterval(async () => {
    if (closed || (isServerless && Date.now() - startedAt > 48_000)) {
      clearInterval(interval);
      if (!closed) res.end();
      return;
    }
    await pushTick();
  }, 2000);
}

export async function handleDashboard(_req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const snapshot = await runTickEvaluation(Date.now());
    sendJson(res, 200, snapshot);
  } catch {
    sendJson(res, 500, { error: 'Failed to build dashboard state' });
  }
}

export async function handleTick(_req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const snapshot = await runTickEvaluation(Date.now());
    sendJson(res, 200, {
      ok: true,
      snapshot,
      checkedAt: snapshot.lastTickAt,
    });
  } catch {
    sendJson(res, 500, { error: 'Failed to execute 1-minute tick check' });
  }
}

export async function handleBacktestFeeds(_req: ApiRequest, res: ApiResponse): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const feeds: FeedStatus[] = ALL_FEEDS.map((f) => {
    const cached = readCachedFeed(f.feedId);
    return {
      feedId: f.feedId,
      pair: f.pair,
      interval: f.interval,
      cached: Boolean(cached && cached.bars.length > 0),
      barCount: cached?.barCount ?? 0,
      source: cached?.source ?? 'none',
      syncedAt: cached?.syncedAt ?? null,
    };
  });
  const syncedCount = feeds.filter((f) => f.cached).length;
  sendJson(res, 200, {
    feeds,
    syncedCount,
    totalFeeds: ALL_FEEDS.length,
  });
}

export async function handleBacktestSync(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    const body = await parseBody(req);
    const requestedFeed = body.feedId;
    const force = body.force === true;

    let targetFeedId: FeedId | undefined;
    if (requestedFeed !== undefined) {
      if (!isValidFeedId(requestedFeed)) {
        sendJson(res, 400, { error: 'Invalid feedId specified' });
        return;
      }
      targetFeedId = requestedFeed;
    } else {
      const nextUnsynced = ALL_FEEDS.find((f) => {
        const c = readCachedFeed(f.feedId);
        return !c || c.bars.length === 0 || force;
      });
      targetFeedId = nextUnsynced?.feedId ?? ALL_FEEDS[0].feedId;
    }

    const { feed, cooldownRemainingMs } = await getFeedBars(targetFeedId, {
      forceRefresh: force,
      preferTwelveData: true,
    });

    const statuses: FeedStatus[] = ALL_FEEDS.map((f) => {
      const cached = readCachedFeed(f.feedId);
      return {
        feedId: f.feedId,
        pair: f.pair,
        interval: f.interval,
        cached: Boolean(cached && cached.bars.length > 0),
        barCount: cached?.barCount ?? 0,
        source: cached?.source ?? 'none',
        syncedAt: cached?.syncedAt ?? null,
      };
    });

    sendJson(res, 200, {
      ok: true,
      syncedFeed: feed,
      syncedCount: statuses.filter((s) => s.cached).length,
      totalFeeds: ALL_FEEDS.length,
      feeds: statuses,
      cooldownRemainingMs,
    });
  } catch {
    sendJson(res, 500, { error: 'Failed to sync historical feed' });
  }
}

export async function handleBacktestHydrate(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    const body = await parseBody(req);
    const feedId = body.feedId;
    const pair = body.pair;
    const interval = body.interval;
    const barsRaw = body.bars;

    if (!isValidFeedId(feedId) || !isValidMetalPair(pair)) {
      sendJson(res, 400, { error: 'Invalid feedId or metal pair' });
      return;
    }
    if (interval !== '4h' && interval !== '1h' && interval !== '15min' && interval !== '5min') {
      sendJson(res, 400, { error: 'Invalid interval' });
      return;
    }
    if (!Array.isArray(barsRaw) || barsRaw.length > 2500) {
      sendJson(res, 400, { error: 'Bars must be an array of at most 2500 OHLC items' });
      return;
    }

    const sanitizedBars: OhlcBar[] = [];
    for (const item of barsRaw) {
      if (!item || typeof item !== 'object') continue;
      const b = item as Record<string, unknown>;
      const t = Number(b.t);
      const o = Number(b.o);
      const h = Number(b.h);
      const l = Number(b.l);
      const c = Number(b.c);
      if (
        Number.isFinite(t) &&
        Number.isFinite(o) &&
        Number.isFinite(h) &&
        Number.isFinite(l) &&
        Number.isFinite(c) &&
        o > 0 &&
        h >= l
      ) {
        sanitizedBars.push({ t, o, h, l, c, v: Number(b.v ?? 0) });
      }
    }

    writeCachedFeed({
      feedId,
      pair,
      interval,
      source: 'cached',
      barCount: sanitizedBars.length,
      bars: sanitizedBars,
      syncedAt: Date.now(),
    });

    sendJson(res, 200, { ok: true, feedId, barCount: sanitizedBars.length });
  } catch {
    sendJson(res, 500, { error: 'Failed to hydrate candle cache' });
  }
}

export async function handleBacktestRun(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const body = await parseBody(req);
    const rawMode = String(body.strategyMode || 'MODE_B_M5_WITH_M15_CONTEXT');
    const mode =
      rawMode === 'MODE_A_M15_ONLY' ||
      rawMode === 'MODE_B_M5_WITH_M15_CONTEXT' ||
      rawMode === 'MODE_C_M15_WITH_M5_REFINEMENT'
        ? rawMode
        : 'MODE_B_M5_WITH_M15_CONTEXT';
    const compareAll = body.compareAll !== false;
    const result = await runWalkForwardBacktest(mode, compareAll);
    sendJson(res, 200, result);
  } catch {
    sendJson(res, 500, { error: 'Walk-forward backtest execution failed' });
  }
}

export async function handleBacktestCsv(_req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    const result = getLatestBacktestOrEmpty() ?? (await runWalkForwardBacktest());
    const csv = backtestToCsv(result);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="aurix-gold-backtest.csv"');
    res.end(csv);
  } catch {
    sendJson(res, 500, { error: 'Failed to export backtest CSV' });
  }
}

export async function handleReset(_req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    writeSignals([]);
    try {
      const backtestFile = path.resolve('/tmp', 'aurix-gold-cache', 'backtest.json');
      if (fs.existsSync(backtestFile)) fs.unlinkSync(backtestFile);
    } catch {}
    sendJson(res, 200, { success: true, message: 'History and track record reset successfully.' });
  } catch {
    sendJson(res, 500, { error: 'Failed to reset history' });
  }
}
