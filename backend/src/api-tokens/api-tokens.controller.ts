import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { ApiTokensService } from './api-tokens.service';
import { CurrentUser } from '../auth/current-user.decorator';
import type { UserPayload } from '../auth/current-user.decorator';

export class CreateApiTokenDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  name: string;
}

/** Token management. Session JWT only: no @AllowApiToken here, on purpose. */
@Controller('api-tokens')
export class ApiTokensController {
  constructor(private readonly apiTokens: ApiTokensService) {}

  @Get()
  list(@CurrentUser() user: UserPayload) {
    return this.apiTokens.list(user.userId);
  }

  @Post()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  create(@CurrentUser() user: UserPayload, @Body() dto: CreateApiTokenDto) {
    return this.apiTokens.create(user, dto.name);
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(
    @CurrentUser() user: UserPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.apiTokens.revoke(user.userId, id);
  }
}
