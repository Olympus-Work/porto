import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DeepPartial, Repository } from 'typeorm';
import { Asset } from './entities/asset.entity';
import { Portfolio } from '../portfolios/entities/portfolio.entity';
import {
  PositionService,
  PositionSummary,
  toSimpleTransaction,
} from '../position/position.service';
import { PricesService } from '../prices/prices.service';

/** Asset row plus live price and computed position, as served by the API. */
export interface EnrichedAsset {
  id: string;
  portfolioId: string;
  type: Asset['type'];
  symbol: string;
  name: string;
  currency: Asset['currency'];
  yahooSymbol: string;
  manualPrice: number | null;
  sortOrder: number;
  direction: Asset['direction'];
  portfolio: { id: string; name: string; color: number };
  currentPrice: number;
  change24h: number;
  position: PositionSummary;
}

@Injectable()
export class AssetsService {
  private readonly logger = new Logger(AssetsService.name);
  constructor(
    @InjectRepository(Asset)
    private assetRepo: Repository<Asset>,
    @InjectRepository(Portfolio)
    private portfolioRepo: Repository<Portfolio>,
    private positionService: PositionService,
    private pricesService: PricesService,
  ) {}

  async findAll(userId: string): Promise<EnrichedAsset[]> {
    this.logger.log(`Fetching all assets for user=${userId}`);
    const assets = await this.assetRepo
      .createQueryBuilder('asset')
      .innerJoinAndSelect('asset.portfolio', 'portfolio')
      .leftJoinAndSelect('asset.transactions', 'transactions')
      .where('portfolio.userId = :userId', { userId })
      .orderBy('asset.sortOrder', 'ASC')
      .addOrderBy('asset.symbol', 'ASC')
      .getMany();

    // Prices are fetched in parallel; PricesService dedupes identical calls.
    const enriched = await Promise.all(assets.map((a) => this.enrich(a)));
    this.logger.log(
      `Returning ${enriched.length} enriched assets for user=${userId}`,
    );
    return enriched;
  }

  async findOne(id: string, userId: string): Promise<EnrichedAsset> {
    const asset = await this.assetRepo
      .createQueryBuilder('asset')
      .innerJoinAndSelect('asset.portfolio', 'portfolio')
      .leftJoinAndSelect('asset.transactions', 'transactions')
      .where('asset.id = :id', { id })
      .andWhere('portfolio.userId = :userId', { userId })
      .getOne();

    if (!asset) {
      throw new NotFoundException('ไม่พบสินทรัพย์นี้');
    }
    return this.enrich(asset);
  }

  /** Position from its transactions plus the live price in its native currency. */
  private async enrich(asset: Asset): Promise<EnrichedAsset> {
    const position = this.positionService.calculate(
      (asset.transactions || []).map(toSimpleTransaction),
      asset.direction || 'long',
    );
    const { price, change24h } = await this.pricesService.quoteFor(
      asset,
      position.avgCost,
    );
    return {
      id: asset.id,
      portfolioId: asset.portfolioId,
      type: asset.type,
      symbol: asset.symbol,
      name: asset.name,
      currency: asset.currency,
      yahooSymbol: asset.yahooSymbol,
      manualPrice: asset.manualPrice,
      sortOrder: asset.sortOrder,
      direction: asset.direction || 'long',
      portfolio: {
        id: asset.portfolio.id,
        name: asset.portfolio.name,
        color: asset.portfolio.color,
      },
      currentPrice: price,
      change24h,
      position,
    };
  }

  async create(
    userId: string,
    portfolioId: string,
    type: 'crypto' | 'th' | 'us' | 'fund' | 'deposit',
    symbol: string,
    name: string,
    currency: 'THB' | 'USD',
    yahooSymbol?: string,
    manualPrice?: number,
    direction?: 'long' | 'short',
  ): Promise<Asset> {
    this.logger.log(
      `Creating asset symbol=${symbol} type=${type} currency=${currency} direction=${direction || 'long'} in portfolio=${portfolioId}`,
    );
    // Verify portfolio ownership
    const portfolio = await this.portfolioRepo.findOne({
      where: { id: portfolioId, userId },
    });
    if (!portfolio) {
      throw new ForbiddenException('คุณไม่มีสิทธิ์เข้าถึงพอร์ตการลงทุนนี้');
    }

    // Auto-set sortOrder to append at end within same portfolio
    const count = await this.assetRepo.count({ where: { portfolioId } });

    const asset = this.assetRepo.create({
      portfolioId,
      type,
      symbol,
      name: name || symbol,
      currency,
      yahooSymbol: yahooSymbol || null,
      manualPrice: manualPrice !== undefined ? manualPrice : null,
      direction: direction || 'long',
      sortOrder: count,
    } as DeepPartial<Asset>);

    const saved = await this.assetRepo.save(asset);
    this.logger.log(`Asset created id=${saved.id} symbol=${symbol}`);
    return saved;
  }

  async update(
    id: string,
    userId: string,
    name?: string,
    manualPrice?: number,
  ): Promise<Asset> {
    this.logger.log(`Updating asset id=${id}`);
    const asset = await this.findOwned(id, userId);

    if (name !== undefined) {
      asset.name = name;
    }
    if (manualPrice !== undefined) {
      asset.manualPrice = manualPrice;
    }

    const saved = await this.assetRepo.save(asset);
    this.logger.log(`Asset updated successfully id=${id}`);
    return saved;
  }

  async reorder(userId: string, orderedIds: string[]): Promise<void> {
    this.logger.log(
      `Reordering ${orderedIds.length} assets for user=${userId}`,
    );
    // Verify all IDs belong to this user by joining with portfolio
    const assets = await this.assetRepo
      .createQueryBuilder('asset')
      .innerJoin('asset.portfolio', 'portfolio')
      .where('portfolio.userId = :userId', { userId })
      .andWhere('asset.id IN (:...ids)', { ids: orderedIds })
      .select('asset.id')
      .getMany();

    const userAssetIds = new Set(assets.map((a) => a.id));
    for (const id of orderedIds) {
      if (!userAssetIds.has(id)) {
        throw new BadRequestException('สินทรัพย์บางรายการไม่ถูกต้อง');
      }
    }

    // Bulk update sortOrder
    const updates = orderedIds.map((id, index) =>
      this.assetRepo.update(id, { sortOrder: index }),
    );
    await Promise.all(updates);
    this.logger.log(
      `Successfully reordered ${orderedIds.length} assets for user=${userId}`,
    );
  }

  async remove(id: string, userId: string): Promise<void> {
    this.logger.log(`Deleting asset id=${id} for user=${userId}`);
    // Ownership check only: findOne() would also fetch live prices.
    await this.findOwned(id, userId);
    await this.assetRepo.delete(id);
    this.logger.log(`Asset deleted id=${id}`);
  }

  /** The asset row if this user owns it, without prices or transactions. */
  private async findOwned(id: string, userId: string): Promise<Asset> {
    const asset = await this.assetRepo
      .createQueryBuilder('asset')
      .innerJoinAndSelect('asset.portfolio', 'portfolio')
      .where('asset.id = :id', { id })
      .andWhere('portfolio.userId = :userId', { userId })
      .getOne();
    if (!asset) {
      throw new NotFoundException('ไม่พบสินทรัพย์นี้');
    }
    return asset;
  }
}
