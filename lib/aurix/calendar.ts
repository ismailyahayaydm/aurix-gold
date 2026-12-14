import type { MarketHoursState, NewsEvent } from './types.js';

/**
 * Evaluates institutional Metals session window:
 * Opens 06:00 GMT and closes 22:00 GMT (Monday - Friday).
 * Outside 06:00-22:00 GMT (daily rollover 22:00-06:00 GMT or weekends): closed.
 */
export function getMarketHoursState(nowMs: number = Date.now()): MarketHoursState {
  const date = new Date(nowMs);
  const day = date.getUTCDay(); // 0 Sun, 6 Sat
  const hour = date.getUTCHours();
  const minute = date.getUTCMinutes();
  const hhmm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} GMT`;

  if (day === 0 || day === 6) {
    const nextOpen = new Date(date);
    const daysUntilMon = day === 6 ? 2 : 1;
    nextOpen.setUTCDate(date.getUTCDate() + daysUntilMon);
    nextOpen.setUTCHours(6, 0, 0, 0);
    return {
      isOpen: false,
      session: 'CLOSED_WEEKEND',
      gmtTimeFormatted: hhmm,
      nextOpenIso: nextOpen.toISOString(),
      reason: 'Weekend metals market closure (opens Mon 06:00 GMT)',
    };
  }

  if (hour < 6 || hour >= 22) {
    const nextOpen = new Date(date);
    if (hour >= 22) {
      nextOpen.setUTCDate(date.getUTCDate() + (day === 5 ? 3 : 1));
    }
    nextOpen.setUTCHours(6, 0, 0, 0);
    return {
      isOpen: false,
      session: 'CLOSED_ROLLOVER',
      gmtTimeFormatted: hhmm,
      nextOpenIso: nextOpen.toISOString(),
      reason: 'Daily 22:00–06:00 GMT rollover window closed',
    };
  }

  let session: MarketHoursState['session'] = 'LONDON';
  if (hour >= 13 && hour < 17) {
    session = 'LONDON_NY_OVERLAP';
  } else if (hour >= 17) {
    session = 'NEW_YORK';
  }

  return {
    isOpen: true,
    session,
    gmtTimeFormatted: hhmm,
    nextOpenIso: null,
    reason: 'Institutional metals session active (06:00–22:00 GMT)',
  };
}

/**
 * Computes recurring high-impact USD macro release timestamps around `nowMs`
 * covering CPI, NFP (Non-Farm Payrolls), FOMC / Fed Rate Decision, Core PCE, and US GDP.
 */
export function buildUsdMacroSchedule(nowMs: number = Date.now()): NewsEvent[] {
  const baseDate = new Date(nowMs);
  const events: NewsEvent[] = [];

  // Inspect previous, current, and next month so blackout boundaries across month edges are exact
  for (let monthOffset = -1; monthOffset <= 1; monthOffset++) {
    const d = new Date(Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth() + monthOffset, 1));
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth();

    // US DST roughly March (2) through October (9) -> 12:30 GMT for 8:30 ET releases, else 13:30 GMT
    const isUsDst = month >= 2 && month <= 9;
    const morningHourGmt = isUsDst ? 12 : 13;
    const fomcHourGmt = isUsDst ? 18 : 19;

    // 1. NFP: First Friday of the month at 8:30 AM ET
    const firstDay = new Date(Date.UTC(year, month, 1)).getUTCDay();
    const firstFridayDate = 1 + ((5 - firstDay + 7) % 7);
    const nfpMs = Date.UTC(year, month, firstFridayDate, morningHourGmt, 30, 0);
    events.push(makeNewsEvent(`nfp_${year}_${month}`, 'US Non-Farm Payrolls (NFP)', 'NFP', nfpMs, nowMs));

    // 2. US CPI: Typically ~12th-14th weekday of the month at 8:30 AM ET
    let cpiDay = 13;
    const cpiWd = new Date(Date.UTC(year, month, cpiDay)).getUTCDay();
    if (cpiWd === 6) cpiDay += 2;
    if (cpiWd === 0) cpiDay += 1;
    const cpiMs = Date.UTC(year, month, cpiDay, morningHourGmt, 30, 0);
    events.push(makeNewsEvent(`cpi_${year}_${month}`, 'US CPI Inflation Release (YoY/MoM)', 'CPI', cpiMs, nowMs));

    // 3. FOMC Rate Decision: 8 meetings/year (Jan, Mar, May, Jun, Jul, Sep, Nov, Dec) ~3rd Wednesday at 2:00 PM ET
    const fomcMonths = [0, 2, 4, 5, 6, 8, 10, 11];
    if (fomcMonths.includes(month)) {
      const firstWed = 1 + ((3 - firstDay + 7) % 7);
      const thirdWed = firstWed + 14;
      const fomcMs = Date.UTC(year, month, thirdWed, fomcHourGmt, 0, 0);
      events.push(makeNewsEvent(`fomc_${year}_${month}`, 'FOMC Federal Funds Rate Decision', 'FOMC', fomcMs, nowMs));
    }

    // 4. US Core PCE Price Index: Last Friday of the month at 8:30 AM ET
    const lastDayOfMonth = new Date(Date.UTC(year, month + 1, 0));
    const lastWd = lastDayOfMonth.getUTCDay();
    const lastFridayDate = lastDayOfMonth.getUTCDate() - ((lastWd - 5 + 7) % 7);
    const pceMs = Date.UTC(year, month, lastFridayDate, morningHourGmt, 30, 0);
    events.push(makeNewsEvent(`pce_${year}_${month}`, 'US Core PCE Price Index', 'PCE', pceMs, nowMs));

    // 5. US GDP Release: ~26th-28th weekday of the month at 8:30 AM ET
    let gdpDay = 26;
    const gdpWd = new Date(Date.UTC(year, month, gdpDay)).getUTCDay();
    if (gdpWd === 6) gdpDay += 2;
    if (gdpWd === 0) gdpDay += 1;
    const gdpMs = Date.UTC(year, month, gdpDay, morningHourGmt, 30, 0);
    events.push(makeNewsEvent(`gdp_${year}_${month}`, 'US GDP Annualized QoQ', 'GDP', gdpMs, nowMs));
  }

  return events
    .filter((ev) => ev.timestampMs >= nowMs - 6 * 3600_000 && ev.timestampMs <= nowMs + 35 * 86400_000)
    .sort((a, b) => a.timestampMs - b.timestampMs);
}

function makeNewsEvent(
  id: string,
  title: string,
  category: NewsEvent['category'],
  timestampMs: number,
  nowMs: number,
): NewsEvent {
  const diffMin = (timestampMs - nowMs) / 60_000;
  return {
    id,
    title,
    currency: 'USD',
    impact: 'HIGH',
    category,
    timestampMs,
    isoTime: new Date(timestampMs).toISOString(),
    inBlackout: Math.abs(diffMin) <= 30,
    cancelPendingWindow: diffMin > 0 && diffMin <= 15,
    minutesAway: Math.round(diffMin),
  };
}

export function evaluateNewsGuard(nowMs: number = Date.now()) {
  const schedule = buildUsdMacroSchedule(nowMs);
  const activeBlackout = schedule.find((e) => e.inBlackout) ?? null;
  const cancelPendingWindow = schedule.some((e) => e.cancelPendingWindow || e.inBlackout);
  const upcomingEvents = schedule.filter((e) => e.timestampMs >= nowMs - 30 * 60_000).slice(0, 8);

  return {
    inBlackout: Boolean(activeBlackout),
    cancelPendingWindow,
    activeEvent: activeBlackout,
    upcomingEvents,
  };
}
