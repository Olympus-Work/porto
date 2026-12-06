import { Injectable } from '@nestjs/common';
import { AssetsService, EnrichedAsset } from '../assets/assets.service';
import { NetWorthService } from '../net-worth/net-worth.service';
import type { SavingsPeriod, SavingsRow } from '../net-worth/savings-rate';
import { TransactionsService } from '../transactions/transactions.service';
import { Transaction } from '../transactions/entities/transaction.entity';
import { LiabilitiesService } from '../liabilities/liabilities.service';
import { PricesService } from '../prices/prices.service';

/**
 * Read-only data shaping for the MCP tools. Every method takes the caller's
 * userId and only reads. Output is compact JSON meant for an LLM: money is
 * rounded to 2 decimals, dates are YYYY-MM-DD, and amounts carry their
 * currency explicitly. The base currency for totals is THB; `fxThbPerUsd`
 * converts to USD.
 */

export interface Money {
  thb: number;
  usd: number;
}

export interface NetWorthSummaryOut {
  asOf: string; // ISO timestamp
  fxThbPerUsd: number;
  totalAssets: Money;
  totalLiabilities: Money;
  netWorth: Money;
  todayPl: Money;
  totalCost: Money;
}

export interface NetWorthPointOut {
  date: string;
  netWorthThb: number;
  totalAssetsThb: number;
  totalLiabilitiesThb: number;
  fxThbPerUsd: number | null;
}

export interface HoldingOut {
  id: string;
  portfolio: string;
  type: EnrichedAsset['type'];
  symbol: string;
  name: string;
  currency: 'THB' | 'USD';
  direction: 'long' | 'short';
  quantity: number;
  avgCost: number; // native currency
  currentPrice: number; // native currency
  change24hPct: number;
  marketValue: number; // native, quantity * currentPrice
  marketValueThb: number;
  costBasis: number; // native, quantity * avgCost
  unrealizedPl: number; // native; long: value - cost, short: cost - value
  unrealizedPlPct: number | null; // unrealizedPl / costBasis * 100, null when costBasis is 0
  realizedPl: number; // native
}

export interface HoldingsFilter {
  portfolio?: string; // portfolio name (case-insensitive) or id
  type?: EnrichedAsset['type'];
  includeClosed?: boolean; // include quantity 0 positions; default false
}

export interface PortfolioOut {
  id: string;
  name: string;
  holdings: number; // open positions
  marketValueThb: number; // longs minus shorts
}

export interface TransactionOut {
  id: string;
  date: string;
  side: 'buy' | 'sell' | 'deposit' | 'withdraw';
  symbol: string;
  assetName: string;
  portfolio: string;
  currency: 'THB' | 'USD';
  quantity: number;
  price: number;
  fee: number;
  total: number; // quantity * price (+ fee on buy/deposit, - fee on sell/withdraw)
}

export interface TransactionsFilter {
  symbol?: string; // case-insensitive exact match on asset symbol
  portfolio?: string; // portfolio name (case-insensitive) or id
  side?: TransactionOut['side'];
  from?: string; // YYYY-MM-DD inclusive
  to?: string; // YYYY-MM-DD inclusive
  limit?: number; // default 100, max 500; newest first
}

export interface TransactionsOut {
  total: number; // matches before the limit
  returned: number;
  transactions: TransactionOut[];
}

export interface LiabilityOut {
  id: string;
  name: string;
  currency: string;
  amount: number; // native
  amountThb: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 10000) / 10000;
const round8 = (n: number): number => Math.round(n * 1e8) / 1e8;

/** A THB amount paired with its USD conversion at `fx` (THB per USD). */
function toMoney(thb: number, fx: number): Money {
  return { thb: round2(thb), usd: round2(fx > 0 ? thb / fx : 0) };
}

/** Portfolio filter: exact id, or name compared case-insensitively (trimmed). */
function portfolioMatches(
  portfolio: { id: string; name: string },
  value: string,
): boolean {
  const needle = value.trim();
  return (
    portfolio.id === needle ||
    portfolio.name.trim().toLowerCase() === needle.toLowerCase()
  );
}

/**
 * TransactionsService stores every side as 'buy' or 'sell', including cash
 * deposits/withdrawals. Show deposit-type assets as 'deposit'/'withdraw' so the
 * agent sees (and can filter by) what the user actually did.
 */
