import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  ParseUUIDPipe,
} from '@nestjs/common';
import { TransactionsService } from './transactions.service';
import { CurrentUser } from '../auth/current-user.decorator';
import type { UserPayload } from '../auth/current-user.decorator';
import { AllowApiToken } from '../api-tokens/allow-api-token.decorator';
import {
  IsEnum,
  IsOptional,
  IsNumber,
  Min,
  IsUUID,
  Matches,
  IsDateString,
  ValidateIf,
} from 'class-validator';

class CreateTransactionDto {
  @IsUUID(4, { message: 'assetId ต้องเป็น UUID ที่ถูกต้อง' })
  assetId: string;

  @IsEnum(['buy', 'sell', 'deposit', 'withdraw'], {
    message: 'ประเภทรายการไม่ถูกต้อง',
  })
  side: 'buy' | 'sell' | 'deposit' | 'withdraw';

  @IsNumber({}, { message: 'จำนวนต้องเป็นตัวเลข' })
  @Min(0.00000001, { message: 'จำนวนต้องมากกว่า 0' })
  quantity: number;

  @IsOptional()
  @IsNumber({}, { message: 'ราคาต้องเป็นตัวเลข' })
  @Min(0, { message: 'ราคาต้องไม่ต่ำกว่า 0' })
  price?: number;

  @IsOptional()
  @IsNumber({}, { message: 'ค่าธรรมเนียมต้องเป็นตัวเลข' })
  @Min(0, { message: 'ค่าธรรมเนียมต้องไม่ต่ำกว่า 0' })
  fee?: number;

  // Empty or missing means today (create) or unchanged (update).
  @ValidateIf((o: { date?: string }) => !!o.date)
  // Zero-padded: the oversell check orders trades by comparing dates as text.
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'วันที่ต้องอยู่ในรูปแบบ YYYY-MM-DD',
  })
  // Strict also rejects dates that do not exist (2026-02-30), which Postgres 500s on.
  @IsDateString({ strict: true }, { message: 'วันที่ไม่ถูกต้อง' })
  date?: string;
}

@Controller('transactions')
export class TransactionsController {
  constructor(private transactionsService: TransactionsService) {}

  @AllowApiToken()
  @Get()
  async findAll(@CurrentUser() user: UserPayload) {
    return this.transactionsService.findAll(user.userId);
  }

  @Post()
  async create(
    @Body() body: CreateTransactionDto,
    @CurrentUser() user: UserPayload,
  ) {
    return this.transactionsService.create(
      user.userId,
      body.assetId,
      body.side,
      body.quantity,
      body.price || 0,
      body.fee || 0,
      body.date || '',
    );
  }

  @Put(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateTransactionDto,
    @CurrentUser() user: UserPayload,
  ) {
    return this.transactionsService.update(
      id,
      user.userId,
      body.assetId,
      body.side,
      body.quantity,
      body.price || 0,
      body.fee || 0,
      body.date || '',
    );
  }

  @Delete(':id')
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: UserPayload,
  ) {
    await this.transactionsService.remove(id, user.userId);
    return { success: true };
  }
}
