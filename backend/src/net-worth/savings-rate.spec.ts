import {
  computeSavingsRate,
  periodOf,
  SavingsSnapshot,
  SavingsTx,
} from './savings-rate';

const FX = 35;

function tx(partial: Partial<SavingsTx> = {}): SavingsTx {
  return {
    date: '2026-01-15',
    side: 'buy',
    quantity: 1,
    price: 100,
    fee: 0,
    currency: 'THB',
    direction: 'long',
    ...partial,
  };
}

describe('periodOf', () => {
  it('buckets 2026-03-31 into 2026-Q1', () => {
    expect(periodOf('2026-03-31', 'quarter')).toEqual({
      key: '2026-Q1',
      start: '2026-01-01',
      end: '2026-03-31',
    });
  });

  it('buckets 2026-04-01 into 2026-Q2', () => {
    expect(periodOf('2026-04-01', 'quarter')).toEqual({
      key: '2026-Q2',
      start: '2026-04-01',
      end: '2026-06-30',
    });
  });

  it('handles leap-year February for month periods', () => {
    expect(periodOf('2024-02-10', 'month')).toEqual({
      key: '2024-02',
      start: '2024-02-01',
      end: '2024-02-29',
    });
  });

  it('handles non-leap-year February for month periods', () => {
    expect(periodOf('2025-02-10', 'month').end).toBe('2025-02-28');
  });

  it('buckets 2026-12-31 into the 2026 year period', () => {
    expect(periodOf('2026-12-31', 'year')).toEqual({
      key: '2026',
      start: '2026-01-01',
      end: '2026-12-31',
    });
  });
});

