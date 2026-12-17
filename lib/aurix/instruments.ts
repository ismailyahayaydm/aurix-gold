import type { FeedId, FeedInterval, MetalPair, PairSpec, SignalDirection, UsdBias } from './types.js';

export const METAL_PAIRS: MetalPair[] = ['XAU/USD', 'XAG/USD'];

export const PAIR_SPECS: Record<MetalPair, PairSpec> = {
  'XAU/USD': {
    pair: 'XAU/USD',
    name: 'Gold Spot',
    symbol: 'XAUUSD',
    decimals: 2,
    pipSize: 0.1,
    minStopBuffer: 2.5,
    obImpulseDefault: 1.5,
    obImpulseAdaptive: 1.3,
    minWickPctA: 0.32,
    minWickPctB: 0.23,
    spreadAllowance: 0.45,
    slippagePoints: 0.15,
    minBosDisplacementAtrM5: 0.82,
    minBosDisplacementAtrM15: 0.68,
    minFvgAtrRatioM5: 0.24,
    minFvgAtrRatioM15: 0.19,
    fvgSpreadMultiplier: 1.5,
    yahooTickers: ['GC=F', 'XAUUSD=X'],
    twelveDataSymbol: 'XAU/USD',
    swissquotePair: ['XAU', 'USD'],
    tradingViewSymbols: ['OANDA:XAUUSD', 'TVC:GOLD'],
  },
  'XAG/USD': {
    pair: 'XAG/USD',
    name: 'Silver Spot',
    symbol: 'XAGUSD',
    decimals: 3,
    pipSize: 0.01,
    minStopBuffer: 0.12,
    obImpulseDefault: 1.45,
    obImpulseAdaptive: 1.25,
    minWickPctA: 0.3,
    minWickPctB: 0.21,
    spreadAllowance: 0.06,
    slippagePoints: 0.015,
    minBosDisplacementAtrM5: 0.78,
    minBosDisplacementAtrM15: 0.65,
    minFvgAtrRatioM5: 0.22,
    minFvgAtrRatioM15: 0.18,
    fvgSpreadMultiplier: 1.4,
    yahooTickers: ['SI=F', 'XAGUSD=X'],
    twelveDataSymbol: 'XAG/USD',
    swissquotePair: ['XAG', 'USD'],
    tradingViewSymbols: ['OANDA:XAGUSD', 'TVC:SILVER'],
  },
};

export const ALL_FEEDS: { feedId: FeedId; pair: MetalPair; interval: FeedInterval }[] = [
  { feedId: 'XAU_USD_4h', pair: 'XAU/USD', interval: '4h' },
  { feedId: 'XAU_USD_1h', pair: 'XAU/USD', interval: '1h' },
  { feedId: 'XAU_USD_15min', pair: 'XAU/USD', interval: '15min' },
  { feedId: 'XAU_USD_5min', pair: 'XAU/USD', interval: '5min' },
  { feedId: 'XAG_USD_4h', pair: 'XAG/USD', interval: '4h' },
  { feedId: 'XAG_USD_1h', pair: 'XAG/USD', interval: '1h' },
  { feedId: 'XAG_USD_15min', pair: 'XAG/USD', interval: '15min' },
  { feedId: 'XAG_USD_5min', pair: 'XAG/USD', interval: '5min' },
];

export function roundPrice(pair: MetalPair, price: number): number {
  const factor = Math.pow(10, PAIR_SPECS[pair].decimals);
  return Math.round(price * factor) / factor;
}

export function formatPrice(pair: MetalPair, price: number): string {
  return price.toFixed(PAIR_SPECS[pair].decimals);
}

export function pointsToPips(pair: MetalPair, points: number): number {
  return Math.round((points / PAIR_SPECS[pair].pipSize) * 10) / 10;
}

export function getUsdBias(direction: SignalDirection): UsdBias {
  return direction === 'BUY' ? 'USD_SHORT' : 'USD_LONG';
}

export function isValidMetalPair(value: unknown): value is MetalPair {
  return value === 'XAU/USD' || value === 'XAG/USD';
}

export function isValidFeedId(value: unknown): value is FeedId {
  return ALL_FEEDS.some((f) => f.feedId === value);
}
