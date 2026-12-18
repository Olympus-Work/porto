import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  ParseUUIDPipe,
} from '@nestjs/common';
import { LiabilitiesService } from './liabilities.service';
import { CurrentUser } from '../auth/current-user.decorator';
import type { UserPayload } from '../auth/current-user.decorator';
import { AllowApiToken } from '../api-tokens/allow-api-token.decorator';
import {
  IsNotEmpty,
  IsNumber,
  Min,
  IsOptional,
  IsString,
  IsIn,
  IsDateString,
  Matches,
} from 'class-validator';

class CreateLiabilityDto {
  @IsNotEmpty({ message: 'ชื่อหนี้สินห้ามเป็นค่าว่าง' })
  name: string;

  @IsNumber({}, { message: 'ยอดหนี้สินต้องเป็นตัวเลข' })
  @Min(0, { message: 'ยอดหนี้สินต้องไม่ต่ำกว่า 0' })
  amount: number;

  @IsOptional()
  @IsIn(['THB', 'USD'], { message: 'ค่าเงินต้องเป็น THB หรือ USD' })
  currency?: string;
}

class UpdateLiabilityDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsNumber({}, { message: 'ยอดหนี้สินต้องเป็นตัวเลข' })
  @Min(0, { message: 'ยอดหนี้สินต้องไม่ต่ำกว่า 0' })
  amount?: number;

  @IsOptional()
  @IsIn(['THB', 'USD'], { message: 'ค่าเงินต้องเป็น THB หรือ USD' })
  currency?: string;
}

class AdjustLiabilityDto {
  @IsIn(['pay', 'add'], { message: 'ประเภทรายการไม่ถูกต้อง' })
  type: 'pay' | 'add';

  @IsNumber({}, { message: 'จำนวนเงินต้องเป็นตัวเลข' })
  @Min(0.00000001, { message: 'จำนวนเงินต้องมากกว่า 0' })
  amount: number;

  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'วันที่ต้องอยู่ในรูปแบบ YYYY-MM-DD',
  })
  // Strict also rejects dates that do not exist (2026-02-30), which Postgres 500s on.
  @IsDateString({ strict: true }, { message: 'วันที่ไม่ถูกต้อง' })
  date: string;
}

@Controller('liabilities')
export class LiabilitiesController {
  constructor(private liabilitiesService: LiabilitiesService) {}

  @AllowApiToken()
  @Get()
  async findAll(@CurrentUser() user: UserPayload) {
    return this.liabilitiesService.findAll(user.userId);
  }

  @AllowApiToken()
  @Get('transactions')
  async findTransactions(@CurrentUser() user: UserPayload) {
    return this.liabilitiesService.findTransactions(user.userId);
  }

  @Post(':id/transactions')
  async adjust(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AdjustLiabilityDto,
    @CurrentUser() user: UserPayload,
  ) {
    return this.liabilitiesService.adjust(
      id,
      user.userId,
      body.type,
      body.amount,
      body.date,
    );
  }

  @Post()
  async create(
    @Body() body: CreateLiabilityDto,
    @CurrentUser() user: UserPayload,
  ) {
    return this.liabilitiesService.create(
      user.userId,
      body.name,
      body.amount,
      body.currency,
    );
  }

  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateLiabilityDto,
    @CurrentUser() user: UserPayload,
  ) {
    return this.liabilitiesService.update(
      id,
      user.userId,
      body.name,
      body.amount,
      body.currency,
    );
  }

  @Delete(':id')
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: UserPayload,
  ) {
    await this.liabilitiesService.remove(id, user.userId);
    return { success: true };
  }
}
