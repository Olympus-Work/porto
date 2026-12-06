import { Module } from '@nestjs/common';
import { AssetsModule } from '../assets/assets.module';
import { NetWorthModule } from '../net-worth/net-worth.module';
import { TransactionsModule } from '../transactions/transactions.module';
import { LiabilitiesModule } from '../liabilities/liabilities.module';
import { PricesModule } from '../prices/prices.module';
import { McpController } from './mcp.controller';
import { McpToolsService } from './mcp-tools.service';

@Module({
  imports: [
    AssetsModule,
    NetWorthModule,
    TransactionsModule,
    LiabilitiesModule,
    PricesModule,
  ],
  controllers: [McpController],
  providers: [McpToolsService],
})
export class McpModule {}
