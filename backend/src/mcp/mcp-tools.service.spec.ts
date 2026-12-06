import { McpToolsService } from './mcp-tools.service';
import { AssetsService, EnrichedAsset } from '../assets/assets.service';
import { NetWorthService } from '../net-worth/net-worth.service';
import { TransactionsService } from '../transactions/transactions.service';
import { LiabilitiesService } from '../liabilities/liabilities.service';
import { PricesService } from '../prices/prices.service';
import { PositionSummary } from '../position/position.service';
import { Asset } from '../assets/entities/asset.entity';
import { Transaction } from '../transactions/entities/transaction.entity';
import { Liability } from '../liabilities/entities/liability.entity';

const makePosition = (
  over: Partial<PositionSummary> = {},
): PositionSummary => ({
  quantity: 1,
  avgCost: 100,
  totalCost: 100,
  realizedPnl: 0,
  direction: 'long',
  ...over,
});

const makeAsset = (over: Partial<EnrichedAsset> = {}): EnrichedAsset => ({
  id: 'a1',
  portfolioId: 'p1',
  type: 'crypto',
  symbol: 'BTC',
  name: 'Bitcoin',
  currency: 'USD',
  cgId: '',
  yahooSymbol: '',
  manualPrice: null,
  sortOrder: 0,
  direction: 'long',
  portfolio: { id: 'p1', name: 'Main', color: 1 },
  currentPrice: 100,
  change24h: 0,
  position: makePosition(),
  ...over,
});

const makeTx = (
  over: Partial<Transaction> = {},
  assetOver: Partial<EnrichedAsset> = {},
): Transaction => {
  const asset = makeAsset(assetOver);
  return {
    id: 't1',
    assetId: asset.id,
    asset: asset as unknown as Asset,
    side: 'buy',
    quantity: 1,
    price: 100,
    fee: 0,
    date: '2026-01-01',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...over,
  };
};

const makeLiability = (over: Partial<Liability> = {}): Liability =>
  ({
    id: 'l1',
    userId: 'u1',
    name: 'Loan',
    amount: 1000,
    currency: 'THB',
    ...over,
  }) as Liability;

