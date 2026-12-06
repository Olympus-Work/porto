import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { IS_PUBLIC_KEY } from './public.decorator';
import { UserPayload } from './current-user.decorator';
import { ALLOW_API_TOKEN_KEY } from '../api-tokens/allow-api-token.decorator';
import { ApiTokensService, isApiToken } from '../api-tokens/api-tokens.service';

/** Claims signed by AuthService.generateAuthResponse(). */
interface JwtPayload {
  sub: string;
  email: string;
  name: string;
  isDemo: boolean;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private jwtService: JwtService,
    private reflector: Reflector,
    private apiTokens: ApiTokensService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const token = this.extractTokenFromHeader(request);
    if (!token) {
      throw new UnauthorizedException('Missing token');
    }

    // Read-only API tokens: denied unless the route opts in.
    if (isApiToken(token)) {
      const allowed = this.reflector.getAllAndOverride<boolean>(
        ALLOW_API_TOKEN_KEY,
        [context.getHandler(), context.getClass()],
      );
      if (!allowed) {
        throw new ForbiddenException('API tokens cannot access this route');
      }
      const user = await this.apiTokens.authenticate(token);
      if (!user) {
        throw new UnauthorizedException('Invalid API token');
      }
      request['user'] = user;
      return true;
    }

    try {
      const payload = await this.jwtService.verifyAsync<JwtPayload>(token);
      // Attach user to request
      const user: UserPayload = {
        userId: payload.sub,
        email: payload.email,
        name: payload.name,
        isDemo: payload.isDemo,
      };
      request['user'] = user;
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
    return true;
  }

  private extractTokenFromHeader(request: Request): string | undefined {
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    return type === 'Bearer' ? token : undefined;
  }
}