function displaySide(tx: Transaction): TransactionOut['side'] {
  if (tx.asset.type !== 'deposit') return tx.side;
  if (tx.side === 'buy') return 'deposit';
  if (tx.side === 'sell') return 'withdraw';
  return tx.side;
}

/** One asset shaped for output, plus values needed only for aggregation. */
interface LoadedHolding {
  asset: EnrichedAsset;
  holding: HoldingOut;
  open: boolean;
  /** Unrounded market value in THB, used to aggregate portfolios accurately. */
  marketValueThbRaw: number;
}

function shapeHolding(asset: EnrichedAsset, fx: number): LoadedHolding {
  const q = Number(asset.position.quantity);
  const price = Number(asset.currentPrice);
  const avgCost = Number(asset.position.avgCost);
  const direction = asset.direction || 'long';
  const multiplier = asset.currency === 'USD' ? fx : 1;
  const marketValue = q * price;
  const costBasis = q * avgCost;
  const unrealizedPl =
    direction === 'short' ? costBasis - marketValue : marketValue - costBasis;
  const unrealizedPlPct =
    costBasis === 0 ? null : (unrealizedPl / costBasis) * 100;
  return {
    asset,
    open: q > 0,
    marketValueThbRaw: marketValue * multiplier,
    holding: {
      id: asset.id,
      portfolio: asset.portfolio.name,
      type: asset.type,
      symbol: asset.symbol,
      name: asset.name,
      currency: asset.currency,
      direction,
      quantity: round8(q),
      avgCost: round8(avgCost),
      currentPrice: round8(price),
      change24hPct: round2(Number(asset.change24h)),
      marketValue: round2(marketValue),
      marketValueThb: round2(marketValue * multiplier),
      costBasis: round2(costBasis),
      unrealizedPl: round2(unrealizedPl),
      unrealizedPlPct:
        unrealizedPlPct === null ? null : round2(unrealizedPlPct),
      realizedPl: round2(Number(asset.position.realizedPnl)),
    },
  };
}

@Injectable()
export class McpToolsService {
  constructor(
    private readonly assets: AssetsService,
    private readonly netWorth: NetWorthService,
    private readonly transactions: TransactionsService,
    private readonly liabilities: LiabilitiesService,
    private readonly prices: PricesService,
  ) {}

  async getNetWorthSummary(userId: string): Promise<NetWorthSummaryOut> {
    const summary = await this.netWorth.getSummary(userId);
    const fx = Number(summary.fx);
    return {
      asOf: new Date().toISOString(),
      fxThbPerUsd: round4(fx),
      totalAssets: toMoney(Number(summary.totalAssetsThb), fx),
      totalLiabilities: toMoney(Number(summary.totalLiabilitiesThb), fx),
      netWorth: toMoney(Number(summary.netWorthThb), fx),
      todayPl: toMoney(Number(summary.todayPlThb), fx),
      totalCost: toMoney(Number(summary.totalCostThb), fx),
    };
  }

  async getNetWorthHistory(
    userId: string,
    days?: number,
  ): Promise<NetWorthPointOut[]> {
    const rows = await this.netWorth.getHistory(userId, days);
    return rows
      .slice()
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      .map((row) => ({
        date: row.date,
        netWorthThb: round2(Number(row.netWorthThb)),
        totalAssetsThb: round2(Number(row.totalAssetsThb)),
        totalLiabilitiesThb: round2(Number(row.totalLiabilitiesThb)),
        fxThbPerUsd: row.fxRate == null ? null : round4(Number(row.fxRate)),
      }));
  }

  async listHoldings(
    userId: string,
    filter: HoldingsFilter,
  ): Promise<HoldingOut[]> {
    const items = await this.loadHoldings(userId);
    const rows = items
      .filter(({ asset, holding, open }) => {
        if (!open && !filter.includeClosed) return false;
        if (filter.type !== undefined && holding.type !== filter.type) {
          return false;
        }
        if (
          filter.portfolio !== undefined &&
          !portfolioMatches(asset.portfolio, filter.portfolio)
        ) {
          return false;
        }
        return true;
      })
      .map(({ holding }) => holding);
    rows.sort((a, b) => b.marketValueThb - a.marketValueThb);
    return rows;
  }

