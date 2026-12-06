import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createHash, randomBytes } from 'node:crypto';
import { ApiToken } from './entities/api-token.entity';
import { UserPayload } from '../auth/current-user.decorator';

export const API_TOKEN_PREFIX = 'porto_';
export const MAX_TOKENS_PER_USER = 10;
/** Skip the lastUsedAt write when the stored value is newer than this. */
const LAST_USED_RESOLUTION_MS = 60_000;

export interface ApiTokenView {
  id: string;
  name: string;
  prefix: string;
  scope: string;
  lastUsedAt: Date | null;
  createdAt: Date;
}

export function hashApiToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function isApiToken(token: string): boolean {
  return token.startsWith(API_TOKEN_PREFIX);
}

@Injectable()
export class ApiTokensService {
  constructor(
    @InjectRepository(ApiToken)
    private readonly repo: Repository<ApiToken>,
  ) {}

  async list(userId: string): Promise<ApiTokenView[]> {
    const rows = await this.repo.find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
    return rows.map((r) => this.toView(r));
  }

  /** Creates a token and returns its plaintext. This is the only time it is available. */
  async create(
    user: UserPayload,
    name: string,
  ): Promise<ApiTokenView & { token: string }> {
    if (user.isDemo) {
      throw new ForbiddenException('Demo accounts cannot create API tokens');
    }
    const count = await this.repo.count({ where: { userId: user.userId } });
    if (count >= MAX_TOKENS_PER_USER) {
      throw new BadRequestException(
        `At most ${MAX_TOKENS_PER_USER} API tokens per account`,
      );
    }
    const token = API_TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const row = await this.repo.save(
      this.repo.create({
        userId: user.userId,
        name: name.trim(),
        tokenHash: hashApiToken(token),
        prefix: token.slice(0, API_TOKEN_PREFIX.length + 6),
        scope: 'read',
        lastUsedAt: null,
      }),
    );
    return { ...this.toView(row), token };
  }

  async revoke(userId: string, id: string): Promise<void> {
    const res = await this.repo.delete({ id, userId });
    if (!res.affected) {
      throw new NotFoundException('API token not found');
    }
  }

  /**
   * Resolves a plaintext token to its owner, or null when it is unknown.
   * Records usage at most once per minute per token.
   */
  async authenticate(token: string): Promise<UserPayload | null> {
    const row = await this.repo.findOne({
      where: { tokenHash: hashApiToken(token) },
      relations: { user: true },
    });
    if (!row || !row.user) {
      return null;
    }
    const now = Date.now();
    if (
      !row.lastUsedAt ||
      now - row.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS
    ) {
      // Best effort: a failed usage stamp must not fail the request.
      this.repo
        .update({ id: row.id }, { lastUsedAt: new Date(now) })
        .catch(() => undefined);
    }
    return {
      userId: row.user.id,
      email: row.user.email,
      name: row.user.name,
      isDemo: row.user.isDemo,
    };
  }

  private toView(r: ApiToken): ApiTokenView {
    return {
      id: r.id,
      name: r.name,
      prefix: r.prefix,
      scope: r.scope,
      lastUsedAt: r.lastUsedAt,
      createdAt: r.createdAt,
    };
  }
}
