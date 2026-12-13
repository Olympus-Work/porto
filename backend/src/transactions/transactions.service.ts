import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Transaction } from './entities/transaction.entity';
import { Asset } from '../assets/entities/asset.entity';
import {
  PositionService,
  SimpleTransaction,
  toSimpleTransaction,
} from '../position/position.service';
import { bangkokDateKey } from '../common/bangkok-date';

@Injectable()
export class TransactionsService {
  private readonly logger = new Logger(TransactionsService.name);
  constructor(
    @InjectRepository(Transaction)
    private transactionRepo: Repository<Transaction>,
    @InjectRepository(Asset)
    private assetRepo: Repository<Asset>,
    private positionService: PositionService,
  ) {}

  async findAll(userId: string): Promise<Transaction[]> {
    return this.transactionRepo
      .createQueryBuilder('tx')
      .innerJoinAndSelect('tx.asset', 'asset')
      .innerJoinAndSelect('asset.portfolio', 'portfolio')
      .where('portfolio.userId = :userId', { userId })
      .orderBy('tx.date', 'DESC')
      .addOrderBy('tx.createdAt', 'DESC')
      .getMany();
  }

  async findOne(id: string, userId: string): Promise<Transaction> {
    const tx = await this.transactionRepo
      .createQueryBuilder('tx')
      .innerJoinAndSelect('tx.asset', 'asset')
      .innerJoinAndSelect('asset.portfolio', 'portfolio')
      .where('tx.id = :id', { id })
      .andWhere('portfolio.userId = :userId', { userId })
      .getOne();

    if (!tx) {
      throw new NotFoundException('ไม่พบรายการธุรกรรมนี้');
    }
    return tx;
  }

  async create(
    userId: string,
    assetId: string,
    side: 'buy' | 'sell' | 'deposit' | 'withdraw',
    quantity: number,
    price: number,
    fee: number,
    date: string,
  ): Promise<Transaction> {
    this.logger.log(
      `Creating transaction side=${side} qty=${quantity} price=${price} asset=${assetId}`,
    );
    // 1. Verify asset ownership
    const asset = await this.assetRepo
      .createQueryBuilder('asset')
      .innerJoinAndSelect('asset.portfolio', 'portfolio')
      .where('asset.id = :assetId', { assetId })
      .andWhere('portfolio.userId = :userId', { userId })
      .getOne();

    if (!asset) {
      throw new NotFoundException('ไม่พบสินทรัพย์นี้ หรือคุณไม่มีสิทธิ์เข้าถึง');
    }

    // 2. Validate side vs asset type
    if (asset.type === 'deposit') {
      if (
        side !== 'buy' &&
        side !== 'deposit' &&
        side !== 'sell' &&
        side !== 'withdraw'
      ) {
        throw new BadRequestException('ประเภทรายการไม่ถูกต้องสำหรับเงินฝาก');
      }
      // For deposit type in database, side should standardise to 'buy' (deposit) or 'sell' (withdraw)
      // to keep average cost math matching the design prototype.
      // In the prototype code:
      // 'buy' maps to deposit/ฝาก, 'sell' maps to withdraw/ถอน.
      // So let's map:
      // side = deposit -> buy
      // side = withdraw -> sell
    }

    let dbSide: 'buy' | 'sell' = 'buy';
    if (side === 'sell' || side === 'withdraw') {
      dbSide = 'sell';
    }

    // 3. The holding must not go below zero at any point in history
    const row = {
      side: dbSide,
      quantity,
      price: asset.type === 'deposit' ? 1 : price,
      fee: asset.type === 'deposit' ? 0 : fee,
      date: date || bangkokDateKey(),
    };
    await this.assertHistoryStaysValid(asset, null, row);

    this.logger.log(
      `Transaction validated – persisting side=${dbSide} for asset=${assetId}`,
    );
    const tx = this.transactionRepo.create({ assetId, ...row });

    const saved = await this.transactionRepo.save(tx);
    this.logger.log(
      `Transaction created successfully id=${saved.id} side=${dbSide} asset=${assetId}`,
    );
    return saved;
  }

