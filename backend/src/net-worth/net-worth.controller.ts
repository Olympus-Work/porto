import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Query,
} from '@nestjs/common';
import { NetWorthService } from './net-worth.service';
import { CurrentUser } from '../auth/current-user.decorator';
import type { UserPayload } from '../auth/current-user.decorator';
import { AllowApiToken } from '../api-tokens/allow-api-token.decorator';
import { SAVINGS_PERIODS, SavingsPeriod } from './savings-rate';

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

  /** ?period=month|quarter|year (default month). */
  @AllowApiToken()
  @Get('savings')
  async getSavingsRate(
    @CurrentUser() user: UserPayload,
    @Query('period') period?: string,
  ) {
    const p = (period ?? 'month') as SavingsPeriod;
    if (!SAVINGS_PERIODS.includes(p)) {
      throw new BadRequestException(
        'period must be one of: month, quarter, year',
      );
    }
    return this.netWorthService.getSavingsRate(user.userId, p);
  }

  @Post('snapshot')
  async recordSnapshot(@CurrentUser() user: UserPayload) {
    return this.netWorthService.recordSnapshot(user.userId);
  }
}