describe('McpToolsService', () => {
  let assets: { findAll: jest.Mock };
  let netWorth: {
    getSummary: jest.Mock;
    getHistory: jest.Mock;
    getSavingsRate: jest.Mock;
  };
  let transactions: { findAll: jest.Mock };
  let liabilities: { findAll: jest.Mock };
  let prices: { getFxRate: jest.Mock };
  let service: McpToolsService;

  beforeEach(() => {
    assets = { findAll: jest.fn().mockResolvedValue([]) };
    netWorth = {
      getSummary: jest.fn(),
      getHistory: jest.fn().mockResolvedValue([]),
      getSavingsRate: jest.fn().mockResolvedValue([]),
    };
    transactions = { findAll: jest.fn().mockResolvedValue([]) };
    liabilities = { findAll: jest.fn().mockResolvedValue([]) };
    prices = { getFxRate: jest.fn().mockResolvedValue(36.5) };
    service = new McpToolsService(
      assets as unknown as AssetsService,
      netWorth as unknown as NetWorthService,
      transactions as unknown as TransactionsService,
      liabilities as unknown as LiabilitiesService,
      prices as unknown as PricesService,
    );
  });

  describe('getNetWorthSummary', () => {
    it('converts THB totals to USD with fx and rounds to 2 decimals', async () => {
      netWorth.getSummary.mockResolvedValue({
        totalAssetsThb: 1000,
        totalLiabilitiesThb: 200,
        netWorthThb: 800,
        todayPlThb: -36.5,
        totalCostThb: 500,
        fx: 36.5,
      });
      const out = await service.getNetWorthSummary('u1');
      expect(netWorth.getSummary).toHaveBeenCalledWith('u1');
      expect(out.totalAssets).toEqual({ thb: 1000, usd: 27.4 });
      expect(out.totalLiabilities).toEqual({ thb: 200, usd: 5.48 });
      expect(out.netWorth).toEqual({ thb: 800, usd: 21.92 });
      expect(out.todayPl).toEqual({ thb: -36.5, usd: -1 });
      expect(out.totalCost).toEqual({ thb: 500, usd: 13.7 });
      expect(out.fxThbPerUsd).toBe(36.5);
    });

    it('returns usd 0 when fx is 0', async () => {
      netWorth.getSummary.mockResolvedValue({
        totalAssetsThb: 1000,
        totalLiabilitiesThb: 0,
        netWorthThb: 1000,
        todayPlThb: 0,
        totalCostThb: 0,
        fx: 0,
      });
      const out = await service.getNetWorthSummary('u1');
      expect(out.totalAssets).toEqual({ thb: 1000, usd: 0 });
      expect(out.netWorth).toEqual({ thb: 1000, usd: 0 });
    });

    it('rounds fxThbPerUsd to 4 decimals', async () => {
      netWorth.getSummary.mockResolvedValue({
        totalAssetsThb: 1000,
        totalLiabilitiesThb: 0,
        netWorthThb: 1000,
        todayPlThb: 0,
        totalCostThb: 0,
        fx: 36.512349,
      });
      const out = await service.getNetWorthSummary('u1');
      expect(out.fxThbPerUsd).toBe(36.5123);
    });

    it('emits asOf as an ISO timestamp', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-06T10:00:00Z'));
      netWorth.getSummary.mockResolvedValue({
        totalAssetsThb: 0,
        totalLiabilitiesThb: 0,
        netWorthThb: 0,
        todayPlThb: 0,
        totalCostThb: 0,
        fx: 36.5,
      });
      const out = await service.getNetWorthSummary('u1');
      expect(out.asOf).toBe('2026-12-06T10:00:00.000Z');
      jest.useRealTimers();
    });
  });

  describe('getNetWorthHistory', () => {
    it('passes days through to NetWorthService', async () => {
      await service.getNetWorthHistory('u1', 30);
      expect(netWorth.getHistory).toHaveBeenCalledWith('u1', 30);
      await service.getNetWorthHistory('u1');
      expect(netWorth.getHistory).toHaveBeenCalledWith('u1', undefined);
    });

    it('sorts ascending, rounds values, and preserves a null fx rate', async () => {
      netWorth.getHistory.mockResolvedValue([
        {
          id: 'h1',
          date: '2026-01-02',
          totalAssetsThb: 1100.456,
          totalLiabilitiesThb: 100.444,
          netWorthThb: 1000.011,
          fxRate: 36.512349,
        },
        {
          id: 'h2',
          date: '2026-01-01',
          totalAssetsThb: 900,
          totalLiabilitiesThb: 100,
          netWorthThb: 800,
          fxRate: null,
        },
      ]);
      const out = await service.getNetWorthHistory('u1');
      expect(out).toEqual([
        {
          date: '2026-01-01',
          netWorthThb: 800,
          totalAssetsThb: 900,
          totalLiabilitiesThb: 100,
          fxThbPerUsd: null,
        },
        {
          date: '2026-01-02',
          netWorthThb: 1000.01,
          totalAssetsThb: 1100.46,
          totalLiabilitiesThb: 100.44,
          fxThbPerUsd: 36.5123,
        },
      ]);
    });
  });

  describe('listHoldings', () => {
    const btc = makeAsset({
      id: 'a-btc',
      symbol: 'BTC',
      name: 'Bitcoin',
      currency: 'USD',
      currentPrice: 60000,
      change24h: 1.234,
      position: makePosition({ quantity: 2, avgCost: 50000, realizedPnl: 250 }),
    });
    const ethShort = makeAsset({
      id: 'a-eth',
      symbol: 'ETH',
      name: 'Ethereum',
      currency: 'THB',
      currentPrice: 110,
      direction: 'short',
      position: makePosition({
        quantity: 10,
        avgCost: 100,
        direction: 'short',
      }),
    });
    const aot = makeAsset({
      id: 'a-aot',
      symbol: 'AOT',
      name: 'Airports of Thailand',
      type: 'th',
      currency: 'THB',
      currentPrice: 60,
      portfolio: { id: 'p2', name: 'Thai', color: 2 },
      position: makePosition({ quantity: 100, avgCost: 50 }),
    });
    const closed = makeAsset({
      id: 'a-closed',
      symbol: 'DOGE',
      name: 'Dogecoin',
      currency: 'THB',
      position: makePosition({ quantity: 0, avgCost: 1 }),
    });

    beforeEach(() => {
      assets.findAll.mockResolvedValue([btc, ethShort, aot, closed]);
    });

    it('computes long P&L as value minus cost', async () => {
      const [holding] = await service.listHoldings('u1', {});
      expect(holding.id).toBe('a-btc');
      expect(holding.direction).toBe('long');
      expect(holding.marketValue).toBe(120000);
      expect(holding.costBasis).toBe(100000);
      expect(holding.unrealizedPl).toBe(20000);
      expect(holding.unrealizedPlPct).toBe(20);
      expect(holding.realizedPl).toBe(250);
      expect(holding.change24hPct).toBe(1.23);
    });

    it('computes short P&L as cost minus value (loss when price rises)', async () => {
      const holdings = await service.listHoldings('u1', {});
      const short = holdings.find((h) => h.id === 'a-eth');
      expect(short?.direction).toBe('short');
      expect(short?.costBasis).toBe(1000);
      expect(short?.marketValue).toBe(1100);
      expect(short?.unrealizedPl).toBe(-100);
      expect(short?.unrealizedPlPct).toBe(-10);
    });

    it('converts USD assets to THB via fx and leaves THB assets alone', async () => {
      const holdings = await service.listHoldings('u1', {});
      const btcOut = holdings.find((h) => h.id === 'a-btc');
      const aotOut = holdings.find((h) => h.id === 'a-aot');
      expect(btcOut?.marketValueThb).toBe(120000 * 36.5);
      expect(aotOut?.marketValueThb).toBe(6000);
    });

    it('excludes closed positions by default and includes them on request', async () => {
      const defaults = await service.listHoldings('u1', {});
      expect(defaults.map((h) => h.id)).not.toContain('a-closed');
      const withClosed = await service.listHoldings('u1', {
        includeClosed: true,
      });
      expect(withClosed.map((h) => h.id)).toContain('a-closed');
      expect(withClosed).toHaveLength(4);
    });

    it('filters by portfolio id and by name ignoring case and spaces', async () => {
      const byId = await service.listHoldings('u1', { portfolio: 'p2' });
      expect(byId.map((h) => h.id)).toEqual(['a-aot']);
      const byName = await service.listHoldings('u1', {
        portfolio: '  MAIN  ',
      });
      expect(byName.map((h) => h.id)).toEqual(['a-btc', 'a-eth']);
    });

    it('filters by asset type', async () => {
      const thOnly = await service.listHoldings('u1', { type: 'th' });
      expect(thOnly.map((h) => h.id)).toEqual(['a-aot']);
    });

    it('sorts by marketValueThb descending', async () => {
      const holdings = await service.listHoldings('u1', {});
      expect(holdings.map((h) => h.id)).toEqual(['a-btc', 'a-aot', 'a-eth']);
    });

    it('returns null unrealizedPlPct when cost basis is zero', async () => {
      assets.findAll.mockResolvedValue([
        makeAsset({
          position: makePosition({ quantity: 5, avgCost: 0 }),
          currentPrice: 10,
          currency: 'THB',
        }),
      ]);
      const [holding] = await service.listHoldings('u1', {});
      expect(holding.costBasis).toBe(0);
      expect(holding.unrealizedPl).toBe(50);
      expect(holding.unrealizedPlPct).toBeNull();
    });

    it('rounds quantity, avgCost and currentPrice to 8 decimals', async () => {
      assets.findAll.mockResolvedValue([
        makeAsset({
          currency: 'THB',
          currentPrice: 123.456789012,
          position: makePosition({ quantity: 0.1234567849, avgCost: 5 }),
        }),
      ]);
      const [holding] = await service.listHoldings('u1', {});
      expect(holding.currentPrice).toBe(123.45678901);
      expect(holding.quantity).toBe(0.12345678);
      expect(holding.avgCost).toBe(5);
    });

    it('fetches the fx rate once per call', async () => {
      await service.listHoldings('u1', {});
      expect(prices.getFxRate).toHaveBeenCalledTimes(1);
      expect(assets.findAll).toHaveBeenCalledWith('u1');
    });
  });

  describe('listPortfolios', () => {
    beforeEach(() => {
      assets.findAll.mockResolvedValue([
        makeAsset({
          id: 'a-btc',
          currency: 'USD',
          currentPrice: 60000,
          position: makePosition({ quantity: 2, avgCost: 50000 }),
        }),
        makeAsset({
          id: 'a-eth',
          symbol: 'ETH',
          name: 'Ethereum',
          currency: 'THB',
          currentPrice: 80,
          direction: 'short',
          position: makePosition({ quantity: 10, avgCost: 100 }),
        }),
        makeAsset({
          id: 'a-aot',
          symbol: 'AOT',
          name: 'Airports of Thailand',
          type: 'th',
          currency: 'THB',
          currentPrice: 60,
          portfolio: { id: 'p2', name: 'Thai', color: 2 },
          position: makePosition({ quantity: 10, avgCost: 50 }),
        }),
        makeAsset({
          id: 'a-she',
          symbol: 'SHE',
          name: 'Closed Thai stock',
          type: 'th',
          currency: 'THB',
          portfolio: { id: 'p2', name: 'Thai', color: 2 },
          position: makePosition({ quantity: 0, avgCost: 1 }),
        }),
        makeAsset({
          id: 'a-cash',
          symbol: 'CASH',
          name: 'Cash',
          type: 'deposit',
          currency: 'THB',
          portfolio: { id: 'p3', name: 'Cash', color: 3 },
          position: makePosition({ quantity: 0, avgCost: 0 }),
        }),
      ]);
    });

    it('groups by portfolio, subtracts shorts, keeps zero-holding portfolios, sorts desc', async () => {
      const out = await service.listPortfolios('u1');
      expect(out).toEqual([
        { id: 'p1', name: 'Main', holdings: 2, marketValueThb: 4379200 },
        { id: 'p2', name: 'Thai', holdings: 1, marketValueThb: 600 },
        { id: 'p3', name: 'Cash', holdings: 0, marketValueThb: 0 },
      ]);
      expect(assets.findAll).toHaveBeenCalledTimes(1);
      expect(prices.getFxRate).toHaveBeenCalledTimes(1);
    });
  });

  describe('listTransactions', () => {
    const btcAsset = { symbol: 'BTC', name: 'Bitcoin' };
    const aotAsset = {
      symbol: 'AOT',
      name: 'Airports of Thailand',
      currency: 'THB' as const,
      portfolio: { id: 'p2', name: 'Thai', color: 2 },
    };

    beforeEach(() => {
      transactions.findAll.mockResolvedValue([
        makeTx(
          { id: 't1', side: 'buy', quantity: 2, price: 50000, fee: 10 },
          btcAsset,
        ),
        makeTx(
          { id: 't2', side: 'sell', quantity: 1, price: 60000, fee: 5 },
          btcAsset,
        ),
        makeTx(
          {
            id: 't3',
            side: 'buy',
            quantity: 100,
            price: 55.5,
            fee: 0.251,
            date: '2026-02-01',
            assetId: 'a-aot',
          },
          aotAsset,
        ),
        makeTx(
          {
            id: 't4',
            side: 'deposit',
            quantity: 1000,
            price: 1,
            fee: 0,
            date: '2026-03-01',
          },
          {
            symbol: 'CASH',
            name: 'Cash',
            currency: 'THB',
            portfolio: { id: 'p3', name: 'Cash', color: 3 },
          },
        ),
      ]);
    });

    it('maps rows with rounded money and 8-decimal quantity/price', async () => {
      const out = await service.listTransactions('u1', {});
      expect(out.total).toBe(4);
      expect(out.returned).toBe(4);
      expect(out.transactions[0]).toEqual({
        id: 't1',
        date: '2026-01-01',
        side: 'buy',
        symbol: 'BTC',
        assetName: 'Bitcoin',
        portfolio: 'Main',
        currency: 'USD',
        quantity: 2,
        price: 50000,
        fee: 10,
        total: 100010,
      });
      // sell: fee is subtracted
      expect(out.transactions[1].total).toBe(59995);
      expect(out.transactions[1].currency).toBe('USD');
      // fee rounded to 2 decimals; native currency preserved
      expect(out.transactions[2].fee).toBe(0.25);
      expect(out.transactions[2].currency).toBe('THB');
    });

    it('filters by symbol case-insensitively', async () => {
      const out = await service.listTransactions('u1', { symbol: 'btc' });
      expect(out.total).toBe(2);
      expect(out.transactions.map((t) => t.id)).toEqual(['t1', 't2']);
    });

    it('filters by portfolio id and case-insensitive trimmed name', async () => {
      const byId = await service.listTransactions('u1', { portfolio: 'p2' });
      expect(byId.transactions.map((t) => t.id)).toEqual(['t3']);
      const byName = await service.listTransactions('u1', {
        portfolio: ' main ',
      });
      expect(byName.transactions.map((t) => t.id)).toEqual(['t1', 't2']);
    });

    it('filters by side', async () => {
      const out = await service.listTransactions('u1', { side: 'sell' });
      expect(out.transactions.map((t) => t.id)).toEqual(['t2']);
      expect(out.total).toBe(1);
    });

    it('applies from and to inclusively', async () => {
      const ranged = await service.listTransactions('u1', {
        from: '2026-02-01',
        to: '2026-02-01',
      });
      expect(ranged.transactions.map((t) => t.id)).toEqual(['t3']);
      const fromOnly = await service.listTransactions('u1', {
        from: '2026-02-01',
      });
      expect(fromOnly.transactions.map((t) => t.id)).toEqual(['t3', 't4']);
      const toOnly = await service.listTransactions('u1', { to: '2026-01-01' });
      expect(toOnly.transactions.map((t) => t.id)).toEqual(['t1', 't2']);
    });

    it('defaults the limit to 100 and counts total before the limit', async () => {
      transactions.findAll.mockResolvedValue(
        Array.from({ length: 120 }, (_, i) =>
          makeTx({ id: `x${i}`, date: '2026-01-01' }, btcAsset),
        ),
      );
      const out = await service.listTransactions('u1', {});
      expect(out.total).toBe(120);
      expect(out.returned).toBe(100);
      expect(out.transactions).toHaveLength(100);
    });

    it('clamps the limit to 1..500', async () => {
      transactions.findAll.mockResolvedValue(
        Array.from({ length: 501 }, (_, i) =>
          makeTx({ id: `x${i}`, date: '2026-01-01' }, btcAsset),
        ),
      );
      const capped = await service.listTransactions('u1', { limit: 9999 });
      expect(capped.returned).toBe(500);
      expect(capped.total).toBe(501);
      const floored = await service.listTransactions('u1', { limit: 0 });
      expect(floored.returned).toBe(1);
    });

    it('adds the fee on buy/deposit and subtracts it on sell/withdraw', async () => {
      transactions.findAll.mockResolvedValue([
        makeTx(
          { id: 'b', side: 'buy', quantity: 1, price: 100, fee: 2 },
          btcAsset,
        ),
        makeTx(
          { id: 'd', side: 'deposit', quantity: 1, price: 100, fee: 2 },
          btcAsset,
        ),
        makeTx(
          { id: 's', side: 'sell', quantity: 1, price: 100, fee: 2 },
          btcAsset,
        ),
        makeTx(
          { id: 'w', side: 'withdraw', quantity: 1, price: 100, fee: 2 },
          btcAsset,
        ),
      ]);
      const out = await service.listTransactions('u1', {});
      const totals = Object.fromEntries(
        out.transactions.map((t) => [t.id, t.total]),
      );
      expect(totals).toEqual({ b: 102, d: 102, s: 98, w: 98 });
    });
  });

  describe('listLiabilities', () => {
    it('converts USD liabilities to THB and sorts by amountThb descending', async () => {
      liabilities.findAll.mockResolvedValue([
        makeLiability({ id: 'l1', name: 'Car loan', amount: 500000 }),
        makeLiability({
          id: 'l2',
          name: 'US margin',
          amount: 2000.5,
          currency: 'USD',
        }),
        makeLiability({ id: 'l3', name: 'Home loan', amount: 100000 }),
      ]);
      const out = await service.listLiabilities('u1');
      expect(prices.getFxRate).toHaveBeenCalledTimes(1);
      expect(out).toEqual([
        {
          id: 'l1',
          name: 'Car loan',
          currency: 'THB',
          amount: 500000,
          amountThb: 500000,
        },
        {
          id: 'l3',
          name: 'Home loan',
          currency: 'THB',
          amount: 100000,
          amountThb: 100000,
        },
        {
          id: 'l2',
          name: 'US margin',
          currency: 'USD',
          amount: 2000.5,
          amountThb: 73018.25,
        },
      ]);
    });
  });

  describe('listTransactions on cash (deposit-type) assets', () => {
    // TransactionsService stores deposits as 'buy' and withdrawals as 'sell'.
    const cash = { type: 'deposit' as const, symbol: 'CASH', name: 'Cash' };

    beforeEach(() => {
      transactions.findAll.mockResolvedValue([
        makeTx({ id: 'w1', side: 'sell', quantity: 200, price: 1 }, cash),
        makeTx({ id: 'd1', side: 'buy', quantity: 1000, price: 1 }, cash),
        makeTx({ id: 'b1', side: 'buy', quantity: 1, price: 100 }),
      ]);
    });

    it('shows stored buy/sell as deposit/withdraw', async () => {
      const res = await service.listTransactions('u1', {});
      expect(res.transactions.map((t) => [t.id, t.side])).toEqual([
        ['w1', 'withdraw'],
        ['d1', 'deposit'],
        ['b1', 'buy'],
      ]);
    });

    it('filters by the displayed side', async () => {
      const deposits = await service.listTransactions('u1', {
        side: 'deposit',
      });
      expect(deposits.transactions.map((t) => t.id)).toEqual(['d1']);
      const buys = await service.listTransactions('u1', { side: 'buy' });
      expect(buys.transactions.map((t) => t.id)).toEqual(['b1']);
      const withdrawals = await service.listTransactions('u1', {
        side: 'withdraw',
      });
      expect(withdrawals.transactions.map((t) => t.id)).toEqual(['w1']);
    });
  });

  describe('getSavingsRate', () => {
    const rows = ['2026-01', '2026-02', '2026-03'].map((period) => ({
      period,
      netSavingsThb: 100,
    }));

    it('passes user and period through and returns every row', async () => {
      netWorth.getSavingsRate.mockResolvedValue(rows);
      const out = await service.getSavingsRate('u1', 'quarter');
      expect(netWorth.getSavingsRate).toHaveBeenCalledWith('u1', 'quarter');
      expect(out).toHaveLength(3);
    });

    it('keeps only the most recent N periods when last is given', async () => {
      netWorth.getSavingsRate.mockResolvedValue(rows);
      const out = await service.getSavingsRate('u1', 'month', 2);
      expect(out.map((r) => r.period)).toEqual(['2026-02', '2026-03']);
    });
  });

  describe('getFxRate', () => {
    it('rounds to 4 decimals', async () => {
      prices.getFxRate.mockResolvedValue(36.512349);
      expect(await service.getFxRate()).toEqual({ thbPerUsd: 36.5123 });
    });
  });
});