  async update(
    id: string,
    userId: string,
    assetId: string,
    side: 'buy' | 'sell' | 'deposit' | 'withdraw',
    quantity: number,
    price: number,
    fee: number,
    date: string,
  ): Promise<Transaction> {
    this.logger.log(
      `Updating transaction id=${id} side=${side} qty=${quantity} price=${price} asset=${assetId} for user=${userId}`,
    );
    // 1. Verify transaction ownership and existence
    const tx = await this.findOne(id, userId);

    // 2. Verify asset ownership and existence
    const asset = await this.assetRepo
      .createQueryBuilder('asset')
      .innerJoinAndSelect('asset.portfolio', 'portfolio')
      .where('asset.id = :assetId', { assetId })
      .andWhere('portfolio.userId = :userId', { userId })
      .getOne();

    if (!asset) {
      throw new NotFoundException('ไม่พบสินทรัพย์นี้ หรือคุณไม่มีสิทธิ์เข้าถึง');
    }

    // 3. Validate side vs asset type
    if (asset.type === 'deposit') {
      if (
        side !== 'buy' &&
        side !== 'deposit' &&
        side !== 'sell' &&
        side !== 'withdraw'
      ) {
        throw new BadRequestException('ประเภทรายการไม่ถูกต้องสำหรับเงินฝาก');
      }
    }

    let dbSide: 'buy' | 'sell' = 'buy';
    if (side === 'sell' || side === 'withdraw') {
      dbSide = 'sell';
    }

    // 4. The holding must not go below zero at any point in history. The
    // edited row keeps its creation time, so its place within a day stays put.
    const row = {
      side: dbSide,
      quantity,
      price: asset.type === 'deposit' ? 1 : price,
      fee: asset.type === 'deposit' ? 0 : fee,
      // An empty date on edit keeps the trade's date rather than moving it to today.
      date: date || tx.date,
    };
    await this.assertHistoryStaysValid(asset, id, {
      ...row,
      createdAt: tx.createdAt,
    });
    // Moving the row to another asset takes it out of the old asset's history.
    if (tx.assetId !== assetId) {
      await this.assertHistoryStaysValid(tx.asset, id, null);
    }

    Object.assign(tx, { assetId, ...row });

    const saved = await this.transactionRepo.save(tx);
    this.logger.log(`Transaction updated successfully id=${id}`);
    return saved;
  }

  async remove(id: string, userId: string): Promise<void> {
    this.logger.log(`Deleting transaction id=${id} for user=${userId}`);
    const tx = await this.findOne(id, userId);
    await this.assertHistoryStaysValid(tx.asset, id, null);
    await this.transactionRepo.delete(id);
    this.logger.log(`Transaction deleted id=${id}`);
  }

  /**
   * Rejects a change that makes the holding go below zero at any point in the
   * asset's history (by date, then creation time). Checking only the final
   * quantity let a backdated sell, or deleting an earlier buy, through.
   * An asset whose history was already broken before the change is not
   * blocked, so old data can still be fixed.
   */
  private async assertHistoryStaysValid(
    asset: Pick<Asset, 'id' | 'direction'>,
    removedId: string | null,
    added: SimpleTransaction | null,
  ): Promise<void> {
    const rows = await this.transactionRepo.find({
      where: { assetId: asset.id },
    });
    const before = rows.map(toSimpleTransaction);
    const after = rows
      .filter((t) => t.id !== removedId)
      .map(toSimpleTransaction);
    if (added) after.push(added);

    const direction = asset.direction === 'short' ? 'short' : 'long';
    const oversell = this.positionService.findOversell(after, direction);
    if (!oversell || this.positionService.findOversell(before, direction)) {
      return;
    }
    // 8 digits like the stored quantity; 0.1 + 0.2 would print 0.30000000000000004.
    const held = Number(oversell.held.toFixed(8));
    throw new BadRequestException(
      direction === 'short'
        ? `ไม่สามารถ cover เกินจำนวนที่ short อยู่ได้ (ณ วันที่ ${oversell.date} short อยู่ ${held} หน่วย)`
        : `ไม่สามารถขายเกินจำนวนที่ถืออยู่ได้ (ณ วันที่ ${oversell.date} ถืออยู่ ${held} หน่วย)`,
    );
  }
}
