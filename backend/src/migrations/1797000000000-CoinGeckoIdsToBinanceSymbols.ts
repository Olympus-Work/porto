import { MigrationInterface, QueryRunner } from 'typeorm';

export class CoinGeckoIdsToBinanceSymbols1797000000000 implements MigrationInterface {
  name = 'CoinGeckoIdsToBinanceSymbols1797000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const cgToBinanceMap: Record<string, string> = {
      bitcoin: 'BTC',
      ethereum: 'ETH',
      solana: 'SOL',
      binancecoin: 'BNB',
      ripple: 'XRP',
      cardano: 'ADA',
      dogecoin: 'DOGE',
      polkadot: 'DOT',
      'matic-network': 'MATIC',
      'avalanche-2': 'AVAX',
      chainlink: 'LINK',
      uniswap: 'UNI',
      litecoin: 'LTC',
      near: 'NEAR',
      cosmos: 'ATOM',
      optimism: 'OP',
      arbitrum: 'ARB',
      sui: 'SUI',
      aptos: 'APT',
      pepe: 'PEPE',
      'shiba-inu': 'SHIB',
      'the-open-network': 'TON',
      tron: 'TRX',
      tether: 'USDT',
      'usd-coin': 'USDC',
    };

    for (const [cgId, sym] of Object.entries(cgToBinanceMap)) {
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
