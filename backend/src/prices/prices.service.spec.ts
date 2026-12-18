import { Test, TestingModule } from '@nestjs/testing';
import { PricesService } from './prices.service';
import { HttpException } from '@nestjs/common';

/**
 * Every test drives the service through a URL-dispatching `fetch` mock. Any URL
 * without a handler rejects loudly rather than reaching the real Binance/Yahoo
 * endpoints, so a stale mock shows up as a failure instead of a network call.
 */
type FetchHandlers = Record<string, (url: string) => any>;

function mockFetch(handlers: FetchHandlers) {
  return jest.spyOn(global, 'fetch').mockImplementation(((url: string) => {
    for (const [fragment, respond] of Object.entries(handlers)) {
      if (url.includes(fragment)) return Promise.resolve(respond(url));
    }
    return Promise.reject(new Error(`unmocked fetch: ${url}`));
  }) as any);
}

const YAHOO_CHART = 'query1.finance.yahoo.com/v8/finance/chart';
// FX specifically — `encodeURIComponent('THB=X')`. Kept separate from YAHOO_CHART
// so a test can let the FX lookup succeed while other Yahoo symbols fail.
const YAHOO_FX = 'chart/THB%3DX';
const BINANCE_TICKER = 'api.binance.com/api/v3/ticker/24hr';
const BINANCE_KLINES = 'api.binance.com/api/v3/klines';

const FX = 35.5;

// Every upstream endpoint the service can reach, all failing.
const ALL_UPSTREAM_DOWN = {
  [YAHOO_CHART]: () => ({ ok: false, status: 500 }),
  [BINANCE_TICKER]: () => ({ ok: false, status: 500 }),
  [BINANCE_KLINES]: () => ({ ok: false, status: 500 }),
  'fc.yahoo.com': () => ({ ok: false, headers: { get: () => null } }),
  'query2.finance.yahoo.com/v1/test/getcrumb': () => ({ ok: false }),
};

// getCryptoPrices/getCryptoHistory derive FX from Yahoo `THB=X` before hitting Binance.
const fxHandler = () => ({
  ok: true,
  json: jest.fn().mockResolvedValue({
    chart: { result: [{ meta: { regularMarketPrice: FX } }] },
  }),
});

// Binance up, every Yahoo endpoint (including the THB=X FX lookup) down.
function mockFxDownBinanceUp() {
  return mockFetch({
    ...ALL_UPSTREAM_DOWN,
    [BINANCE_TICKER]: () => ({
      ok: true,
      json: jest
        .fn()
        .mockResolvedValue([
          { symbol: 'BTCUSDT', lastPrice: '50000', priceChangePercent: '2' },
        ]),
    }),
  });
}

