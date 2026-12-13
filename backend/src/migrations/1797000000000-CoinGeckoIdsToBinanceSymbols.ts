import { MigrationInterface, QueryRunner } from 'typeorm';
import { COINGECKO_TO_BINANCE } from '../assets/coingecko-symbols';

export class CoinGeckoIdsToBinanceSymbols1797000000000 implements MigrationInterface {
  name = 'CoinGeckoIdsToBinanceSymbols1797000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [cgId, sym] of Object.entries(COINGECKO_TO_BINANCE)) {
      await queryRunner.query(
        `UPDATE "assets" SET "symbol" = $1 WHERE "type" = 'crypto' AND "symbol" = $2`,
        [sym, cgId],
      );
    }
  }

  public async down(): Promise<void> {
    // The old CoinGecko ids are not restored — they no longer resolve
    // against the current (Binance) price source.
  }
}
