import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Asset } from '../assets/entities/asset.entity';
import { Liability } from '../liabilities/entities/liability.entity';
import { Transaction } from '../transactions/entities/transaction.entity';
import { NetWorthHistory } from './entities/net-worth-history.entity';
import {
  PositionService,
  toSimpleTransaction,
} from '../position/position.service';
import { PricesService } from '../prices/prices.service';
import { computeSavingsRate, SavingsPeriod, SavingsRow } from './savings-rate';

/** All amounts in THB (base currency); `fx` is THB per USD. */
export interface NetWorthSummary {
  totalAssetsThb: number;
  totalLiabilitiesThb: number;
  netWorthThb: number;
  todayPlThb: number;
  totalCostThb: number;
  fx: number;
}

// Snapshot days roll over at Bangkok midnight, matching the daily cron.
export function bangkokDateKey(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(
    d,
  );
}

@Injectable()
export class NetWorthService {
  private readonly logger = new Logger(NetWorthService.name);
  constructor(
    @InjectRepository(Asset)
    private assetRepo: Repository<Asset>,
    @InjectRepository(Liability)
    private liabilityRepo: Repository<Liability>,
    @InjectRepository(Transaction)
    private transactionRepo: Repository<Transaction>,
    @InjectRepository(NetWorthHistory)
    private netWorthHistoryRepo: Repository<NetWorthHistory>,
    private positionService: PositionService,
    private pricesService: PricesService,
  ) {}

  async getSummary(userId: string): Promise<NetWorthSummary> {
    this.logger.log(`Computing net-worth summary for user=${userId}`);
    // 1. Fetch assets and their transactions
    const assets = await this.assetRepo.find({
      where: { portfolio: { userId } },
      relations: { portfolio: true, transactions: true },
    });

    // 2. Fetch liabilities
    const liabilities = await this.liabilityRepo.find({
      where: { userId },
    });
    // 3. Fetch FX rate
    const fx = await this.pricesService.getFxRate();

    const totalLiabilitiesThb = liabilities.reduce((sum, l) => {
      const multiplier = l.currency === 'USD' ? fx : 1;
      return sum + Number(l.amount) * multiplier;
    }, 0);

    let totalAssetsThb = 0;
    let totalCostThb = 0;
    let todayPlThb = 0;

    // Held assets only; their prices are fetched in parallel.
    const held = assets
      .map((asset) => ({
        asset,
        position: this.positionService.calculate(
          asset.transactions.map(toSimpleTransaction),
          asset.direction || 'long',
        ),
      }))
      .filter(({ position }) => position.quantity > 0);
    const quotes = await Promise.all(
      held.map(({ asset, position }) =>
        this.pricesService.quoteFor(asset, position.avgCost),
      ),
    );

    for (const [i, { asset, position }] of held.entries()) {
      // Native currency, so the fx multiplier below converts correctly.
      const { price, change24h: chg24h } = quotes[i];

      // Convert to THB
      // Yahoo prices for US stocks are in USD. Crypto simple price query 'thb' is already in THB.
      // So if asset.currency is USD, we multiply by fx.
      const multiplier = asset.currency === 'USD' ? fx : 1;
      const assetValThb = position.quantity * price * multiplier;
      const isShort = (asset.direction || 'long') === 'short';

      // Short positions are subtracted (they represent a liability/obligation to buy back)
      if (isShort) {
        totalAssetsThb -= assetValThb;
      } else {
        totalAssetsThb += assetValThb;
      }
      totalCostThb += position.quantity * position.avgCost * multiplier;

      // 24h P&L Calculation:
      // profit/loss of today = currentVal - currentVal / (1 + changePercent / 100)
      // For short positions, profit is reversed (price drop = profit)
      if (chg24h !== 0) {
        const rawPl = assetValThb - assetValThb / (1 + chg24h / 100);
        todayPlThb += isShort ? -rawPl : rawPl;
      }
    }

    const netWorthThb = totalAssetsThb - totalLiabilitiesThb;
    this.logger.log(
      `Net-worth summary: assets=฿${totalAssetsThb.toFixed(2)} liabilities=฿${totalLiabilitiesThb.toFixed(2)} netWorth=฿${netWorthThb.toFixed(2)} fx=${fx}`,
    );

    return {
      totalAssetsThb,
      totalLiabilitiesThb,
      netWorthThb,
      todayPlThb,
      totalCostThb,
      fx,
    };
  }

  async getHistory(userId: string, days?: number): Promise<NetWorthHistory[]> {
    const query = this.netWorthHistoryRepo
      .createQueryBuilder('history')
      .where('history.userId = :userId', { userId })
      .orderBy('history.date', 'ASC');

    if (days) {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - days);
      query.andWhere('history.date >= :cutoff', {
        cutoff: bangkokDateKey(cutoff),
      });
    }

    return query.getMany();
  }

  /** Net new money per period and its % of total assets at period start. */
  async getSavingsRate(
    userId: string,
    period: SavingsPeriod,
  ): Promise<SavingsRow[]> {
    const [txs, snapshots, fx] = await Promise.all([
      this.transactionRepo
        .createQueryBuilder('tx')
        .innerJoinAndSelect('tx.asset', 'asset')
        .innerJoin('asset.portfolio', 'portfolio')
        .where('portfolio.userId = :userId', { userId })
        .getMany(),
      this.netWorthHistoryRepo.find({
        where: { userId },
        order: { date: 'ASC' },
      }),
      this.pricesService.getFxRate(),
    ]);
    return computeSavingsRate(
      txs.map((t) => ({
        date: t.date,
        side: t.side,
        quantity: t.quantity,
        price: t.price,
        fee: t.fee,
        currency: t.asset.currency,
        direction: t.asset.direction,
      })),
      snapshots,
      period,
      fx,
      bangkokDateKey(),
    );
  }

  async recordSnapshot(userId: string): Promise<NetWorthHistory> {
    this.logger.log(`Recording net-worth snapshot for user=${userId}`);
    const summary = await this.getSummary(userId);
    const todayStr = bangkokDateKey();

    // One statement, so a Refresh that lands with the midnight cron (or a
    // second tab) updates the row instead of hitting the unique (userId, date).
    await this.netWorthHistoryRepo.upsert(
      {
        userId,
        date: todayStr,
        totalAssetsThb: summary.totalAssetsThb,
        totalLiabilitiesThb: summary.totalLiabilitiesThb,
        netWorthThb: summary.netWorthThb,
        fxRate: summary.fx,
      },
      ['userId', 'date'],
    );
    return this.netWorthHistoryRepo.findOneByOrFail({ userId, date: todayStr });
  }
}