describe('PricesService', () => {
  let service: PricesService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [PricesService],
    }).compile();

    service = module.get<PricesService>(PricesService);
    // Clear map/cache to prevent side effects between tests
    (service as any).cache.clear();
    // Reset credentials
    (service as any).yahooCookie = null;
    (service as any).yahooCrumb = null;
    // Safety net: a test that forgets a handler fails instead of going to the network.
    mockFetch({});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getCryptoPrices', () => {
    it('should successfully fetch crypto prices and cache them', async () => {
      const fetchSpy = mockFetch({
        [YAHOO_CHART]: fxHandler,
        [BINANCE_TICKER]: () => ({
          ok: true,
          json: jest.fn().mockResolvedValue([
            {
              symbol: 'BTCUSDT',
              lastPrice: '60000',
              priceChangePercent: '1.5',
            },
          ]),
        }),
      });

      const expected = {
        BTC: {
          usd: 60000,
          usd_24h_change: 1.5,
          thb: 60000 * FX,
          thb_24h_change: 1.5,
        },
      };

      const result = await service.getCryptoPrices(['BTC']);
      expect(result).toEqual(expected);
      expect(fetchSpy).toHaveBeenCalled();

      // Second call should return cached data without fetch
      fetchSpy.mockClear();
      const cachedResult = await service.getCryptoPrices(['BTC']);
      expect(cachedResult).toEqual(expected);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should throw HttpException when every upstream lookup fails', async () => {
      mockFetch(ALL_UPSTREAM_DOWN);

      await expect(service.getCryptoPrices(['BTC'])).rejects.toThrow(
        HttpException,
      );
    });

    it('should still resolve when only some symbols fail', async () => {
      mockFetch({
        [YAHOO_FX]: fxHandler,
        // NOPE is not on Binance, and its Yahoo fallback (`NOPE-USD`) 404s.
        [YAHOO_CHART]: () => ({ ok: false, status: 404 }),
        'fc.yahoo.com': () => ({ ok: false, headers: { get: () => null } }),
        'query2.finance.yahoo.com/v1/test/getcrumb': () => ({ ok: false }),
        [BINANCE_TICKER]: () => ({
          ok: true,
          json: jest.fn().mockResolvedValue([
            {
              symbol: 'BTCUSDT',
              lastPrice: '60000',
              priceChangePercent: '1.5',
            },
          ]),
        }),
      });

      const result = await service.getCryptoPrices(['BTC', 'NOPE']);
      expect(result.BTC.usd).toBe(60000);
      expect(result.NOPE).toBeUndefined();
    });

    it('should not cache anything when the fetch fails', async () => {
      mockFetch(ALL_UPSTREAM_DOWN);
      await expect(service.getCryptoPrices(['BTC'])).rejects.toThrow(
        HttpException,
      );

      // A failed attempt must not poison the 60s cache for the next caller.
      mockFetch({
        [YAHOO_CHART]: fxHandler,
        [BINANCE_TICKER]: () => ({
          ok: true,
          json: jest.fn().mockResolvedValue([
            {
              symbol: 'BTCUSDT',
              lastPrice: '60000',
              priceChangePercent: '1.5',
            },
          ]),
        }),
      });

      const result = await service.getCryptoPrices(['BTC']);
      expect(result.BTC.usd).toBe(60000);
    });

    it('should still resolve usd-only quotes when the FX lookup fails', async () => {
      mockFxDownBinanceUp();

      const result = await service.getCryptoPrices(['BTC']);
      expect(result.BTC.usd).toBe(50000);
      expect(result.BTC.usd_24h_change).toBe(2);
      expect(result.BTC.thb).toBeUndefined();
    });

    it('should not cache crypto results when FX is unavailable', async () => {
      mockFxDownBinanceUp();
      await service.getCryptoPrices(['BTC']);

      // thb-less quotes must not be served from the 60s cache.
      const cryptoKeys = [...(service as any).cache.keys()].filter(
        (k: string) => k.startsWith('crypto_'),
      );
      expect(cryptoKeys).toEqual([]);
    });

    it('should serve an expired cache entry rather than throwing', async () => {
      const cacheKey = 'crypto_BTC';
      (service as any).cache.set(cacheKey, {
        data: { BTC: { usd: 59000 } },
        expiresAt: Date.now() - 1, // already expired, so getCached() skips it
      });

      mockFetch(ALL_UPSTREAM_DOWN);

      const result = await service.getCryptoPrices(['BTC']);
      expect(result).toEqual({ BTC: { usd: 59000 } });
    });
  });

  describe('getCryptoHistory', () => {
    it('should successfully fetch crypto history', async () => {
      mockFetch({
        [YAHOO_CHART]: fxHandler,
        // Binance kline tuple: [openTime, open, high, low, close, ...]
        [BINANCE_KLINES]: () => ({
          ok: true,
          json: jest
            .fn()
            .mockResolvedValue([
              [1700000000000, '57000', '59000', '56000', '58000'],
            ]),
        }),
      });

      const result = await service.getCryptoHistory('BTC', 30);
      expect(result).toEqual({ prices: [[1700000000000, 58000 * FX]] });
    });

    it('returns USD closes without fx when currency is USD', async () => {
      // No FX handler on purpose: currency 'USD' must not fetch THB=X at all.
      mockFetch({
        [BINANCE_KLINES]: () => ({
          ok: true,
          json: jest
            .fn()
            .mockResolvedValue([
              [1700000000000, '57000', '59000', '56000', '58000'],
            ]),
        }),
      });

      const result = await service.getCryptoHistory('BTC', 30, 'USD');
      expect(result).toEqual({ prices: [[1700000000000, 58000]] });
    });

    it('should throw HttpException on API error', async () => {
      mockFetch({
        [YAHOO_CHART]: fxHandler, // no timestamp in the FX body → Yahoo history fails too
        [BINANCE_KLINES]: () => ({ ok: false, status: 500 }),
      });

      await expect(service.getCryptoHistory('BTC', 30)).rejects.toThrow(
        HttpException,
      );
    });

    it('falls back to Yahoo <SYMBOL>-USD when Binance does not list the coin', async () => {
      const fetchSpy = mockFetch({
        [YAHOO_CHART]: () => ({
          ok: true,
          json: jest.fn().mockResolvedValue({
            chart: {
              result: [
                {
                  timestamp: [1700000000],
                  indicators: { quote: [{ close: [0.5] }] },
                },
              ],
            },
          }),
        }),
        [BINANCE_KLINES]: () => ({ ok: false, status: 400 }),
      });

      const result = await service.getCryptoHistory('PEPE', 30, 'USD');
      expect(result).toEqual({ prices: [[1700000000000, 0.5]] });
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('PEPE-USD'),
        expect.anything(),
      );
    });
  });

  describe('cache size', () => {
    it('evicts the oldest entries past MAX_CACHE_ENTRIES', () => {
      const svc = service as unknown as {
        setCached(k: string, d: unknown, ttl: number): void;
        getStale<T>(k: string): T | undefined;
      };
      for (let i = 0; i <= 1000; i++) svc.setCached('k' + i, i, 60000);

      expect(svc.getStale('k0')).toBeUndefined();
      expect(svc.getStale('k1000')).toBe(1000);
    });

    it('keeps a re-written key ahead of older ones', () => {
      const svc = service as unknown as {
        setCached(k: string, d: unknown, ttl: number): void;
        getStale<T>(k: string): T | undefined;
      };
      for (let i = 0; i < 1000; i++) svc.setCached('k' + i, i, 60000);
      svc.setCached('k0', 0, 60000); // moves to the end
      svc.setCached('k1000', 1000, 60000); // overflows → evicts k1, not k0

      expect(svc.getStale('k0')).toBe(0);
      expect(svc.getStale('k1')).toBeUndefined();
    });
  });

  describe('getStockPrice', () => {
    it('should successfully fetch stock price', async () => {
      mockFetch({
        [YAHOO_CHART]: () => ({
          ok: true,
          json: jest.fn().mockResolvedValue({
            chart: {
              result: [
                { meta: { regularMarketPrice: 180, previousClose: 175 } },
              ],
            },
          }),
        }),
      });

      const result = await service.getStockPrice('AAPL');
      expect(result).toEqual({
        price: 180,
        chg: (180 / 175 - 1) * 100,
      });
    });

    it('should throw HttpException when Yahoo returns nothing', async () => {
      mockFetch(ALL_UPSTREAM_DOWN);

      await expect(service.getStockPrice('AAPL')).rejects.toThrow(
        HttpException,
      );
    });
  });

  describe('upstream timeout', () => {
    it('passes an abort signal to the Yahoo fetch', async () => {
      const fetchSpy = mockFetch({
        [YAHOO_CHART]: () => ({
          ok: true,
          json: jest.fn().mockResolvedValue({
            chart: {
              result: [
                { meta: { regularMarketPrice: 180, previousClose: 175 } },
              ],
            },
          }),
        }),
      });

      await service.getStockPrice('AAPL');
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining(YAHOO_CHART),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
  });

  describe('getStockHistory', () => {
    it('should successfully fetch stock history', async () => {
      mockFetch({
        [YAHOO_CHART]: () => ({
          ok: true,
          json: jest.fn().mockResolvedValue({
            chart: {
              result: [
                {
                  timestamp: [1700000000],
                  indicators: { quote: [{ close: [175] }] },
                },
              ],
            },
          }),
        }),
      });

      const result = await service.getStockHistory('AAPL', '3M');
      expect(result).toEqual([{ t: 1700000000000, p: 175 }]);
    });

    it('should throw HttpException on API error', async () => {
      mockFetch(ALL_UPSTREAM_DOWN);

      await expect(service.getStockHistory('AAPL', '3M')).rejects.toThrow(
        HttpException,
      );
    });
  });

  describe('getFxRate', () => {
    it('should successfully get fx rate', async () => {
      jest
        .spyOn(service, 'getStockPrice')
        .mockResolvedValue({ price: FX, chg: 0 });

      const rate = await service.getFxRate();
      expect(rate).toBe(FX);
      expect(service.getStockPrice).toHaveBeenCalledWith('THB=X');
    });

    it('should throw 502 when no FX rate is available', async () => {
      jest
        .spyOn(service, 'getStockPrice')
        .mockRejectedValue(new Error('API failure'));

      const err = await service.getFxRate().catch((e) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(502); // never a made-up fallback rate
    });

    it('should serve a stale THB=X quote when Yahoo fails', async () => {
      (service as any).cache.set('stock_THB=X', {
        data: { price: 33.1, chg: 0 },
        expiresAt: Date.now() - 1,
      });
      mockFetch(ALL_UPSTREAM_DOWN);

      expect(await service.getFxRate()).toBe(33.1);
    });
  });

  describe('quoteFor', () => {
    const asset = (over: Record<string, unknown>) =>
      ({
        type: 'crypto',
        symbol: 'BTC',
        currency: 'USD',
        yahooSymbol: null,
        manualPrice: null,
        ...over,
      }) as any;

    it('should price deposits at 1', async () => {
      const q = await service.quoteFor(asset({ type: 'deposit' }), 0);
      expect(q).toEqual({ price: 1, change24h: 0 });
    });

    it('should fall back to the manual price when the fund NAV fails', async () => {
      jest.spyOn(service, 'getFundNav').mockRejectedValue(new Error('down'));

      const q = await service.quoteFor(
        asset({
          type: 'fund',
          symbol: 'KFK70',
          currency: 'THB',
          manualPrice: 12.5,
        }),
        999,
      );
      expect(q).toEqual({ price: 12.5, change24h: 0 });
    });

    it('should use the manual price for funds not on Finnomena', async () => {
      jest.spyOn(service, 'getFundNav').mockResolvedValue(null);

      const q = await service.quoteFor(
        asset({
          type: 'fund',
          symbol: 'K-GDRMF-P',
          currency: 'THB',
          manualPrice: 7,
        }),
        999,
      );
      expect(q).toEqual({ price: 7, change24h: 0 });
    });

    it('should use the Finnomena NAV for THB funds', async () => {
      const spy = jest
        .spyOn(service, 'getFundNav')
        .mockResolvedValue({ nav: 10.5, change: 1.2 });

      const q = await service.quoteFor(
        asset({ type: 'fund', symbol: 'KFK70', currency: 'THB' }),
        9,
      );
      expect(q).toEqual({ price: 10.5, change24h: 1.2 });
      expect(spy).toHaveBeenCalledWith('KFK70');
    });

    it('should keep the manual price for USD funds', async () => {
      const spy = jest.spyOn(service, 'getFundNav');

      const q = await service.quoteFor(
        asset({
          type: 'fund',
          symbol: 'ABCUSD',
          currency: 'USD',
          manualPrice: 3,
        }),
        999,
      );
      expect(q).toEqual({ price: 3, change24h: 0 });
      expect(spy).not.toHaveBeenCalled();
    });

    it('should pick the crypto quote in the native currency', async () => {
      const spy = jest.spyOn(service, 'getCryptoPrices').mockResolvedValue({
        BTC: {
          usd: 60000,
          usd_24h_change: 2.5,
          thb: 2130000,
          thb_24h_change: 2.1,
        },
      });

      const q = await service.quoteFor(
        asset({ type: 'crypto', symbol: 'BTC', currency: 'USD' }),
        50000,
      );
      expect(q).toEqual({ price: 60000, change24h: 2.5 });
      expect(spy).toHaveBeenCalledWith(['BTC']);
    });

    it('should use getStockPrice for stocks', async () => {
      const spy = jest
        .spyOn(service, 'getStockPrice')
        .mockResolvedValue({ price: 180, chg: 1.2 });

      const q = await service.quoteFor(
        asset({ type: 'us', symbol: 'AAPL', yahooSymbol: 'AAPL' }),
        150,
      );
      expect(q).toEqual({ price: 180, change24h: 1.2 });
      expect(spy).toHaveBeenCalledWith('AAPL');
    });

    it('should price a USD crypto from the usd field when FX is down', async () => {
      mockFxDownBinanceUp();

      const q = await service.quoteFor(
        asset({
          type: 'crypto',
          symbol: 'BTC',
          currency: 'USD',
          manualPrice: 42000,
        }),
        40000,
      );
      expect(q).toEqual({ price: 50000, change24h: 2 });
    });

    it('should fall back to manualPrice for a THB crypto when FX is down', async () => {
      mockFxDownBinanceUp();

      const q = await service.quoteFor(
        asset({
          type: 'crypto',
          symbol: 'BTC',
          currency: 'THB',
          manualPrice: 1500000,
        }),
        1400000,
      );
      expect(q).toEqual({ price: 1500000, change24h: 0 });
    });

    it('should fall back to manualPrice, then avgCost, when the fetch fails', async () => {
      jest
        .spyOn(service, 'getStockPrice')
        .mockRejectedValue(new Error('Yahoo down'));

      expect(
        await service.quoteFor(
          asset({
            type: 'th',
            symbol: 'AOT',
            yahooSymbol: 'AOT.BK',
            manualPrice: 55,
          }),
          40,
        ),
      ).toEqual({ price: 55, change24h: 0 });
      expect(
        await service.quoteFor(
          asset({ type: 'th', symbol: 'AOT', yahooSymbol: 'AOT.BK' }),
          40,
        ),
      ).toEqual({ price: 40, change24h: 0 });
    });
  });

  describe('getFundNav', () => {
    // `nav/q` must be listed before `v2/public/funds` — the NAV URL contains
    // the list URL as a prefix and mockFetch takes the first match.
    const FINNOMENA_NAV = 'nav/q';
    const FINNOMENA_FUNDS = 'v2/public/funds';

    it('should resolve nav and change from the last two NAV points', async () => {
      mockFetch({
        [FINNOMENA_NAV]: () => ({
          ok: true,
          json: jest.fn().mockResolvedValue({
            status: true,
            data: {
              fund_id: 'F000000QSX',
              navs: [{ value: 10 }, { value: 10.5 }],
            },
          }),
        }),
        [FINNOMENA_FUNDS]: () => ({
          ok: true,
          json: jest.fn().mockResolvedValue({
            status: true,
            data: [{ fund_id: 'F000000QSX', short_code: 'KFK70' }],
          }),
        }),
      });

      const result = await service.getFundNav('kfk70');
      expect(result).toEqual({ nav: 10.5, change: 5 });
    });

    it('should resolve null when the symbol is not in the fund list', async () => {
      mockFetch({
        [FINNOMENA_FUNDS]: () => ({
          ok: true,
          json: jest.fn().mockResolvedValue({
            status: true,
            data: [{ fund_id: 'F000000QSX', short_code: 'OTHER' }],
          }),
        }),
      });

      const warn = jest.spyOn(service['logger'], 'warn');

      await expect(service.getFundNav('KFK70')).resolves.toBeNull();
      await expect(service.getFundNav('KFK70')).resolves.toBeNull();
      expect(warn).toHaveBeenCalledTimes(1); // second call hits the negative cache
    });

    const NAV_OK = () => ({
      ok: true,
      json: jest.fn().mockResolvedValue({
        status: true,
        data: { fund_id: 'F000000QSX', navs: [{ value: 10 }, { value: 10.5 }] },
      }),
    });

    it('should skip malformed fund list entries', async () => {
      mockFetch({
        [FINNOMENA_NAV]: NAV_OK,
        [FINNOMENA_FUNDS]: () => ({
          ok: true,
          json: jest.fn().mockResolvedValue({
            status: true,
            data: [
              { fund_id: 'BAD', short_code: null },
              { fund_id: 'F000000QSX', short_code: 'KFK70' },
            ],
          }),
        }),
      });

      await expect(service.getFundNav('KFK70')).resolves.toEqual({
        nav: 10.5,
        change: 5,
      });
    });

    it('should fall back to the stale fund list when the list fetch fails', async () => {
      (service as any).cache.set('fund_ids', {
        data: new Map([['KFK70', 'F000000QSX']]),
        expiresAt: 0,
      });
      mockFetch({
        [FINNOMENA_NAV]: NAV_OK,
        [FINNOMENA_FUNDS]: () => ({ ok: false, status: 503 }),
      });

      await expect(service.getFundNav('KFK70')).resolves.toEqual({
        nav: 10.5,
        change: 5,
      });
    });

    it('should use the stale fund list when every fetched entry is malformed', async () => {
      (service as any).cache.set('fund_ids', {
        data: new Map([['KFK70', 'F000000QSX']]),
        expiresAt: 0,
      });
      mockFetch({
        [FINNOMENA_NAV]: NAV_OK,
        [FINNOMENA_FUNDS]: () => ({
          ok: true,
          json: jest.fn().mockResolvedValue({
            status: true,
            data: [{ fund_id: 'BAD', short_code: null }],
          }),
        }),
      });

      await expect(service.getFundNav('KFK70')).resolves.toEqual({
        nav: 10.5,
        change: 5,
      });
      expect((service as any).cache.get('fund_ids').expiresAt).toBe(0);
    });
  });

  describe('refreshYahooCredentials', () => {
    it('should refresh credentials successfully', async () => {
      mockFetch({
        'fc.yahoo.com': () => ({
          headers: { get: jest.fn().mockReturnValue('A_COOKIE=123; path=/') },
        }),
        'query2.finance.yahoo.com/v1/test/getcrumb': () => ({
          ok: true,
          text: jest.fn().mockResolvedValue('A_CRUMB_123'),
        }),
      });

      await (service as any).refreshYahooCredentials();
      expect((service as any).yahooCookie).toBe('A_COOKIE=123');
      expect((service as any).yahooCrumb).toBe('A_CRUMB_123');
    });

    it('should drop the crumb and cookie when the crumb request fails', async () => {
      (service as any).yahooCrumb = 'OLD';
      (service as any).yahooCookie = 'OLD_COOKIE';
      // 401 on the request that carries the crumb means the credentials are
      // stale (the plain direct request still fails with a 500).
      mockFetch({
        'crumb=': () => ({ ok: false, status: 401 }),
        [YAHOO_CHART]: () => ({ ok: false, status: 500 }),
      });

      await expect(service.getStockPrice('AAPL')).rejects.toThrow(
        HttpException,
      );
      expect((service as any).yahooCrumb).toBeNull();
      expect((service as any).yahooCookie).toBeNull();
    });

    it('should keep the crumb when the crumb request fails with a non-auth error', async () => {
      (service as any).yahooCrumb = 'GOOD';
      // A 404 (e.g. bad symbol) is not an auth failure — the crumb survives.
      mockFetch({
        'crumb=': () => ({ ok: false, status: 404 }),
        [YAHOO_CHART]: () => ({ ok: false, status: 500 }),
      });

      await expect(service.getStockPrice('AAPL')).rejects.toThrow(
        HttpException,
      );
      expect((service as any).yahooCrumb).toBe('GOOD');
    });

    it('should share one crumb refresh between parallel callers', async () => {
      let crumbFetches = 0;
      const chart = (price: number) => ({
        ok: true,
        json: jest.fn().mockResolvedValue({
          chart: {
            result: [
              {
                meta: {
                  regularMarketPrice: price,
                  chartPreviousClose: price,
                },
              },
            ],
          },
        }),
      });
      mockFetch({
        'fc.yahoo.com': () => ({
          ok: true,
          headers: { get: () => 'COOKIE=1; path=/' },
        }),
        getcrumb: () => {
          crumbFetches++;
          return { ok: true, text: jest.fn().mockResolvedValue('C1') };
        },
        'crumb=C1': (url: string) =>
          chart(url.includes('chart/AAPL') ? 180 : 400),
        [YAHOO_CHART]: () => ({ ok: false, status: 401 }), // direct fails
      });

      const [aapl, msft] = await Promise.all([
        service.getStockPrice('AAPL'),
        service.getStockPrice('MSFT'),
      ]);
      expect(crumbFetches).toBe(1);
      expect(aapl.price).toBe(180);
      expect(msft.price).toBe(400);
    });
  });
});
