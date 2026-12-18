import { Injectable, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { errorMessage } from '../common/error-message';
import type { Asset } from '../assets/entities/asset.entity';

/** Upstream calls give up after this, so callers fall back to cached or manual prices. */
const UPSTREAM_TIMEOUT_MS = 10_000;

interface CacheEntry {
  data: unknown;
  expiresAt: number;
}

/** Per-symbol quote: `usd`, `thb` and their `*_24h_change` percentages. */
export interface CryptoQuote {
  usd: number;
  usd_24h_change: number;
  // Missing when no FX rate is available; the usd fields still work.
  thb?: number;
  thb_24h_change?: number;
  [key: string]: number | undefined;
}
export type CryptoPrices = Record<string, CryptoQuote>;

export interface StockQuote {
  price: number;
  chg: number;
}

export interface CryptoHistory {
  prices: [number, number][];
}

export interface StockHistoryPoint {
  t: number;
  p: number;
}

/** Binance GET /api/v3/ticker/24hr — only the fields we read. */
interface BinanceTicker {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
}

/** Binance kline row: [openTime, open, high, low, close, ...]. */
type BinanceKline = [number, string, string, string, string, ...unknown[]];

/** Finnomena public fund list — only the fields we read. */
interface FinnomenaFundList {
  status?: boolean;
  data?: { fund_id: string; short_code: string }[];
}

/** Finnomena NAV response — navs are oldest→newest. */
interface FinnomenaNavResponse {
  status?: boolean;
  data?: { navs?: { value: number }[] };
}

/** Yahoo v8 chart response — only the fields we read. */
interface YahooChart {
  chart?: {
    result?: {
      meta?: {
        regularMarketPrice?: number;
        chartPreviousClose?: number;
        previousClose?: number;
      };
      timestamp?: number[];
      indicators?: { quote?: { close?: (number | null)[] }[] };
    }[];
  };
}

/** Most cache entries kept; the least recently written go first. */
// shortcut: a size cap, not an LRU by reads; hot keys survive because every refresh re-writes them.
const MAX_CACHE_ENTRIES = 1000;

@Injectable()
export class PricesService {
  private readonly logger = new Logger(PricesService.name);
  private cache = new Map<string, CacheEntry>();
  private inFlightRequests = new Map<string, Promise<unknown>>();
  private yahooCookie: string | null = null;
  private yahooCrumb: string | null = null;
  private crumbRefresh: Promise<void> | null = null;

  private getCached<T>(key: string): T | null {
    const entry = this.cache.get(key);
    if (entry && entry.expiresAt > Date.now()) {
      return entry.data as T;
    }
    return null;
  }

  /** Expired entry kept as a fallback when the upstream fetch fails. */
  private getStale<T>(key: string): T | undefined {
    return this.cache.get(key)?.data as T | undefined;
  }

  private getInFlight<T>(key: string): Promise<T> | undefined {
    return this.inFlightRequests.get(key) as Promise<T> | undefined;
  }

  private setCached(key: string, data: unknown, ttlMs: number) {
    // delete-then-set so a re-written key moves to the end of the insertion order
    this.cache.delete(key);
    this.cache.set(key, {
      data,
      expiresAt: Date.now() + ttlMs,
    });
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      this.cache.delete(this.cache.keys().next().value as string);
    }
  }

  /** usd (with 24h change) per symbol; thb too when an FX rate is available. */
  async getCryptoPrices(ids: string[]): Promise<CryptoPrices> {
    const cacheKey = `crypto_${[...ids].sort().join(',')}`;
    const cached = this.getCached<CryptoPrices>(cacheKey);
    if (cached) return cached;

    const inFlight = this.getInFlight<CryptoPrices>(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const requestPromise = (async () => {
      this.logger.log(
        `Fetching crypto prices from Binance for symbols=${ids.join(',')}`,
      );
      try {
        // FX only feeds the thb fields, so a missing rate must not hide usd prices.
        const fx = await this.getFxRate().catch(() => null);
        const quote = (usd: number, change: number): CryptoQuote => ({
          usd,
          usd_24h_change: change,
          ...(fx ? { thb: usd * fx, thb_24h_change: change } : {}),
        });
        const result: CryptoPrices = {};
        const failedIds: string[] = [];

        // Try Binance batch request first
        const binanceIds = ids.filter((id) => id !== 'USDT');
        if (binanceIds.length > 0) {
          const querySymbols = encodeURIComponent(
            '[' + binanceIds.map((id) => `"${id}USDT"`).join(',') + ']',
          );
          const url = `https://api.binance.com/api/v3/ticker/24hr?symbols=${querySymbols}`;
          const response = await fetch(url, {
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
          });
          if (response.ok) {
            const data = (await response.json()) as BinanceTicker[];
            for (const item of data) {
              const id = item.symbol.replace('USDT', '');
              const usdPrice = parseFloat(item.lastPrice);
              const usdChange = parseFloat(item.priceChangePercent);
              result[id] = quote(usdPrice, usdChange);
            }
            // Collect IDs that weren't in the Binance response
            for (const id of binanceIds) {
              if (!result[id]) failedIds.push(id);
            }
          } else {
            // Binance batch failed (e.g. 400 due to invalid symbol) — try individually
            this.logger.warn(
              `Binance batch request failed (status ${response.status}), trying individual symbols`,
            );
            for (const id of binanceIds) {
              try {
                const singleUrl = `https://api.binance.com/api/v3/ticker/24hr?symbol=${encodeURIComponent(id + 'USDT')}`;
                const singleResp = await fetch(singleUrl, {
                  signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
                });
                if (singleResp.ok) {
                  const item = (await singleResp.json()) as BinanceTicker;
                  const usdPrice = parseFloat(item.lastPrice);
                  const usdChange = parseFloat(item.priceChangePercent);
                  result[id] = quote(usdPrice, usdChange);
                } else {
                  failedIds.push(id);
                }
              } catch {
                failedIds.push(id);
              }
            }
          }
        }

        // Fallback to Yahoo Finance for symbols not found on Binance
        for (const id of failedIds) {
          try {
            this.logger.log(
              `Falling back to Yahoo Finance for crypto symbol=${id}`,
            );
            const yahooData = await this.getStockPrice(`${id}-USD`);
            if (yahooData && yahooData.price) {
              const usdPrice = yahooData.price;
              const usdChange = yahooData.chg || 0;
              result[id] = quote(usdPrice, usdChange);
            }
          } catch (e) {
            this.logger.warn(
              `Yahoo Finance fallback also failed for ${id}: ${errorMessage(e)}`,
            );
          }
        }

        // Handle USDT manually
        for (const id of ids) {
          if (!result[id]) {
            if (id === 'USDT') {
              result[id] = quote(1, 0);
            }
          }
        }

        // Nothing resolved anywhere (Binance batch, per-symbol, Yahoo fallback).
        // Fail into the catch below so callers can apply their own fallback,
        // and so an empty result never gets cached for 60s.
        if (Object.keys(result).length === 0) {
          throw new Error(`no prices resolved for symbols=${ids.join(',')}`);
        }

        // Without FX the thb fields are missing: do not keep that for 60s.
        if (fx) this.setCached(cacheKey, result, 60000);
        this.logger.log(`Successfully fetched crypto prices from Binance`);
        return result;
      } catch (e) {
        this.logger.error(`Error fetching crypto prices: ${errorMessage(e)}`);
        const stale = this.getStale<CryptoPrices>(cacheKey);
        if (stale) {
          this.logger.warn(
            `Returning stale cache as fallback for crypto prices symbols=${ids.join(',')}`,
          );
          return stale;
        }
        throw new HttpException(
          'Failed to fetch crypto prices',
          HttpStatus.BAD_GATEWAY,
        );
      } finally {
        this.inFlightRequests.delete(cacheKey);
      }
    })();

    this.inFlightRequests.set(cacheKey, requestPromise);
    return requestPromise;
  }

  /** Closing prices in `currency` (Binance quotes USDT; THB converts at today's fx). */
  async getCryptoHistory(
    coinId: string,
    days: number,
    currency: 'THB' | 'USD' = 'THB',
  ): Promise<CryptoHistory> {
    const cacheKey = `crypto_history_${coinId}_${days}_${currency}`;
    const toQuote = async () =>
      currency === 'USD' ? 1 : await this.getFxRate();
    const cached = this.getCached<CryptoHistory>(cacheKey);
    if (cached) return cached;

    try {
      if (coinId === 'USDT') {
        const fx = await toQuote();
        const now = Date.now();
        const result: CryptoHistory = {
          prices: [
            [now - 86400000 * days, fx],
            [now, fx],
          ],
        };
        this.setCached(cacheKey, result, 300000);
        return result;
      }

      let interval = '1d';
      let limit = days;
      if (days <= 1) {
        interval = '5m';
        limit = 288;
      } else if (days <= 7) {
        interval = '1h';
        limit = 168;
      } else if (days <= 90) {
        interval = '1d';
        limit = days;
      } else {
        interval = '1w';
        limit = Math.ceil(days / 7);
      }

      const symbol = `${coinId}USDT`;
      const url = `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`;

      const response = await fetch(url, {
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      if (!response.ok) {
        // Not on Binance: Yahoo lists many coins as <SYMBOL>-USD, in USD.
        this.logger.warn(
          `Binance history status ${response.status} for ${coinId}, trying Yahoo`,
        );
        const range =
          days <= 7 ? '7D' : days <= 30 ? '1M' : days <= 90 ? '3M' : '1Y';
        const points = await this.getStockHistory(`${coinId}-USD`, range);
        const rate = await toQuote();
        const result: CryptoHistory = {
          prices: points.map((pt): [number, number] => [pt.t, pt.p * rate]),
        };
        this.setCached(cacheKey, result, 300000);
        return result;
      }
      const data = (await response.json()) as BinanceKline[];
      const fx = await toQuote();

      const prices = data.map((k): [number, number] => [
        k[0], // timestamp
        parseFloat(k[4]) * fx, // close price in `currency`
      ]);

      const result: CryptoHistory = { prices };
      this.setCached(cacheKey, result, 300000); // 5 mins cache for history
      return result;
    } catch (e) {
      this.logger.error(`Error fetching crypto history: ${errorMessage(e)}`);
      const stale = this.getStale<CryptoHistory>(cacheKey);
      if (stale) {
        this.logger.warn(
          `Returning stale cache as fallback for crypto history coinId=${coinId}`,
        );
        return stale;
      }
      throw new HttpException(
        'Failed to fetch crypto history',
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  async getStockPrice(symbol: string): Promise<StockQuote> {
    const cacheKey = `stock_${symbol}`;
    const cached = this.getCached<StockQuote>(cacheKey);
    if (cached) return cached;

    const inFlight = this.getInFlight<StockQuote>(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const requestPromise = (async () => {
      this.logger.log(
        `Fetching stock price from Yahoo Finance for symbol=${symbol}`,
      );
      try {
        const data = await this.fetchYahooChart(symbol, '1d', '1d');
        if (data) {
          const meta = data?.chart?.result?.[0]?.meta;
          if (meta && meta.regularMarketPrice) {
            const prev =
              meta.chartPreviousClose ||
              meta.previousClose ||
              meta.regularMarketPrice;
            const result: StockQuote = {
              price: meta.regularMarketPrice,
              chg: prev ? (meta.regularMarketPrice / prev - 1) * 100 : 0,
            };
            this.setCached(cacheKey, result, 90000); // 90s cache
            this.logger.log(
              `Successfully fetched stock price for symbol=${symbol}: price=${result.price}`,
            );
            return result;
          }
        }
        // fetchYahooChart swallows its own failures and returns null, so reaching
        // here means no usable quote. Fail into the catch below rather than
        // returning undefined.
        throw new Error(`Yahoo Finance returned no usable data for ${symbol}`);
      } catch (e) {
        this.logger.error(`Error fetching stock price: ${errorMessage(e)}`);
        const stale = this.getStale<StockQuote>(cacheKey);
        if (stale) {
          this.logger.warn(
            `Returning stale cache as fallback for stock price symbol=${symbol}`,
          );
          return stale;
        }
        throw new HttpException(
          `Failed to fetch stock price for ${symbol}`,
          HttpStatus.BAD_GATEWAY,
        );
      } finally {
        this.inFlightRequests.delete(cacheKey);
      }
    })();

    this.inFlightRequests.set(cacheKey, requestPromise);
    return requestPromise;
  }

  /** short_code (uppercased) → fund_id, from the ~7500-entry Finnomena list. */
  private async getFundIdMap(): Promise<Map<string, string>> {
    const cacheKey = 'fund_ids';
    const cached = this.getCached<Map<string, string>>(cacheKey);
    if (cached) return cached;

    const inFlight = this.getInFlight<Map<string, string>>(cacheKey);
    if (inFlight) return inFlight;

    const requestPromise = (async () => {
      try {
        const response = await fetch(
          'https://www.finnomena.com/fn3/api/fund/v2/public/funds',
          {
            headers: { 'User-Agent': 'Mozilla/5.0' },
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
          },
        );
        if (!response.ok) {
          throw new Error(`Finnomena funds status ${response.status}`);
        }
        const body = (await response.json()) as FinnomenaFundList;
        if (
          body.status !== true ||
          !Array.isArray(body.data) ||
          body.data.length === 0
        ) {
          throw new Error('Finnomena funds list unavailable');
        }
        const map = new Map<string, string>();
        for (const f of body.data) {
          // one malformed entry must not break NAV for every fund
          if (
            typeof f?.short_code === 'string' &&
            typeof f.fund_id === 'string'
          ) {
            map.set(f.short_code.toUpperCase(), f.fund_id);
          }
        }
        // all entries malformed: don't cache an empty map for 24h, let stale engage
        if (map.size === 0)
          throw new Error('Finnomena funds list has no valid entries');
        this.setCached(cacheKey, map, 86400000); // 24h — the list rarely changes
        return map;
      } catch (e) {
        const stale = this.getStale<Map<string, string>>(cacheKey);
        if (stale) {
          this.logger.warn(
            `Finnomena fund list failed (${errorMessage(e)}), using stale list`,
          );
          return stale;
        }
        throw e;
      } finally {
        this.inFlightRequests.delete(cacheKey);
      }
    })();

    this.inFlightRequests.set(cacheKey, requestPromise);
    return requestPromise;
  }

  /**
   * Latest NAV of a Thai mutual fund and its % change vs the prior NAV, or
   * null when Finnomena doesn't list it (e.g. provident funds).
   */
  async getFundNav(
    symbol: string,
  ): Promise<{ nav: number; change: number } | null> {
    const key = symbol.trim().toUpperCase();
    const cacheKey = `fund_nav_${key}`;
    const cached = this.getCached<{ nav: number; change: number }>(cacheKey);
    if (cached) return cached;
    const unlistedKey = `fund_unlisted_${key}`;
    if (this.getCached<boolean>(unlistedKey)) return null;

    const inFlight = this.getInFlight<{
      nav: number;
      change: number;
    } | null>(cacheKey);
    if (inFlight) return inFlight;

    const requestPromise = (async () => {
      try {
        const fundId = (await this.getFundIdMap()).get(key);
        if (!fundId) {
          this.logger.warn(`Fund ${symbol} not on Finnomena, using manual NAV`);
          this.setCached(unlistedKey, true, 3600000); // warn at most once an hour
          return null;
        }
        this.logger.log(
          `Fetching fund NAV from Finnomena for symbol=${symbol}`,
        );

        const url = `https://www.finnomena.com/fn3/api/fund/v2/public/funds/${encodeURIComponent(fundId)}/nav/q?range=1W`;
        const response = await fetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });
        if (!response.ok) {
          throw new Error(`Finnomena NAV status ${response.status}`);
        }
        const body = (await response.json()) as FinnomenaNavResponse;
        if (body.status !== true) {
          throw new Error(`Finnomena NAV rejected for ${symbol}`);
        }
        const navs = body.data?.navs ?? [];
        if (navs.length === 0) throw new Error(`no NAV data for ${symbol}`);
        const nav = Number(navs[navs.length - 1].value);
        if (!Number.isFinite(nav) || nav <= 0) {
          throw new Error(`invalid NAV for ${symbol}`);
        }
        const prev = navs.length > 1 ? Number(navs[navs.length - 2].value) : 0;
        const result = {
          nav,
          change: prev > 0 ? ((nav - prev) / prev) * 100 : 0,
        };
        this.setCached(cacheKey, result, 3600000); // 1h cache
        return result;
      } catch (e) {
        this.logger.error(`Error fetching fund NAV: ${errorMessage(e)}`);
        const stale = this.getStale<{ nav: number; change: number }>(cacheKey);
        if (stale) {
          this.logger.warn(
            `Returning stale cache as fallback for fund NAV symbol=${symbol}`,
          );
          return stale;
        }
        throw e;
      } finally {
        this.inFlightRequests.delete(cacheKey);
      }
    })();

    this.inFlightRequests.set(cacheKey, requestPromise);
    return requestPromise;
  }

  async getStockHistory(
    symbol: string,
    range: string,
  ): Promise<StockHistoryPoint[]> {
    const cacheKey = `stock_history_${symbol}_${range}`;
    const cached = this.getCached<StockHistoryPoint[]>(cacheKey);
    if (cached) return cached;

    // Map range parameter
    let interval = '1d';
    if (range === '1Y') {
      interval = '1wk';
    }

    const rangeMap: Record<string, string> = {
      '7D': '7d',
      '1M': '1mo',
      '3M': '3mo',
      '1Y': '1y',
    };
    const mappedRange = rangeMap[range] || '3mo';

    try {
      const data = await this.fetchYahooChart(symbol, mappedRange, interval);
      if (data) {
        const res = data?.chart?.result?.[0];
        if (res && res.timestamp) {
          const ts = res.timestamp;
          const cl = res.indicators?.quote?.[0]?.close || [];
          const out: StockHistoryPoint[] = [];
          for (let i = 0; i < ts.length; i++) {
            const close = cl[i];
            if (close !== null && close !== undefined) {
              out.push({ t: ts[i] * 1000, p: close });
            }
          }
          if (out.length > 0) {
            this.setCached(cacheKey, out, 300000); // 5 mins cache for history
            return out;
          }
        }
      }
    } catch (e) {
      this.logger.error(`Error fetching stock history: ${errorMessage(e)}`);
    }

    const stale = this.getStale<StockHistoryPoint[]>(cacheKey);
    if (stale) {
      this.logger.warn(
        `Returning stale cache as fallback for stock history symbol=${symbol}`,
      );
      return stale;
    }
    throw new HttpException(
      `Failed to fetch stock history for ${symbol}`,
      HttpStatus.BAD_GATEWAY,
    );
  }

  async getFxRate(): Promise<number> {
    const cacheKey = 'fx_rate';
    const cached = this.getCached<number>(cacheKey);
    if (cached) return cached;

    this.logger.log('Deriving live FX rate from Yahoo THB=X...');
    try {
      const data = await this.getStockPrice('THB=X');
      if (data && data.price) {
        const fx = data.price;
        this.setCached(cacheKey, fx, 60000); // 60s cache
        this.logger.log(`Derived live FX rate successfully: ${fx}`);
        return fx;
      }
    } catch (e) {
      this.logger.warn(`Failed to derive live FX rate: ${errorMessage(e)}`);
    }
    // No made-up fallback rate: a guessed rate would be stored in snapshots.
    // getStockPrice already serves a stale rate when it has one.
    throw new HttpException('Failed to fetch FX rate', HttpStatus.BAD_GATEWAY);
  }

  /**
   * Current price and 24h change (%) of an asset, in its native currency.
   * Deposits are 1; funds use the Finnomena NAV, falling back to the manual
   * NAV. When the live source fails, falls back to the manual price, then to
   * the average cost.
   */
  async quoteFor(
    asset: Pick<
      Asset,
      'type' | 'symbol' | 'currency' | 'yahooSymbol' | 'manualPrice'
    >,
    avgCost: number,
  ): Promise<{ price: number; change24h: number }> {
    if (asset.type === 'deposit') return { price: 1, change24h: 0 };
    if (asset.type === 'fund') {
      // Finnomena only lists Thai funds; USD funds keep the manual NAV.
      if (asset.currency === 'USD' || !asset.symbol) {
        return { price: Number(asset.manualPrice || 0), change24h: 0 };
      }
      try {
        const f = await this.getFundNav(asset.symbol);
        if (f) return { price: f.nav, change24h: f.change };
      } catch (e) {
        this.logger.warn(
          `Failed to fetch NAV for fund ${asset.symbol}: ${errorMessage(e)}`,
        );
      }
      return {
        price: Number(asset.manualPrice || avgCost || 0),
        change24h: 0,
      };
    }
    try {
      if (asset.type === 'crypto' && asset.symbol) {
        const val = (await this.getCryptoPrices([asset.symbol]))[asset.symbol];
        if (val) {
          const q = (asset.currency || 'THB').toLowerCase(); // 'thb' | 'usd'
          // thb is missing without an FX rate: use the fallback below.
          if (val[q] === undefined) {
            throw new Error(`no ${q} price (FX rate unavailable)`);
          }
          return {
            price: Number(val[q] || 0),
            change24h: Number(val[`${q}_24h_change`] || 0),
          };
        }
      } else if (
        (asset.type === 'th' || asset.type === 'us') &&
        asset.yahooSymbol
      ) {
        const data = await this.getStockPrice(asset.yahooSymbol);
        return {
          price: Number(data.price || 0),
          change24h: Number(data.chg || 0),
        };
      }
    } catch (e) {
      this.logger.warn(
        `Failed to fetch price for asset ${asset.symbol}: ${errorMessage(e)}`,
      );
      return { price: Number(asset.manualPrice || avgCost || 0), change24h: 0 };
    }
    return { price: 0, change24h: 0 };
  }

  private async fetchYahooChart(
    symbol: string,
    range: string,
    interval: string,
  ): Promise<YahooChart | null> {
    // Try Direct Fetch first with browser User-Agent
    try {
      const result = await this.doYahooRequest(symbol, range, interval);
      if (result) return result;
    } catch (e) {
      this.logger.warn(
        `Yahoo Finance direct query failed for ${symbol}: ${errorMessage(e)}`,
      );
    }

    // Try Crumb Fetch if we get unauthorized or failed
    try {
      if (!this.yahooCrumb) {
        // Parallel callers share one refresh, so they all retry with its crumb.
        this.crumbRefresh ??= this.refreshYahooCredentials().finally(() => {
          this.crumbRefresh = null;
        });
        await this.crumbRefresh;
      }

      if (this.yahooCrumb) {
        const result = await this.doYahooRequest(
          symbol,
          range,
          interval,
          this.yahooCrumb,
          this.yahooCookie || undefined,
        );
        if (result) return result;
      }
    } catch (e) {
      // 401/403 means the crumb or cookie expired: drop them so the next call
      // fetches new ones. Other errors (e.g. 404 for a bad symbol) keep them.
      const status = (e as { status?: number }).status;
      if (status === 401 || status === 403) {
        this.yahooCrumb = null;
        this.yahooCookie = null;
      }
      this.logger.error(
        `Yahoo Finance query with crumb failed for ${symbol}: ${errorMessage(e)}`,
      );
    }

    return null;
  }

  private async doYahooRequest(
    symbol: string,
    range: string,
    interval: string,
    crumb?: string,
    cookie?: string,
  ): Promise<YahooChart> {
    let url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`;
    if (crumb) {
      url += `&crumb=${encodeURIComponent(crumb)}`;
    }

    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    };

    if (cookie) {
      headers['Cookie'] = cookie;
    }

    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw Object.assign(
        new Error(`Yahoo Finance status ${response.status}`),
        {
          status: response.status,
        },
      );
    }
    return (await response.json()) as YahooChart;
  }

  private async refreshYahooCredentials() {
    try {
      // 1. Visit Yahoo to get cookies
      const fcResponse = await fetch('https://fc.yahoo.com', {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });

      const setCookie = fcResponse.headers.get('set-cookie');
      if (setCookie) {
        this.yahooCookie = setCookie.split(';')[0];
      }

      // 2. Get the crumb
      const crumbUrl = 'https://query2.finance.yahoo.com/v1/test/getcrumb';
      const headers: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      };
      if (this.yahooCookie) {
        headers['Cookie'] = this.yahooCookie;
      }

      const crumbResponse = await fetch(crumbUrl, {
        headers,
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      if (crumbResponse.ok) {
        this.yahooCrumb = await crumbResponse.text();
        this.logger.log('Yahoo Finance crumb refreshed successfully');
      } else {
        this.logger.warn(
          `Yahoo Finance crumb endpoint failed: ${crumbResponse.status}`,
        );
      }
    } catch (e) {
      this.logger.error(`Failed to get Yahoo crumb: ${errorMessage(e)}`);
    }
  }
}
