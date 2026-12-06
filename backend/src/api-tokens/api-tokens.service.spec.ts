import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  ForbiddenException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import {
  ApiTokensService,
  hashApiToken,
  isApiToken,
  MAX_TOKENS_PER_USER,
} from './api-tokens.service';
import { ApiToken } from './entities/api-token.entity';
import { UserPayload } from '../auth/current-user.decorator';

const mockUser: UserPayload = {
  userId: 'user-1',
  email: 'a@b.c',
  name: 'A',
  isDemo: false,
};

function mockRow(overrides: Partial<ApiToken> = {}): ApiToken {
  return {
    id: 'tok-1',
    userId: 'user-1',
    name: 'Hermes',
    tokenHash: 'hash-abc',
    prefix: 'porto_abcdef',
    scope: 'read',
    lastUsedAt: null,
    createdAt: new Date(),
    user: {
      id: 'user-1',
      email: 'a@b.c',
      name: 'A',
      isDemo: false,
    } as ApiToken['user'],
    ...overrides,
  };
}

describe('ApiTokensService', () => {
  let service: ApiTokensService;
  let repo: Repository<ApiToken>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ApiTokensService,
        {
          provide: getRepositoryToken(ApiToken),
          useValue: {
            find: jest.fn().mockResolvedValue([]),
            count: jest.fn().mockResolvedValue(0),
            create: jest.fn().mockImplementation((arg) => arg),
            save: jest.fn().mockImplementation((arg) =>
              Promise.resolve({
                ...arg,
                id: 'tok-1',
                createdAt: new Date(),
              }),
            ),
            delete: jest.fn().mockResolvedValue({ affected: 1 }),
            findOne: jest.fn().mockResolvedValue(null),
            update: jest.fn().mockResolvedValue({ affected: 1 }),
          },
        },
      ],
    }).compile();

    service = module.get<ApiTokensService>(ApiTokensService);
    repo = module.get<Repository<ApiToken>>(getRepositoryToken(ApiToken));
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it('should return a plaintext token starting with porto_ and longer than 40 chars', async () => {
      const result = await service.create(mockUser, 'Hermes');
      expect(result.token.startsWith('porto_')).toBe(true);
      expect(result.token.length).toBeGreaterThan(40);
    });

    it('should store the hash (never the plaintext) plus prefix, scope and trimmed name', async () => {
      const result = await service.create(mockUser, '  Hermes  ');
      const saved = repo.save as jest.Mock;
      const stored = saved.mock.calls[0][0] as ApiToken;

      expect(stored.tokenHash).toBe(hashApiToken(result.token));
      expect(stored.tokenHash).not.toBe(result.token);
      expect(stored.prefix).toBe(result.token.slice(0, 12));
      expect(stored.scope).toBe('read');
      expect(stored.name).toBe('Hermes');
    });

    it('should produce a different token on each call', async () => {
      const first = await service.create(mockUser, 'one');
      const second = await service.create(mockUser, 'two');
      expect(first.token).not.toBe(second.token);
    });

    it('should throw ForbiddenException for demo users without saving', async () => {
      const demoUser: UserPayload = { ...mockUser, isDemo: true };
      await expect(service.create(demoUser, 'Hermes')).rejects.toThrow(
        ForbiddenException,
      );
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when the per-user limit is reached', async () => {
      (repo.count as jest.Mock).mockResolvedValue(MAX_TOKENS_PER_USER);
      await expect(service.create(mockUser, 'Hermes')).rejects.toThrow(
        BadRequestException,
      );
      expect(repo.save).not.toHaveBeenCalled();
    });
  });

  describe('list', () => {
    it('should query by userId and strip tokenHash from the views', async () => {
      (repo.find as jest.Mock).mockResolvedValue([mockRow()]);
      const result = await service.list('user-1');
      expect(repo.find).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        order: { createdAt: 'DESC' },
      });
      expect(result).toHaveLength(1);
      expect(result[0]).not.toHaveProperty('tokenHash');
      expect(result[0]).toMatchObject({ id: 'tok-1', name: 'Hermes' });
    });
  });

  describe('revoke', () => {
    it('should delete by id scoped to the user', async () => {
      await service.revoke('user-1', 'tok-1');
      expect(repo.delete).toHaveBeenCalledWith({
        id: 'tok-1',
        userId: 'user-1',
      });
    });

    it('should throw NotFoundException when nothing was deleted', async () => {
      (repo.delete as jest.Mock).mockResolvedValue({ affected: 0 });
      await expect(service.revoke('user-1', 'missing-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('authenticate', () => {
    const token = 'porto_' + 'a'.repeat(43);

    it('should look the token up by its hash', async () => {
      await service.authenticate(token);
      expect(repo.findOne).toHaveBeenCalledWith({
        where: { tokenHash: hashApiToken(token) },
        relations: { user: true },
      });
    });

    it('should return null for an unknown token', async () => {
      (repo.findOne as jest.Mock).mockResolvedValue(null);
      await expect(service.authenticate(token)).resolves.toBeNull();
    });

    it('should return the user payload when the token is found', async () => {
      (repo.findOne as jest.Mock).mockResolvedValue(mockRow());
      const result = await service.authenticate(token);
      expect(result).toEqual({
        userId: 'user-1',
        email: 'a@b.c',
        name: 'A',
        isDemo: false,
      });
    });

    it('should stamp lastUsedAt when it is null', async () => {
      (repo.findOne as jest.Mock).mockResolvedValue(
        mockRow({ lastUsedAt: null }),
      );
      await service.authenticate(token);
      expect(repo.update).toHaveBeenCalledWith(
        { id: 'tok-1' },
        { lastUsedAt: expect.any(Date) },
      );
    });

    it('should skip the stamp when lastUsedAt is just now', async () => {
      (repo.findOne as jest.Mock).mockResolvedValue(
        mockRow({ lastUsedAt: new Date() }),
      );
      await service.authenticate(token);
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('should stamp again when lastUsedAt is older than the resolution window', async () => {
      (repo.findOne as jest.Mock).mockResolvedValue(
        mockRow({ lastUsedAt: new Date(Date.now() - 2 * 60_000) }),
      );
      await service.authenticate(token);
      expect(repo.update).toHaveBeenCalledWith(
        { id: 'tok-1' },
        { lastUsedAt: expect.any(Date) },
      );
    });

    it('should still resolve the user when the usage stamp fails', async () => {
      (repo.findOne as jest.Mock).mockResolvedValue(mockRow());
      (repo.update as jest.Mock).mockRejectedValue(new Error('db down'));
      const result = await service.authenticate(token);
      expect(result).toEqual({
        userId: 'user-1',
        email: 'a@b.c',
        name: 'A',
        isDemo: false,
      });
      // flush the floating update promise so nothing rejects unhandled
      await new Promise((r) => setImmediate(r));
    });
  });

  describe('isApiToken', () => {
    it('should accept the porto_ prefix and reject JWTs', () => {
      expect(isApiToken('porto_abc')).toBe(true);
      expect(isApiToken('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9')).toBe(false);
    });
  });
});