describe('computeSavingsRate', () => {
  it('returns [] when there are no transactions', () => {
    expect(computeSavingsRate([], [], 'month', FX, '2026-01-31')).toEqual([]);
  });

  it('returns [] when every transaction is short', () => {
    const txs = [tx({ direction: 'short' }), tx({ direction: 'short' })];
    expect(computeSavingsRate(txs, [], 'month', FX, '2026-01-31')).toEqual([]);
  });

  it('adds the fee to inflow on buys and subtracts it from sell proceeds', () => {
    const txs = [
      tx({ date: '2026-01-10', side: 'buy', quantity: 10, price: 100, fee: 5 }),
      tx({ date: '2026-01-20', side: 'sell', quantity: 2, price: 100, fee: 1 }),
    ];
    const rows = computeSavingsRate(txs, [], 'month', FX, '2026-01-31');
    expect(rows).toHaveLength(1);
    expect(rows[0].period).toBe('2026-01');
    expect(rows[0].inflowThb).toBe(1005);
    expect(rows[0].outflowThb).toBe(199);
    expect(rows[0].netSavingsThb).toBe(806);
    expect(rows[0].startValueThb).toBeNull();
    expect(rows[0].startValueDate).toBeNull();
    expect(rows[0].pctOfStart).toBeNull();
    expect(rows[0].isPartial).toBe(true);
  });

  it('treats legacy deposit/withdraw sides as inflow/outflow', () => {
    const txs = [
      tx({ date: '2026-01-05', side: 'deposit', quantity: 500, price: 1 }),
      tx({ date: '2026-01-20', side: 'withdraw', quantity: 200, price: 1 }),
    ];
    const rows = computeSavingsRate(txs, [], 'month', FX, '2026-01-31');
    expect(rows).toHaveLength(1);
    expect(rows[0].netSavingsThb).toBe(300);
  });

  it('converts USD transactions using the snapshot fx rate in force', () => {
    const snapshots: SavingsSnapshot[] = [
      { date: '2026-01-01', totalAssetsThb: 0, fxRate: 30 },
    ];
    const txs = [
      tx({
        date: '2026-01-05',
        side: 'buy',
        quantity: 1,
        price: 10,
        currency: 'USD',
      }),
    ];
    const rows = computeSavingsRate(txs, snapshots, 'month', FX, '2026-01-31');
    expect(rows).toHaveLength(1);
    expect(rows[0].netSavingsThb).toBe(300);
    expect(rows[0].netSavingsUsd).toBe(10);
  });

  it('falls back to the current fx when no snapshot carries a rate', () => {
    const txs = [
      tx({
        date: '2026-01-05',
        side: 'buy',
        quantity: 1,
        price: 10,
        currency: 'USD',
      }),
    ];
    const rows = computeSavingsRate(txs, [], 'month', FX, '2026-01-31');
    expect(rows).toHaveLength(1);
    expect(rows[0].netSavingsThb).toBe(350);
    expect(rows[0].netSavingsUsd).toBe(10);
  });

  it('derives netSavingsUsd for THB transactions from the fx', () => {
    const txs = [
      tx({ date: '2026-01-05', side: 'buy', quantity: 1, price: 350 }),
    ];
    const rows = computeSavingsRate(txs, [], 'month', FX, '2026-01-31');
    expect(rows).toHaveLength(1);
    expect(rows[0].netSavingsUsd).toBe(10);
  });

  it('skips snapshots with a null fxRate when picking the rate', () => {
    const snapshots: SavingsSnapshot[] = [
      { date: '2026-01-01', totalAssetsThb: 1, fxRate: 30 },
      { date: '2026-01-03', totalAssetsThb: 1, fxRate: null },
    ];
    const txs = [
      tx({
        date: '2026-01-05',
        side: 'buy',
        quantity: 1,
        price: 10,
        currency: 'USD',
      }),
    ];
    const rows = computeSavingsRate(txs, snapshots, 'month', FX, '2026-01-31');
    expect(rows).toHaveLength(1);
    expect(rows[0].netSavingsThb).toBe(300);
  });

  it('uses the latest snapshot strictly before the period as the denominator', () => {
    const snapshots: SavingsSnapshot[] = [
      { date: '2026-01-31', totalAssetsThb: 10000, fxRate: 35 },
    ];
    const txs = [
      tx({ date: '2026-02-10', side: 'buy', quantity: 1, price: 500 }),
    ];
    const rows = computeSavingsRate(txs, snapshots, 'month', FX, '2026-02-28');
    expect(rows).toHaveLength(1);
    expect(rows[0].period).toBe('2026-02');
    expect(rows[0].startValueThb).toBe(10000);
    expect(rows[0].startValueDate).toBe('2026-01-31');
    expect(rows[0].pctOfStart).toBe(5);
    expect(rows[0].isPartial).toBe(true);
  });

  it('does not use a snapshot dated exactly on the period start', () => {
    const snapshots: SavingsSnapshot[] = [
      { date: '2026-02-01', totalAssetsThb: 10000, fxRate: 35 },
    ];
    const txs = [
      tx({ date: '2026-02-10', side: 'buy', quantity: 1, price: 500 }),
    ];
    const rows = computeSavingsRate(txs, snapshots, 'month', FX, '2026-02-28');
    expect(rows).toHaveLength(1);
    expect(rows[0].startValueThb).toBeNull();
    expect(rows[0].pctOfStart).toBeNull();
  });

  it('yields a null denominator when the snapshot value is zero', () => {
    const snapshots: SavingsSnapshot[] = [
      { date: '2026-01-31', totalAssetsThb: 0, fxRate: 35 },
    ];
    const txs = [
      tx({ date: '2026-02-10', side: 'buy', quantity: 1, price: 500 }),
    ];
    const rows = computeSavingsRate(txs, snapshots, 'month', FX, '2026-02-28');
    expect(rows).toHaveLength(1);
    expect(rows[0].startValueThb).toBeNull();
    expect(rows[0].pctOfStart).toBeNull();
  });

  it('zero-fills empty periods and runs through today', () => {
    const txs = [
      tx({ date: '2026-01-10', side: 'buy', quantity: 1, price: 100 }),
    ];
    const rows = computeSavingsRate(txs, [], 'month', FX, '2026-04-15');
    expect(rows.map((r) => r.period)).toEqual([
      '2026-01',
      '2026-02',
      '2026-03',
      '2026-04',
    ]);
    expect(rows[0].netSavingsThb).toBe(100);
    expect(rows[1].netSavingsThb).toBe(0);
    expect(rows[2].netSavingsThb).toBe(0);
    expect(rows[3].netSavingsThb).toBe(0);
    expect(rows.filter((r) => r.isPartial).map((r) => r.period)).toEqual([
      '2026-04',
    ]);
  });

  it('buckets transactions into quarters across the Q1/Q2 boundary', () => {
    const txs = [
      tx({ date: '2026-03-31', side: 'buy', quantity: 1, price: 100 }),
      tx({ date: '2026-04-01', side: 'buy', quantity: 1, price: 200 }),
    ];
    const rows = computeSavingsRate(txs, [], 'quarter', FX, '2026-04-30');
    expect(rows).toHaveLength(2);
    expect(rows[0].period).toBe('2026-Q1');
    expect(rows[0].netSavingsThb).toBe(100);
    expect(rows[1].period).toBe('2026-Q2');
    expect(rows[1].netSavingsThb).toBe(200);
  });

  it('buckets transactions into years across the year boundary', () => {
    const txs = [
      tx({ date: '2025-12-31', side: 'buy', quantity: 1, price: 100 }),
      tx({ date: '2026-01-01', side: 'buy', quantity: 1, price: 50 }),
    ];
    const rows = computeSavingsRate(txs, [], 'year', FX, '2026-06-01');
    expect(rows).toHaveLength(2);
    expect(rows[0].period).toBe('2025');
    expect(rows[0].netSavingsThb).toBe(100);
    expect(rows[0].isPartial).toBe(false);
    expect(rows[1].period).toBe('2026');
    expect(rows[1].netSavingsThb).toBe(50);
    expect(rows[1].isPartial).toBe(true);
  });

  it('reports a net withdrawal month as negative savings and pct', () => {
    const snapshots: SavingsSnapshot[] = [
      { date: '2025-12-31', totalAssetsThb: 1000, fxRate: 35 },
    ];
    const txs = [
      tx({ date: '2026-01-05', side: 'buy', quantity: 1, price: 100 }),
      tx({ date: '2026-01-20', side: 'sell', quantity: 1, price: 300, fee: 0 }),
    ];
    const rows = computeSavingsRate(txs, snapshots, 'month', FX, '2026-01-31');
    expect(rows).toHaveLength(1);
    expect(rows[0].netSavingsThb).toBe(-200);
    expect(rows[0].pctOfStart).toBe(-20);
  });

  it('excludes short-direction transactions alongside longs', () => {
    const txs = [
      tx({
        date: '2026-01-05',
        side: 'buy',
        quantity: 1,
        price: 100,
        direction: 'long',
      }),
      tx({
        date: '2026-01-10',
        side: 'sell',
        quantity: 1,
        price: 1000,
        direction: 'short',
      }),
    ];
    const rows = computeSavingsRate(txs, [], 'month', FX, '2026-01-31');
    expect(rows).toHaveLength(1);
    expect(rows[0].netSavingsThb).toBe(100);
  });
});
