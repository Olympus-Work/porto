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
import { PortfoliosService } from './portfolios.service';
import { CurrentUser } from '../auth/current-user.decorator';
import type { UserPayload } from '../auth/current-user.decorator';
import { AllowApiToken } from '../api-tokens/allow-api-token.decorator';
import {
  IsNotEmpty,
  IsOptional,
  IsInt,
  Min,
  Max,
  IsArray,
  IsUUID,
} from 'class-validator';

class CreatePortfolioDto {
  @IsNotEmpty({ message: 'ชื่อพอร์ตห้ามเป็นค่าว่าง' })
  name: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(5)
  color?: number;
}

class UpdatePortfolioDto {
  @IsNotEmpty({ message: 'ชื่อพอร์ตห้ามเป็นค่าว่าง' })
  name: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(5)
  color?: number;
}

class ReorderPortfolioDto {
  @IsArray()
  @IsUUID(4, { each: true })
  orderedIds: string[];
}

@Controller('portfolios')
export class PortfoliosController {
  constructor(private portfoliosService: PortfoliosService) {}

  @AllowApiToken()
  @Get()
  async findAll(@CurrentUser() user: UserPayload) {
    return this.portfoliosService.findAll(user.userId);
  }

  @AllowApiToken()
  @Get(':id')
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: UserPayload,
  ) {
    return this.portfoliosService.findOne(id, user.userId);
  }

  @Post()
  async create(
    @Body() body: CreatePortfolioDto,
    @CurrentUser() user: UserPayload,
  ) {
    return this.portfoliosService.create(user.userId, body.name, body.color);
  }

  @Patch('reorder')
  async reorder(
    @Body() body: ReorderPortfolioDto,
    @CurrentUser() user: UserPayload,
  ) {
    await this.portfoliosService.reorder(user.userId, body.orderedIds);
    return { success: true };
  }

  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdatePortfolioDto,
    @CurrentUser() user: UserPayload,
  ) {
    return this.portfoliosService.update(
      id,
      user.userId,
      body.name,
      body.color,
    );
  }

  @Delete(':id')
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: UserPayload,
  ) {
    await this.portfoliosService.remove(id, user.userId);
    return { success: true };
  }
}
