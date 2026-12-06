import React from 'react';
import { useSavingsRate, type SavingsPeriod } from '../hooks/useApi';

// How many trailing periods each granularity shows.
const PERIOD_LIMITS: Record<SavingsPeriod, number> = { month: 12, quarter: 8, year: 10 };
const PERIOD_OPTIONS: SavingsPeriod[] = ['month', 'quarter', 'year'];
const PERIOD_LABEL_KEYS: Record<SavingsPeriod, string> = {
  month: 'overview.savingsMonth',
  quarter: 'overview.savingsQuarter',
  year: 'overview.savingsYear',
};

// Fixed English abbreviations so labels never depend on locale/Date parsing.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatPeriodLabel(period: string): string {
  const quarter = /^(\d{4})-(Q[1-4])$/.exec(period);
  if (quarter) return `${quarter[2]} ${quarter[1].slice(2)}`;
  const month = /^(\d{4})-(\d{2})$/.exec(period);
  if (month) {
    const name = MONTHS[Number(month[2]) - 1] ?? month[2];
    return `${name} ${month[1].slice(2)}`;
  }
  return period;
}

function formatMoney(value: number, isThb: boolean): string {
  const sym = isThb ? '฿' : '$';
  const abs = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${value < 0 ? '-' : ''}${sym}${abs}`;
}

export const SavingsRateCard: React.FC<{ isThb: boolean; t: (key: string) => string }> = ({ isThb, t }) => {
  const [period, setPeriod] = React.useState<SavingsPeriod>('month');
  const { data, isLoading, isError } = useSavingsRate(period);
  const rows = React.useMemo(() => (data ?? []).slice(-PERIOD_LIMITS[period]), [data, period]);

  // Average % is over completed periods only (partial rows would skew it low).
  const avgRows = rows.filter((r) => r.pctOfStart !== null && !r.isPartial);
  const avgPct =
    avgRows.length > 0 ? avgRows.reduce((s, r) => s + (r.pctOfStart ?? 0), 0) / avgRows.length : null;

  const values = rows.map((r) => (isThb ? r.netSavingsThb : r.netSavingsUsd));

  // Chart geometry: 1100x200 viewBox, 20px padding top/bottom for the plot band.
  const W = 1100;
  const H = 200;
  const PAD = 20;
  const plotH = H - PAD * 2;
  const maxPos = Math.max(0, ...values);
  const maxNeg = Math.max(0, ...values.map((v) => -v));
  const maxAbs = Math.max(maxPos, maxNeg) || 1;

  let baseline: number;
  let scale: number;
  if (maxNeg === 0) {
    baseline = H - PAD; // all >= 0: baseline sits near the bottom
    scale = plotH / maxAbs;
  } else if (maxPos === 0) {
    baseline = PAD; // all <= 0: baseline sits near the top
    scale = plotH / maxAbs;
  } else {
    scale = plotH / (maxPos + maxNeg);
    baseline = PAD + maxPos * scale;
  }

  const slot = rows.length > 0 ? W / rows.length : W;
  const barW = slot * 0.6;
  const lastRow = rows[rows.length - 1];

  return (
    <div className="bg-white rounded-[20px] p-[20px_24px] border shadow-xs mt-6 w-full">
      <div className="flex items-center gap-3 flex-wrap mb-3.5">
        <h3 className="text-[14px] font-bold text-dark">{t('overview.savingsTitle')}</h3>
        {avgPct !== null && (
          <span
            className={`text-[12.5px] font-bold ml-auto tabular-nums ${avgPct >= 0 ? 'text-positive-text' : 'text-negative-text'}`}
          >
            {t('overview.savingsAvg')} {avgPct.toFixed(1)}%
          </span>
        )}
      </div>

      <div className="flex gap-[6px] mb-3 select-none">
        {PERIOD_OPTIONS.map((p) => (
          <button
            key={p}
            onClick={() => setPeriod(p)}
            aria-pressed={period === p}
            className={`px-[14px] py-[5px] rounded-full cursor-pointer text-[12.5px] font-bold border-none transition-colors duration-150 ${
              period === p ? 'bg-dark text-surface shadow-xs' : 'bg-chipBg text-muted hover:bg-softH'
            }`}
          >
            {t(PERIOD_LABEL_KEYS[p])}
          </button>
        ))}
      </div>

      {isLoading ? null : isError ? (
        <p className="text-[13px] text-negative-text py-8 text-center">{t('overview.savingsError')}</p>
      ) : rows.length === 0 ? (
        <p className="text-[13px] text-muted py-8 text-center">{t('overview.savingsEmpty')}</p>
      ) : (
        <>
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" preserveAspectRatio="none">
            <line x1="0" y1={baseline} x2={W} y2={baseline} stroke="currentColor" className="text-faint" strokeWidth={1} />
            {rows.map((row, i) => {
              const value = values[i];
              const h = Math.abs(value) * scale;
              const y = value >= 0 ? baseline - h : baseline;
              const pct = row.pctOfStart === null ? '—' : `${row.pctOfStart.toFixed(1)}%`;
              return (
                <rect
                  key={row.period}
                  x={i * slot + (slot - barW) / 2}
                  y={y}
                  width={barW}
                  height={h}
                  rx={4}
                  className={value >= 0 ? 'fill-positive-text' : 'fill-negative-text'}
                  opacity={row.isPartial ? 0.45 : 1}
                >
                  <title>{`${row.period}: ${formatMoney(value, isThb)} (${pct})`}</title>
                </rect>
              );
            })}
          </svg>

          <div className="grid mt-1.5" style={{ gridTemplateColumns: `repeat(${rows.length}, minmax(0, 1fr))` }}>
            {rows.map((row) => (
              <div key={row.period} className="text-center min-w-0">
                <div className="text-[10.5px] font-bold text-faint-darker truncate">{formatPeriodLabel(row.period)}</div>
                <div
                  className={`text-[11px] font-bold tabular-nums ${
                    row.pctOfStart === null ? 'text-faint' : row.pctOfStart >= 0 ? 'text-positive-text' : 'text-negative-text'
                  }`}
                >
                  {row.pctOfStart === null ? '—' : `${row.pctOfStart.toFixed(1)}%`}
                </div>
              </div>
            ))}
          </div>

          <div className="text-[12.5px] text-muted mt-3">
            {t('overview.savingsNet')}: {formatMoney(values[values.length - 1], isThb)}
            {lastRow.isPartial && ` · ${t('overview.savingsPartial')}`}
          </div>

          <p className="text-[11px] text-faint mt-2">{t('overview.savingsNote')}</p>
        </>
      )}
    </div>
  );
};
