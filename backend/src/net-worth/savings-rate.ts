/**
 * Savings rate per month / quarter / year. Pure math, no DB.
 *
 * "Savings" = net new money put into assets during the period:
 *   buy  (and cash deposit, stored as buy)  → + quantity·price + fee
 *   sell (and cash withdraw, stored as sell) → − (quantity·price − fee)
 * Market gains are not savings, so prices after the trade don't matter.
 * Short positions are excluded: opening a short is a sell and closing it a buy,
 * neither of which is money saved or spent.
 *
 * "% of portfolio" = savings ÷ total assets (THB) in the latest net-worth
 * snapshot dated before the period starts. null when no such snapshot exists
 * or its value is ≤ 0.
 *
 * All dates are YYYY-MM-DD strings and are bucketed by slicing, never through
 * `new Date()`, so time zones cannot shift a trade across a period boundary.
 */

export type SavingsPeriod = 'month' | 'quarter' | 'year';
export const SAVINGS_PERIODS: readonly SavingsPeriod[] = [
  'month',
  'quarter',
  'year',
];

export interface SavingsTx {
  date: string; // YYYY-MM-DD
  side: string; // stored side: 'buy' | 'sell' (deposit/withdraw for legacy rows)
  quantity: number;
  price: number;
  fee: number;
  currency: string; // asset native currency: 'THB' | 'USD'
  direction?: string; // 'long' | 'short'
}

export interface SavingsSnapshot {
  date: string; // YYYY-MM-DD
  totalAssetsThb: number;
  fxRate: number | null;
}

export interface SavingsRow {
  period: string; // '2026-03' | '2026-Q1' | '2026'
  start: string; // first day, YYYY-MM-DD
  end: string; // last day, YYYY-MM-DD
  inflowThb: number;
  outflowThb: number;
  netSavingsThb: number;
  netSavingsUsd: number;
  startValueThb: number | null;
  startValueDate: string | null; // snapshot used as the denominator
  pctOfStart: number | null; // e.g. 2.5 means 2.5%
  isPartial: boolean; // the period containing `today`
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Last day of a month, from integers only (Feb handles leap years). */
function lastDayOfMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

interface Bucket {
  key: string;
  start: string;
  end: string;
}

export function periodOf(date: string, period: SavingsPeriod): Bucket {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  if (period === 'year') {
    return { key: `${year}`, start: `${year}-01-01`, end: `${year}-12-31` };
  }
  if (period === 'quarter') {
    const q = Math.floor((month - 1) / 3) + 1;
    const first = (q - 1) * 3 + 1;
    const last = first + 2;
    return {
      key: `${year}-Q${q}`,
      start: `${year}-${pad2(first)}-01`,
      end: `${year}-${pad2(last)}-${pad2(lastDayOfMonth(year, last))}`,
    };
  }
  return {
    key: `${year}-${pad2(month)}`,
    start: `${year}-${pad2(month)}-01`,
    end: `${year}-${pad2(month)}-${pad2(lastDayOfMonth(year, month))}`,
  };
}

/** The first day of the period after `b`. */
function nextStart(b: Bucket): string {
  const year = Number(b.end.slice(0, 4));
  const month = Number(b.end.slice(5, 7));
  return month === 12 ? `${year + 1}-01-01` : `${year}-${pad2(month + 1)}-01`;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Latest snapshot with date strictly before `date` (snapshots sorted asc). */
function latestBefore(
  snapshots: SavingsSnapshot[],
  date: string,
): SavingsSnapshot | null {
  let found: SavingsSnapshot | null = null;
  for (const s of snapshots) {
    if (s.date < date) found = s;
    else break;
  }
  return found;
}

/** Latest snapshot on or before `date` that carries an fx rate. */
function fxOn(
  snapshots: SavingsSnapshot[],
  date: string,
  currentFx: number,
): number {
  let fx: number | null = null;
  for (const s of snapshots) {
    if (s.date > date) break;
    if (s.fxRate && s.fxRate > 0) fx = s.fxRate;
  }
  return fx ?? currentFx;
}

/**
 * Rows from the period of the earliest long transaction through the period
 * containing `today`, oldest first, with empty periods filled with zeros.
 * Returns [] when there is no long transaction.
 */
export function computeSavingsRate(
  txs: SavingsTx[],
  snapshotsIn: SavingsSnapshot[],
  period: SavingsPeriod,
  currentFx: number,
  today: string,
): SavingsRow[] {
  const longTxs = txs.filter((t) => (t.direction ?? 'long') !== 'short');
  if (longTxs.length === 0) return [];

  const snapshots = [...snapshotsIn].sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
  );

  const sums = new Map<
    string,
    { inflow: number; outflow: number; usd: number }
  >();
  let earliest = longTxs[0].date;
  for (const t of longTxs) {
    if (t.date < earliest) earliest = t.date;
    const gross = Number(t.quantity) * Number(t.price);
    const fee = Number(t.fee) || 0;
    const isIn = t.side === 'buy' || t.side === 'deposit';
    const native = isIn ? gross + fee : -(gross - fee);
    const fx = fxOn(snapshots, t.date, currentFx);
    const thb = t.currency === 'USD' ? native * fx : native;
    const usd = t.currency === 'USD' ? native : native / fx;

    const key = periodOf(t.date, period).key;
    const s = sums.get(key) ?? { inflow: 0, outflow: 0, usd: 0 };
    if (thb >= 0) s.inflow += thb;
    else s.outflow += -thb;
    s.usd += usd;
    sums.set(key, s);
  }

  const last = periodOf(today > earliest ? today : earliest, period);
  const rows: SavingsRow[] = [];
  let b = periodOf(earliest, period);
  for (;;) {
    const s = sums.get(b.key) ?? { inflow: 0, outflow: 0, usd: 0 };
    const net = s.inflow - s.outflow;
    const snap = latestBefore(snapshots, b.start);
    const startValue =
      snap && Number(snap.totalAssetsThb) > 0
        ? Number(snap.totalAssetsThb)
        : null;
    rows.push({
      period: b.key,
      start: b.start,
      end: b.end,
      inflowThb: round2(s.inflow),
      outflowThb: round2(s.outflow),
      netSavingsThb: round2(net),
      netSavingsUsd: round2(s.usd),
      startValueThb: startValue === null ? null : round2(startValue),
      startValueDate: startValue === null ? null : snap!.date,
      pctOfStart: startValue === null ? null : round2((net / startValue) * 100),
      isPartial: today >= b.start && today <= b.end,
    });
    if (b.key === last.key) break;
    b = periodOf(nextStart(b), period);
  }
  return rows;
}
