import { Controller, Get, Post, Query } from '@nestjs/common';
import { NetWorthService } from './net-worth.service';
import { CurrentUser } from '../auth/current-user.decorator';
import type { UserPayload } from '../auth/current-user.decorator';
import { AllowApiToken } from '../api-tokens/allow-api-token.decorator';

@Controller('net-worth')
export class NetWorthController {
  constructor(private netWorthService: NetWorthService) {}

  @AllowApiToken()
  @Get('summary')
  async getSummary(@CurrentUser() user: UserPayload) {
    return this.netWorthService.getSummary(user.userId);
  }

  @AllowApiToken()
  @Get('history')
  async getHistory(
    @CurrentUser() user: UserPayload,
    @Query('days') days?: string,
  ) {
    const daysNum = days ? parseInt(days, 10) : undefined;
    return this.netWorthService.getHistory(user.userId, daysNum);
  }

  @Post('snapshot')
  async recordSnapshot(@CurrentUser() user: UserPayload) {
    return this.netWorthService.recordSnapshot(user.userId);
  }
}
