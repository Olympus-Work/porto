import {
  Controller,
  Get,
  Query,
  Param,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { PricesService } from './prices.service';
import { AllowApiToken } from '../api-tokens/allow-api-token.decorator';

// Ticker symbols only — blocks query-param injection into upstream price APIs
const SYMBOL_RE = /^[A-Za-z0-9.\-^=]{1,15}$/;

function assertValidSymbol(value: string, label: string): void {
  if (!SYMBOL_RE.test(value)) {
    throw new HttpException(`Invalid ${label}`, HttpStatus.BAD_REQUEST);
  }
}

@Controller('prices')
export class PricesController {
  constructor(private pricesService: PricesService) {}

  @AllowApiToken()
  @Get('crypto')
  // Answers in usd, plus thb when an FX rate is available; an old
  // `vs_currencies` param is ignored.
  async getCrypto(@Query('ids') ids: string) {
    if (!ids) {
      throw new HttpException('Missing ids parameter', HttpStatus.BAD_REQUEST);
    }
    const idsList = ids.split(',');
    idsList.forEach((id) => assertValidSymbol(id, 'crypto id'));
    return this.pricesService.getCryptoPrices(idsList);
  }

  @AllowApiToken()
  @Get('crypto/:coinId/history')
  async getCryptoHistory(
    @Param('coinId') coinId: string,
    @Query('days') days: string,
    @Query('currency') currency?: string,
  ) {
    assertValidSymbol(coinId, 'coin id');
    const daysNum = days ? parseInt(days, 10) : 30;
    if (!Number.isFinite(daysNum) || daysNum < 1 || daysNum > 3650) {
      throw new HttpException('Invalid days', HttpStatus.BAD_REQUEST);
    }
    const ccy = currency ?? 'THB';
    if (ccy !== 'THB' && ccy !== 'USD') {
      throw new HttpException('Invalid currency', HttpStatus.BAD_REQUEST);
    }
    return this.pricesService.getCryptoHistory(coinId, daysNum, ccy);
  }

  @AllowApiToken()
  @Get('stock/:symbol')
  async getStock(@Param('symbol') symbol: string) {
    assertValidSymbol(symbol, 'symbol');
    return this.pricesService.getStockPrice(symbol);
  }

  @AllowApiToken()
  @Get('stock/:symbol/history')
  async getStockHistory(
    @Param('symbol') symbol: string,
    @Query('range') range: string,
  ) {
    assertValidSymbol(symbol, 'symbol');
    const r = range || '3M';
    assertValidSymbol(r, 'range');
    return this.pricesService.getStockHistory(symbol, r);
  }

  @AllowApiToken()
  @Get('fx')
  async getFx() {
    const rate = await this.pricesService.getFxRate();
    return { rate };
  }
}
