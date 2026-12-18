import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NetWorthService } from './net-worth.service';
import { bangkokDateKey } from '../common/bangkok-date';
import { Asset } from '../assets/entities/asset.entity';
import { Liability } from '../liabilities/entities/liability.entity';
import { Transaction } from '../transactions/entities/transaction.entity';
import { NetWorthHistory } from './entities/net-worth-history.entity';
import { PositionService } from '../position/position.service';
import { PricesService } from '../prices/prices.service';

const mockAsset = {
  id: 'asset-1',
  type: 'crypto',
  symbol: 'BTC',
  currency: 'USD',
  transactions: [],
};

const mockLiability = {
  id: 'liability-1',
  amount: 2000,
};

const mockNetWorthHistory = {
  id: 'nw-history-1',
  userId: 'user-1',
  date: '2026-01-01',
  totalAssetsThb: 100000,
  totalLiabilitiesThb: 2000,
  netWorthThb: 98000,
  fxRate: 35.84,
};

describe('NetWorthService', () => {
  let service: NetWorthService;
  let pricesService: PricesService;
  let historyRepo: Record<string, jest.Mock>;
  let assetRepo: Record<string, jest.Mock>;
  let positionService: Record<string, jest.Mock>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NetWorthService,
        {
          provide: getRepositoryToken(Asset),
          useValue: {
            find: jest.fn().mockResolvedValue([mockAsset]),
          },
        },
        {
          provide: getRepositoryToken(Liability),
          useValue: {
            find: jest.fn().mockResolvedValue([mockLiability]),
          },
        },
        {
          provide: getRepositoryToken(Transaction),
          useValue: {
            find: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: getRepositoryToken(NetWorthHistory),
          useValue: {
            find: jest.fn().mockResolvedValue([mockNetWorthHistory]),
            upsert: jest.fn().mockResolvedValue(undefined),
            findOneByOrFail: jest.fn().mockResolvedValue(mockNetWorthHistory),
            createQueryBuilder: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnThis(),
              andWhere: jest.fn().mockReturnThis(),
              orderBy: jest.fn().mockReturnThis(),
              getMany: jest.fn().mockResolvedValue([mockNetWorthHistory]),
            }),
          },
        },
        {
          provide: PositionService,
          useValue: {
            calculate: jest
              .fn()
              .mockReturnValue({ quantity: 1, avgCost: 50000 }),
          },
        },
        {
          provide: PricesService,
          useValue: {
            getFxRate: jest.fn().mockResolvedValue(35),
            quoteFor: jest.fn().mockResolvedValue({
              price: 60000,
              change24h: 2.5,
            }),
          },
        },
      ],
    }).compile();

    service = module.get<NetWorthService>(NetWorthService);
    pricesService = module.get<PricesService>(PricesService);
    historyRepo = module.get(getRepositoryToken(NetWorthHistory));
    assetRepo = module.get(getRepositoryToken(Asset));
    positionService = module.get(PositionService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getSummary', () => {
    it('should compute and return correct net worth details', async () => {
      const summary = await service.getSummary('user-1');
      expect(summary).toEqual({
        totalAssetsThb: 60000 * 35,
        totalLiabilitiesThb: 2000,
        netWorthThb: 60000 * 35 - 2000,
        todayPlThb: 60000 * 35 - (60000 * 35) / (1 + 2.5 / 100),
        totalCostThb: 50000 * 35,
        fx: 35,
      });
    });

    it('counts a short position cost with the same sign as its value', async () => {
      assetRepo.find.mockResolvedValue([{ ...mockAsset, direction: 'short' }]);
      positionService.calculate.mockReturnValue({
        quantity: 1,
        avgCost: 60000,
      });

      const summary = await service.getSummary('user-1');
      expect(summary.totalAssetsThb - summary.totalCostThb).toBeCloseTo(0);
      expect(summary.totalCostThb).toBe(-60000 * 35);
    });

    it('should reject when the FX rate is unavailable (no made-up rate)', async () => {
      jest
        .spyOn(pricesService, 'getFxRate')
        .mockRejectedValue(new Error('Yahoo down'));
      await expect(service.getSummary('user-1')).rejects.toThrow('Yahoo down');
    });
  });

  describe('getHistory', () => {
    it('should return net worth history items', async () => {
      const result = await service.getHistory('user-1', 30);
      expect(result).toEqual([mockNetWorthHistory]);
    });
  });

  describe('recordSnapshot', () => {
    it('should upsert today Bangkok row on (userId, date) and return the stored one', async () => {
      const stored = { ...mockNetWorthHistory, date: bangkokDateKey() };
      historyRepo.findOneByOrFail.mockResolvedValue(stored);

      const result = await service.recordSnapshot('user-1');
      expect(historyRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          date: bangkokDateKey(),
          totalAssetsThb: 60000 * 35,
          netWorthThb: 60000 * 35 - 2000,
          fxRate: 35,
        }),
        ['userId', 'date'],
      );
      expect(result).toBe(stored);
    });
  });
});

describe('bangkokDateKey', () => {
  it('returns the previous day before Bangkok midnight', () => {
    expect(bangkokDateKey(new Date('2026-10-12T16:59:59Z'))).toBe('2026-10-12');
  });

  it('rolls over to the next day at Bangkok midnight (UTC+7)', () => {
    expect(bangkokDateKey(new Date('2026-10-12T17:00:00Z'))).toBe('2026-10-13');
  });
});
