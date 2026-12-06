import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { JwtAuthGuard } from './jwt-auth.guard';
import { IS_PUBLIC_KEY } from './public.decorator';
import { ALLOW_API_TOKEN_KEY } from '../api-tokens/allow-api-token.decorator';
import { ApiTokensService } from '../api-tokens/api-tokens.service';
import { UserPayload } from './current-user.decorator';

interface FakeRequest {
  headers: { authorization?: string };
  user?: UserPayload;
}

function ctx(authorization?: string): {
  context: ExecutionContext;
  req: FakeRequest;
} {
  const req: FakeRequest = { headers: authorization ? { authorization } : {} };
  const handler = function handler() {};
  class TestController {}
  const context = {
    getHandler: () => handler,
    getClass: () => TestController,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  return { context, req };
}

describe('JwtAuthGuard', () => {
  let guard: JwtAuthGuard;
  let jwtService: { verifyAsync: jest.Mock };
  let apiTokens: { authenticate: jest.Mock };
  let meta: Record<string, unknown>;

  beforeEach(() => {
    meta = {};
    jwtService = { verifyAsync: jest.fn() };
    apiTokens = { authenticate: jest.fn() };
    const reflector = {
      getAllAndOverride: jest.fn((key: string) => meta[key]),
    };
    guard = new JwtAuthGuard(
      jwtService as unknown as JwtService,
      reflector as unknown as Reflector,
      apiTokens as unknown as ApiTokensService,
    );
  });

  it('should allow public routes without checking a token', async () => {
    meta[IS_PUBLIC_KEY] = true;
    const { context } = ctx();
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(jwtService.verifyAsync).not.toHaveBeenCalled();
    expect(apiTokens.authenticate).not.toHaveBeenCalled();
  });

  it('should throw UnauthorizedException when there is no Authorization header', async () => {
    const { context } = ctx();
    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('should accept a valid JWT and attach the user to the request', async () => {
    jwtService.verifyAsync.mockResolvedValue({
      sub: 'u1',
      email: 'a@b.c',
      name: 'A',
      isDemo: false,
    });
    const { context, req } = ctx('Bearer jwt-token');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.user).toEqual({
      userId: 'u1',
      email: 'a@b.c',
      name: 'A',
      isDemo: false,
    });
  });

  it('should throw UnauthorizedException when the JWT is invalid', async () => {
    jwtService.verifyAsync.mockRejectedValue(new Error('bad signature'));
    const { context } = ctx('Bearer jwt-token');
    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('should reject API tokens on routes that do not opt in', async () => {
    const { context } = ctx('Bearer porto_abc123');
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
    expect(apiTokens.authenticate).not.toHaveBeenCalled();
  });

  it('should accept a valid API token on an opted-in route without touching JWT', async () => {
    meta[ALLOW_API_TOKEN_KEY] = true;
    const user: UserPayload = {
      userId: 'u2',
      email: 'api@b.c',
      name: 'Bot',
      isDemo: false,
    };
    apiTokens.authenticate.mockResolvedValue(user);
    const { context, req } = ctx('Bearer porto_abc123');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.user).toEqual(user);
    expect(jwtService.verifyAsync).not.toHaveBeenCalled();
  });

  it('should throw UnauthorizedException when the API token is unknown', async () => {
    meta[ALLOW_API_TOKEN_KEY] = true;
    apiTokens.authenticate.mockResolvedValue(null);
    const { context } = ctx('Bearer porto_abc123');
    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('should throw UnauthorizedException for a non-Bearer scheme', async () => {
    const { context } = ctx('Basic porto_abc123');
    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(apiTokens.authenticate).not.toHaveBeenCalled();
  });
});
