export type MetalPair = 'XAU/USD' | 'XAG/USD';

export type SignalDirection = 'BUY' | 'SELL';

export type UsdBias = 'USD_LONG' | 'USD_SHORT';

export type Timeframe = 'M5' | 'M15' | 'H1' | 'H4';

export type EntryTimeframe = 'M5' | 'M15';

export type SignalTier = 'TIER_A_REVERSAL' | 'TIER_B_CONTINUATION';

export type ExecutionMode = 'MARKET' | 'PENDING_LIMIT';

export type FeedInterval = '4h' | '1h' | '15min' | '5min';

export type FeedId =
  | 'XAU_USD_4h'
  | 'XAU_USD_1h'
  | 'XAU_USD_15min'
  | 'XAU_USD_5min'
  | 'XAG_USD_4h'
  | 'XAG_USD_1h'
  | 'XAG_USD_15min'
  | 'XAG_USD_5min';

export type SignalStatus =
  | 'PENDING'
  | 'ACTIVE'
  | 'TP1_HIT'
  | 'TP2_HIT'
  | 'SL_HIT'
  | 'EXPIRED'
  | 'SETTLED';

export type PreferredSession = 'LONDON' | 'NEW_YORK' | 'BOTH';

export type TradingSessionBucket = 'LONDON' | 'LONDON_NY_OVERLAP' | 'NEW_YORK';

export type Filter4Classification =
  | 'M15 CONFIRMED'
  | 'M5 CONFIRMED'
  | 'WAITING FOR M5 BOS'
  | 'WAITING FOR FVG'
  | 'INVALID SETUP';

export type BacktestMode =
  | 'MODE_A_M15_ONLY'
  | 'MODE_B_M5_WITH_M15_CONTEXT'
  | 'MODE_C_M15_WITH_M5_REFINEMENT';

export interface PairSpec {
  pair: MetalPair;
  name: string;
  symbol: string;
  decimals: number;
  pipSize: number;
  minStopBuffer: number;
  obImpulseDefault: number;
  obImpulseAdaptive: number;
  minWickPctA: number;
  minWickPctB: number;
  spreadAllowance: number;
  slippagePoints: number;
  minBosDisplacementAtrM5: number;
  minBosDisplacementAtrM15: number;
  minFvgAtrRatioM5: number;
  minFvgAtrRatioM15: number;
  fvgSpreadMultiplier: number;
  yahooTickers: string[];
  twelveDataSymbol: string;
  swissquotePair: [string, string];
  tradingViewSymbols: string[];
}

export interface LiveQuote {
  pair: MetalPair;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  spreadPips: number;
  changePct: number;
  source: 'swissquote' | 'tradingview' | 'yahoo' | 'cached';
  timestamp: number;
}

export interface OhlcBar {
  t: number; // unix epoch ms
  o: number;
  h: number;
  l: number;
  c: number;
  v?: number;
}

export interface FeedData {
  feedId: FeedId;
  pair: MetalPair;
  interval: FeedInterval;
  source: 'twelvedata' | 'yahoo' | 'cached';
  barCount: number;
  bars: OhlcBar[];
  syncedAt: number;
}

export interface FeedStatus {
  feedId: FeedId;
  pair: MetalPair;
  interval: FeedInterval;
  cached: boolean;
  barCount: number;
  source: string;
  syncedAt: number | null;
}

export interface NewsEvent {
  id: string;
  title: string;
  currency: 'USD';
  impact: 'HIGH';
  category: 'CPI' | 'NFP' | 'FOMC' | 'PCE' | 'GDP';
  timestampMs: number;
  isoTime: string;
  inBlackout: boolean;
  cancelPendingWindow: boolean;
  minutesAway: number;
}

export interface MarketHoursState {
  isOpen: boolean;
  session: 'LONDON' | 'NEW_YORK' | 'LONDON_NY_OVERLAP' | 'CLOSED_ROLLOVER' | 'CLOSED_WEEKEND';
  gmtTimeFormatted: string;
  nextOpenIso: string | null;
  reason: string;
}

export interface FilterResult {
  id: 1 | 2 | 3 | 4 | 5;
  name: string;
  passed: boolean;
  summary: string;
  detail: string;
  bias?: SignalDirection | 'NEUTRAL';
  classification?: Filter4Classification;
  entryTimeframe?: EntryTimeframe | null;
  signalTier?: SignalTier;
}

export interface ChartAnnotations {
  ema50H4: number | null;
  ema200H4: number | null;
  h1Atr: number;
  m15Atr: number;
  m5Atr: number;
  entryTimeframe: EntryTimeframe | null;
  filter4Classification: Filter4Classification;
  orderBlock: {
    high: number;
    low: number;
    direction: SignalDirection;
    touches: number;
    impulseRatio: number;
    timestampMs: number;
  } | null;
  liquiditySweep: {
    sweptLevel: number;
    direction: SignalDirection;
    timestampMs: number;
  } | null;
  fvg: {
    top: number;
    bottom: number;
    midpoint: number;
    direction: SignalDirection;
    timeframe: EntryTimeframe;
    timestampMs: number;
  } | null;
}

