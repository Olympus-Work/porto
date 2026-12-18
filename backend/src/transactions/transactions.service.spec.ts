import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TransactionsService } from './transactions.service';
import { Transaction } from './entities/transaction.entity';
import { Asset } from '../assets/entities/asset.entity';
import { PositionService } from '../position/position.service';
import { NotFoundException, BadRequestException } from '@nestjs/common';

/** A stored row, as transactionRepo.find returns it. */
const row = (over: Partial<Transaction> = {}): any => ({
  id: 'tx-1',
  assetId: 'asset-1',
  side: 'buy',
  quantity: 10,
  price: 100,
  fee: 0,
  date: '2026-01-01',
  createdAt: new Date('2026-01-01T08:00:00Z'),
  ...over,
});

const mockTransaction = {
  id: 'tx-1',
  assetId: 'asset-1',
  side: 'buy',
  quantity: 10,
  price: 150,
  fee: 5,
  date: '2026-01-01',
  createdAt: new Date('2026-01-01T08:00:00Z'),
  asset: {
    id: 'asset-1',
    type: 'us',
    direction: 'long',
    portfolio: {
      id: 'port-1',
      userId: 'user-1',
    },
  },
};

describe('TransactionsService', () => {
  let service: TransactionsService;
  let transactionRepo: Repository<Transaction>;
  let assetRepo: Repository<Asset>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TransactionsService,
        {
          provide: getRepositoryToken(Transaction),
          useValue: {
            find: jest.fn().mockResolvedValue([mockTransaction]),
            findOne: jest.fn().mockResolvedValue(mockTransaction),
            create: jest.fn().mockReturnValue(mockTransaction),
            save: jest.fn().mockResolvedValue(mockTransaction),
            delete: jest.fn().mockResolvedValue({ affected: 1 }),
            createQueryBuilder: jest.fn().mockReturnValue({
              innerJoinAndSelect: jest.fn().mockReturnThis(),
              where: jest.fn().mockReturnThis(),
              andWhere: jest.fn().mockReturnThis(),
              orderBy: jest.fn().mockReturnThis(),
              addOrderBy: jest.fn().mockReturnThis(),
              getMany: jest.fn().mockResolvedValue([mockTransaction]),
              getOne: jest.fn().mockResolvedValue(mockTransaction),
            }),
          },
        },
        {
          provide: getRepositoryToken(Asset),
          useValue: {
            createQueryBuilder: jest.fn().mockReturnValue({
              innerJoinAndSelect: jest.fn().mockReturnThis(),
              where: jest.fn().mockReturnThis(),
              andWhere: jest.fn().mockReturnThis(),
              getOne: jest.fn().mockResolvedValue(mockTransaction.asset),
            }),
          },
        },
        PositionService,
      ],
    }).compile();

    service = module.get<TransactionsService>(TransactionsService);
    transactionRepo = module.get<Repository<Transaction>>(
      getRepositoryToken(Transaction),
    );
    assetRepo = module.get<Repository<Asset>>(getRepositoryToken(Asset));
  });

  /** Point the asset lookup at another asset (per test override). */
  const useAsset = (asset: any) => {
    const qb = assetRepo.createQueryBuilder();
    jest.spyOn(qb, 'getOne').mockResolvedValue(asset);
    jest.spyOn(assetRepo, 'createQueryBuilder').mockReturnValue(qb);
  };

  /** Point the transaction lookup (findOne) at another row. */
  const useTx = (tx: any) => {
    const qb = transactionRepo.createQueryBuilder();
    jest.spyOn(qb, 'getOne').mockResolvedValue(tx);
    jest.spyOn(transactionRepo, 'createQueryBuilder').mockReturnValue(qb);
  };

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    it('should return transactions list', async () => {
      const result = await service.findAll('user-1');
      expect(result).toBeDefined();
    });
  });

  describe('findOne', () => {
    it('should return single transaction', async () => {
      const result = await service.findOne('tx-1', 'user-1');
      expect(result).toEqual(mockTransaction);
    });

    it('should throw NotFoundException if not found', async () => {
      const qb = transactionRepo.createQueryBuilder();
      jest.spyOn(qb, 'getOne').mockResolvedValue(null);
      jest.spyOn(transactionRepo, 'createQueryBuilder').mockReturnValue(qb);

      await expect(service.findOne('invalid-tx', 'user-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('create', () => {
    it('should create and save buy transaction', async () => {
      const result = await service.create(
        'user-1',
        'asset-1',
        'buy',
        5,
        100,
        2,
        '2026-01-01',
      );
      expect(result).toBeDefined();
      expect(transactionRepo.save).toHaveBeenCalled();
    });

    it('should throw NotFoundException if asset not owned or exists', async () => {
      const assetQb = assetRepo.createQueryBuilder();
      jest.spyOn(assetQb, 'getOne').mockResolvedValue(null);
      jest.spyOn(assetRepo, 'createQueryBuilder').mockReturnValue(assetQb);

      await expect(
        service.create('user-1', 'invalid-asset', 'buy', 5, 100, 2, ''),
      ).rejects.toThrow(NotFoundException);
    });

    it('should map deposit side correctly and save for deposit asset type', async () => {
      useAsset({
        id: 'asset-2',
        type: 'deposit',
        direction: 'long',
        portfolio: { id: 'port-1', userId: 'user-1' },
      });

      const result = await service.create(
        'user-1',
        'asset-2',
        'deposit',
        500,
        1,
        0,
        '',
      );
      expect(result).toBeDefined();
    });

    it('stores a cash withdraw as sell with price 1 and no fee', async () => {
      useAsset({
        id: 'asset-2',
        type: 'deposit',
        direction: 'long',
        portfolio: { id: 'port-1', userId: 'user-1' },
      });
      jest
        .spyOn(transactionRepo, 'find')
        .mockResolvedValue([row({ quantity: 1000 })]);

      await service.create(
        'user-1',
        'asset-2',
        'withdraw',
        500,
        99,
        5,
        '2026-01-02',
      );
      expect(transactionRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          side: 'sell',
          quantity: 500,
          price: 1,
          fee: 0,
          date: '2026-01-02',
        }),
      );
    });

    it('should throw BadRequestException if selling more than current quantity', async () => {
      jest
        .spyOn(transactionRepo, 'find')
        .mockResolvedValue([row({ quantity: 2 })]);
      await expect(
        service.create('user-1', 'asset-1', 'sell', 5, 200, 0, ''),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject a sell dated before the buy it closes', async () => {
      jest
        .spyOn(transactionRepo, 'find')
        .mockResolvedValue([
          row({ side: 'buy', quantity: 10, date: '2026-02-01' }),
        ]);
      await expect(
        service.create('user-1', 'asset-1', 'sell', 5, 100, 0, '2026-01-15'),
      ).rejects.toThrow(BadRequestException);
      expect(transactionRepo.save).not.toHaveBeenCalled();
    });

    it('should accept the same sell dated after the buy', async () => {
      jest
        .spyOn(transactionRepo, 'find')
        .mockResolvedValue([
          row({ side: 'buy', quantity: 10, date: '2026-02-01' }),
        ]);
      const result = await service.create(
        'user-1',
        'asset-1',
        'sell',
        5,
        100,
        0,
        '2026-03-01',
      );
      expect(result).toBeDefined();
      expect(transactionRepo.save).toHaveBeenCalled();
    });

    it('should accept a buy on a history that is already oversold', async () => {
      jest
        .spyOn(transactionRepo, 'find')
        .mockResolvedValue([
          row({ id: 'tx-sell', side: 'sell', quantity: 5, date: '2026-01-01' }),
          row({ id: 'tx-buy', side: 'buy', quantity: 10, date: '2026-02-01' }),
        ]);
      const result = await service.create(
        'user-1',
        'asset-1',
        'buy',
        1,
        100,
        0,
        '2026-03-01',
      );
      expect(result).toBeDefined();
    });

    it('defaults an empty date to the Bangkok date, not the UTC date', async () => {
      // 2026-03-01T18:30Z is already 2026-03-02 01:30 in Bangkok.
      jest.useFakeTimers({ now: new Date('2026-03-01T18:30:00Z') });
      try {
        await service.create('user-1', 'asset-1', 'buy', 5, 100, 0, '');
        expect(transactionRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({ date: '2026-03-02' }),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('should reject a buy that covers more than a short asset holds', async () => {
      useAsset({
        id: 'asset-1',
        type: 'us',
        direction: 'short',
        portfolio: { id: 'port-1', userId: 'user-1' },
      });
      jest
        .spyOn(transactionRepo, 'find')
        .mockResolvedValue([
          row({ side: 'sell', quantity: 3, date: '2026-01-01' }),
        ]);
      await expect(
        service.create('user-1', 'asset-1', 'buy', 5, 100, 0, '2026-02-01'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('update', () => {
    it('keeps the stored date when an edit sends an empty date', async () => {
      useTx({ ...mockTransaction, date: '2025-12-31' });
      await service.update('tx-1', 'user-1', 'asset-1', 'buy', 5, 150, 2, '');
      expect(transactionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ date: '2025-12-31' }),
      );
    });

    it('should successfully update and return the transaction', async () => {
      const result = await service.update(
        'tx-1',
        'user-1',
        'asset-1',
        'buy',
        5,
        150,
        2,
        '2026-01-01',
      );
      expect(result).toBeDefined();
    });

    it('should throw BadRequestException on sell update exceeding holdings limit', async () => {
      jest
        .spyOn(transactionRepo, 'find')
        .mockResolvedValue([row({ side: 'buy', quantity: 10 })]);
      await expect(
        service.update('tx-1', 'user-1', 'asset-1', 'sell', 10, 150, 2, ''),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject an update that lowers a buy below what was later sold', async () => {
      useTx(
        row({ id: 'tx-buy', side: 'buy', quantity: 10, date: '2026-01-01' }),
      );
      jest
        .spyOn(transactionRepo, 'find')
        .mockResolvedValue([
          row({ id: 'tx-buy', side: 'buy', quantity: 10, date: '2026-01-01' }),
          row({ id: 'tx-sell', side: 'sell', quantity: 8, date: '2026-02-01' }),
        ]);
      await expect(
        service.update(
          'tx-buy',
          'user-1',
          'asset-1',
          'buy',
          5,
          100,
          0,
          '2026-01-01',
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it("should reject moving a buy to another asset when the old asset's later sell needs it", async () => {
      const buy = row({
        id: 'tx-buy',
        side: 'buy',
        quantity: 10,
        price: 100,
        fee: 0,
        date: '2026-01-01',
        createdAt: new Date('2026-01-01T09:00:00Z'),
        asset: mockTransaction.asset,
      });
      useTx(buy);
      useAsset({
        id: 'asset-2',
        type: 'us',
        direction: 'long',
        portfolio: { id: 'port-1', userId: 'user-1' },
      });
      jest.spyOn(transactionRepo, 'find').mockImplementation((({
        where,
      }: any) =>
        where.assetId === 'asset-1'
          ? [
              buy,
              row({
                id: 'tx-sell',
                side: 'sell',
                quantity: 5,
                date: '2026-02-01',
              }),
            ]
          : []) as any);

      await expect(
        service.update(
          'tx-buy',
          'user-1',
          'asset-2',
          'buy',
          10,
          100,
          0,
          '2026-01-01',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(transactionRepo.save).not.toHaveBeenCalled();
    });

    it('should allow editing a buy that a same-day later sell depends on', async () => {
      const buy = row({ id: 'tx-buy', asset: mockTransaction.asset });
      useTx(buy);
      useAsset({
        id: 'asset-1',
        type: 'us',
        direction: 'long',
        portfolio: { id: 'port-1', userId: 'user-1' },
      });
      jest.spyOn(transactionRepo, 'find').mockResolvedValue([
        buy,
        row({
          id: 'tx-sell',
          side: 'sell',
          price: 120,
          createdAt: new Date('2026-01-01T09:00:00Z'),
        }),
      ]);

      const result = await service.update(
        'tx-buy',
        'user-1',
        'asset-1',
        'buy',
        10,
        105,
        0,
        '2026-01-01',
      );
      expect(result).toBeDefined();
      expect(transactionRepo.save).toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('should successfully remove transaction', async () => {
      await service.remove('tx-1', 'user-1');
      expect(transactionRepo.delete).toHaveBeenCalledWith('tx-1');
    });

    it('should reject removing a buy a later sell depends on', async () => {
      const buy = row({
        id: 'tx-buy',
        side: 'buy',
        quantity: 10,
        date: '2026-01-01',
        asset: mockTransaction.asset,
      });
      useTx(buy);
      jest
        .spyOn(transactionRepo, 'find')
        .mockResolvedValue([
          buy,
          row({ id: 'tx-sell', side: 'sell', quantity: 5, date: '2026-02-01' }),
        ]);
      await expect(service.remove('tx-buy', 'user-1')).rejects.toThrow(
        BadRequestException,
      );
      expect(transactionRepo.delete).not.toHaveBeenCalled();
    });
  });
});