  async listPortfolios(userId: string): Promise<PortfolioOut[]> {
    const items = await this.loadHoldings(userId);
    const groups = new Map<
      string,
      { id: string; name: string; holdings: number; marketValueThbRaw: number }
    >();
    for (const { asset, holding, open, marketValueThbRaw } of items) {
      let group = groups.get(asset.portfolio.id);
      if (!group) {
        group = {
          id: asset.portfolio.id,
          name: asset.portfolio.name,
          holdings: 0,
          marketValueThbRaw: 0,
        };
        groups.set(asset.portfolio.id, group);
      }
      if (open) {
        group.holdings += 1;
        group.marketValueThbRaw +=
          holding.direction === 'short'
            ? -marketValueThbRaw
            : marketValueThbRaw;
      }
    }
    const result = [...groups.values()].map((group) => ({
      id: group.id,
      name: group.name,
      holdings: group.holdings,
      marketValueThb: round2(group.marketValueThbRaw),
    }));
    result.sort((a, b) => b.marketValueThb - a.marketValueThb);
    return result;
  }

  async listTransactions(
    userId: string,
    filter: TransactionsFilter,
  ): Promise<TransactionsOut> {
    const txs = await this.transactions.findAll(userId);
    // findAll returns rows newest first; filtering and slicing preserve that.
    const matched = txs.filter((tx) => {
      const side = displaySide(tx);
      if (
        filter.symbol !== undefined &&
        tx.asset.symbol.toLowerCase() !== filter.symbol.toLowerCase()
      ) {
        return false;
      }
      if (
        filter.portfolio !== undefined &&
        !portfolioMatches(tx.asset.portfolio, filter.portfolio)
      ) {
        return false;
      }
      if (filter.side !== undefined && side !== filter.side) {
        return false;
      }
      if (filter.from !== undefined && tx.date < filter.from) {
        return false;
      }
      if (filter.to !== undefined && tx.date > filter.to) {
        return false;
      }
      return true;
    });
    const requested = Number(filter.limit ?? 100);
    const limit = Math.min(
      Math.max(Number.isFinite(requested) ? requested : 100, 1),
      500,
    );
    const page = matched.slice(0, limit);
    return {
      total: matched.length,
      returned: page.length,
      transactions: page.map((tx) => {
        const quantity = Number(tx.quantity);
        const price = Number(tx.price);
        const fee = Number(tx.fee);
        const side = displaySide(tx);
        const addFee = side === 'buy' || side === 'deposit';
        return {
          id: tx.id,
          date: tx.date,
          side,
          symbol: tx.asset.symbol,
          assetName: tx.asset.name,
          portfolio: tx.asset.portfolio.name,
          currency: tx.asset.currency,
          quantity: round8(quantity),
          price: round8(price),
          fee: round2(fee),
          total: round2(quantity * price + (addFee ? fee : -fee)),
        };
      }),
    };
  }

  async listLiabilities(userId: string): Promise<LiabilityOut[]> {
    const [rows, fx] = await Promise.all([
      this.liabilities.findAll(userId),
      this.prices.getFxRate(),
    ]);
    const rate = Number(fx);
    const result = rows.map((liability) => {
      const amount = Number(liability.amount);
      const multiplier = liability.currency === 'USD' ? rate : 1;
      return {
        id: liability.id,
        name: liability.name,
        currency: liability.currency,
        amount: round2(amount),
        amountThb: round2(amount * multiplier),
      };
    });
    result.sort((a, b) => b.amountThb - a.amountThb);
    return result;
  }

  /**
   * Net new money per period and its % of total assets at the period start
   * (see net-worth/savings-rate.ts). Oldest first; `last` keeps the most
   * recent N periods.
   */
  async getSavingsRate(
    userId: string,
    period: SavingsPeriod,
    last?: number,
  ): Promise<SavingsRow[]> {
    const rows = await this.netWorth.getSavingsRate(userId, period);
    return last ? rows.slice(-last) : rows;
  }

  async getFxRate(): Promise<{ thbPerUsd: number }> {
    const fx = await this.prices.getFxRate();
    return { thbPerUsd: round4(Number(fx)) };
  }

  /**
   * Loads enriched assets and the FX rate once per call; shared by
   * listHoldings and listPortfolios so neither hits the services twice.
   */
  private async loadHoldings(userId: string): Promise<LoadedHolding[]> {
    const [assets, fx] = await Promise.all([
      this.assets.findAll(userId),
      this.prices.getFxRate(),
    ]);
    const rate = Number(fx);
    return assets.map((asset) => shapeHolding(asset, rate));
  }
}