export interface PairEvaluation {
  pair: MetalPair;
  filters: FilterResult[];
  allPassed: boolean;
  bias: SignalDirection | 'NEUTRAL';
  usdBias: UsdBias | null;
  filter4Classification: Filter4Classification;
  entryTimeframe: EntryTimeframe | null;
  signalTier: SignalTier;
  annotations: ChartAnnotations;
  proposedSetup: {
    direction: SignalDirection;
    timeframe: EntryTimeframe;
    entryPrice: number;
    stopLoss: number;
    tp1: number;
    tp2: number;
    riskDistance: number;
    slBuffer: number;
    fvgTimestampMs: number;
    executionMode?: ExecutionMode;
  } | null;
  blockedReason: string | null;
  evaluatedAt: number;
}

export interface TradingSignal {
  id: string;
  pair: MetalPair;
  direction: SignalDirection;
  usdBias: UsdBias;
  status: SignalStatus;
  entryPrice: number;
  stopLoss: number;
  initialStopLoss: number;
  tp1: number;
  tp2: number;
  riskPoints: number;
  slBuffer: number;
  movedToBreakeven: boolean;
  outcomePoints: number;
  rMultiple: number;
  timeframe: Timeframe;
  entryTimeframe?: EntryTimeframe;
  classification?: Filter4Classification;
  signalTier?: SignalTier;
  executionMode?: ExecutionMode;
  fvgTimestampMs?: number;
  createdAt: number;
  activatedAt: number | null;
  tp1HitAt?: number | null;
  closedAt: number | null;
  expiresAt: number;
  closeReason: string | null;
  filtersSnapshot: FilterResult[];
}

export interface UsdLockState {
  USD_LONG: { locked: boolean; signalId: string | null; pair: MetalPair | null };
  USD_SHORT: { locked: boolean; signalId: string | null; pair: MetalPair | null };
}

export interface TrackRecordStats {
  totalTrades: number;
  activeOrPendingCount: number;
  tp1HitCount?: number;
  wins: number;
  losses: number;
  breakevens: number;
  expiredPending: number;
  winRatePct: number;
  totalPoints: number;
  totalPips: number;
  avgRR: number;
  profitFactor: number;
  equityCurve: { index: number; timestamp: number; cumulativeR: number; cumulativePoints: number; label: string }[];
}

export interface DailyRiskState {
  utcDate: string;
  signalsToday: number;
  maxSignalsPerDay: number | null;
  slHitsToday: number;
  maxSlHitsPerDay: number;
  halted: boolean;
}

export interface DashboardSnapshot {
  quotes: Record<MetalPair, LiveQuote>;
  candles: Record<MetalPair, Record<Timeframe, OhlcBar[]>>;
  evaluations: Record<MetalPair, PairEvaluation>;
  signals: TradingSignal[];
  trackRecord: TrackRecordStats;
  usdLock: UsdLockState;
  marketHours: MarketHoursState;
  newsGuard: {
    inBlackout: boolean;
    cancelPendingWindow: boolean;
    activeEvent: NewsEvent | null;
    upcomingEvents: NewsEvent[];
  };
  dailyRisk: DailyRiskState;
  lastTickAt: number;
}

export interface BacktestTrade {
  id: string;
  pair: MetalPair;
  direction: SignalDirection;
  usdBias: UsdBias;
  entryTimeframe: EntryTimeframe;
  signalTier: SignalTier;
  executionMode?: ExecutionMode;
  session: TradingSessionBucket;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  spreadPoints: number;
  slippagePoints: number;
  status: 'TP2_HIT' | 'TP1_BE' | 'SL_HIT' | 'SETTLED';
  rMultiple: number;
  points: number;
  pips: number;
}

export interface BacktestPairSummary {
  pair: MetalPair;
  trades: number;
  wins: number;
  losses: number;
  breakevens: number;
  winRatePct: number;
  expectancyR: number;
  falseBreakoutRatePct: number;
  totalR: number;
  totalPoints: number;
  totalPips: number;
  profitFactor: number;
}

export interface BacktestSessionSummary {
  session: TradingSessionBucket;
  trades: number;
  wins: number;
  losses: number;
  breakevens: number;
  winRatePct: number;
  expectancyR: number;
  profitFactor: number;
  totalR: number;
}

export interface BacktestMetricsSummary {
  mode: BacktestMode;
  label: string;
  totalTrades: number;
  wins: number;
  losses: number;
  breakevens: number;
  winRatePct: number;
  avgRR: number;
  expectancyR: number;
  profitFactor: number;
  totalR: number;
  maxDrawdownR: number;
  totalPoints: number;
  falseBreakoutRatePct: number;
  m5Trades: number;
  m15Trades: number;
  tierATrades?: number;
  tierBTrades?: number;
}

export interface BacktestResult {
  runAt: number;
  strategyMode: BacktestMode;
  feedsUsed: number;
  totalBarsScanned: number;
  trades: BacktestTrade[];
  summary: BacktestMetricsSummary;
  perPair: Record<MetalPair, BacktestPairSummary>;
  perSession: Record<TradingSessionBucket, BacktestSessionSummary>;
  outOfSample: {
    splitTimestamp: number;
    inSample: Omit<BacktestMetricsSummary, 'mode' | 'label'>;
    outOfSample: Omit<BacktestMetricsSummary, 'mode' | 'label'>;
  };
  comparison?: Record<BacktestMode, BacktestMetricsSummary>;
  filterRejections: {
    filter1H4Trend: number;
    filter2H1OrderBlock: number;
    filter3LiquiditySweep: number;
    filter4BosFvg: number;
    filter5SessionNewsCap: number;
    usdCorrelationLock: number;
  };
  equityCurve: { index: number; timestamp: number; cumulativeR: number; pair: MetalPair }[];
}
