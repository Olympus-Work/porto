import { Test, TestingModule } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';

interface AuthResponse {
  token: string;
  user: { id: string; email: string; name: string; isDemo: boolean };
}
interface PortfolioBody {
  id: string;
  name: string;
}
interface AssetBody {
  id: string;
}
interface ApiTokenBody {
  id: string;
  name: string;
  token: string;
}

// ---- savings rows (shape from src/net-worth/savings-rate.ts) ----
interface SavingsRow {
  period: string; // '2026-03' | '2026-Q1' | '2026'
  start: string;
  end: string;
  inflowThb: number;
  outflowThb: number;
  netSavingsThb: number;
  netSavingsUsd: number;
  startValueThb: number | null;
  startValueDate: string | null;
  pctOfStart: number | null;
  isPartial: boolean;
}

// GET /api/net-worth/savings?period=month|quarter|year.
// One app for the whole file (in-memory throttler; register is 3/min — this
// file registers exactly 2 users). Gina owns a THB deposit asset with a
// 1000 deposit in 2026-01 and a 300 withdraw in 2026-02; Hank owns nothing,
// for isolation. The deposit asset prices at 1 with no external price call,
// and the savings math needs no live prices either, so nothing here depends
// on Yahoo/Binance being reachable for its assertions.
describe('Savings rate endpoint (e2e)', () => {
  let app: NestExpressApplication;
  let server: App;

  const run = randomUUID().slice(0, 8);
  const gina = {
    email: `gina-${run}@e2e.test`,
    name: 'Gina',
    pass: 'gina-password-1',
  };
  const hank = {
    email: `hank-${run}@e2e.test`,
    name: 'Hank',
    pass: 'hank-password-1',
  };
  let ginaJwt: string;
  let hankJwt: string;

  const getSavings = (auth: string, query = ''): request.Test =>
    request(server)
      .get(`/api/net-worth/savings${query}`)
      .set('Authorization', auth);

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();
    server = app.getHttpServer();

    const resGina = await request(server)
      .post('/api/auth/register')
      .send(gina)
      .expect(201);
    ginaJwt = (resGina.body as AuthResponse).token;

    const resHank = await request(server)
      .post('/api/auth/register')
      .send(hank)
      .expect(201);
    hankJwt = (resHank.body as AuthResponse).token;

    const portfolio = await request(server)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${ginaJwt}`)
      .send({ name: 'Main' })
      .expect(201);
    const portfolioId = (portfolio.body as PortfolioBody).id;

    const asset = await request(server)
      .post('/api/assets')
      .set('Authorization', `Bearer ${ginaJwt}`)
      .send({
        portfolioId,
        type: 'deposit',
        symbol: 'CASH',
        name: 'Cash',
        currency: 'THB',
      })
      .expect(201);
    const assetId = (asset.body as AssetBody).id;

    await request(server)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${ginaJwt}`)
      .send({
        assetId,
        side: 'deposit',
        quantity: 1000,
        price: 1,
        fee: 0,
        date: '2026-01-10',
      })
      .expect(201);

    // Valid because the 1000 deposit above came first.
    await request(server)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${ginaJwt}`)
      .send({
        assetId,
        side: 'withdraw',
        quantity: 300,
        price: 1,
        fee: 0,
        date: '2026-02-15',
      })
      .expect(201);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('rejects an unauthenticated GET with 401', async () => {
    await request(server).get('/api/net-worth/savings').expect(401);
  });

  it('returns monthly rows from the first transaction to the current month', async () => {
    const res = await getSavings(`Bearer ${ginaJwt}`, '?period=month').expect(
      200,
    );
    const rows = res.body as SavingsRow[];
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.length).toBeGreaterThan(0);

    // Earliest transaction month first; a fresh user has no snapshot, so the
    // start-value fields are null.
    expect(rows[0]).toMatchObject({
      period: '2026-01',
      inflowThb: 1000,
      outflowThb: 0,
      netSavingsThb: 1000,
      startValueThb: null,
      pctOfStart: null,
    });

    // Withdraw month: net savings = −300.
    const feb = rows.find((r) => r.period === '2026-02');
    expect(feb).toBeDefined();
    expect(feb?.netSavingsThb).toBe(-300);

    // Oldest-first with no duplicates (period keys are zero-padded, so
    // lexical order is chronological order).
    const periods = rows.map((r) => r.period);
    expect(new Set(periods).size).toBe(periods.length);
    expect([...periods].sort()).toEqual(periods);

    // Only the period containing today (Asia/Bangkok) is partial.
    expect(rows[rows.length - 1].isPartial).toBe(true);
    for (const row of rows.slice(0, -1)) {
      expect(row.isPartial).toBe(false);
    }
  });

  it('aggregates months into quarters', async () => {
    const res = await getSavings(`Bearer ${ginaJwt}`, '?period=quarter').expect(
      200,
    );
    const rows = res.body as SavingsRow[];
    expect(rows[0]).toMatchObject({
      period: '2026-Q1',
      netSavingsThb: 700, // +1000 Jan, −300 Feb
    });
  });

  it('aggregates quarters into years', async () => {
    const res = await getSavings(`Bearer ${ginaJwt}`, '?period=year').expect(
      200,
    );
    const rows = res.body as SavingsRow[];
    expect(rows[0]).toMatchObject({
      period: '2026',
      netSavingsThb: 700,
    });
  });

  it('defaults to month when period is omitted', async () => {
    const res = await getSavings(`Bearer ${ginaJwt}`).expect(200);
    const rows = res.body as SavingsRow[];
    expect(rows[0].period).toBe('2026-01');
  });

  it('rejects an unknown period with 400', async () => {
    await getSavings(`Bearer ${ginaJwt}`, '?period=week').expect(400);
  });

  it("shows nothing of gina's data to hank", async () => {
    const res = await getSavings(`Bearer ${hankJwt}`, '?period=month').expect(
      200,
    );
    expect(res.body).toEqual([]);
  });

  it('also accepts a read-only API token', async () => {
    const tokenRes = await request(server)
      .post('/api/api-tokens')
      .set('Authorization', `Bearer ${ginaJwt}`)
      .send({ name: 'savings-e2e' })
      .expect(201);
    const apiToken = (tokenRes.body as ApiTokenBody).token;

    const res = await getSavings(`Bearer ${apiToken}`, '?period=month').expect(
      200,
    );
    const rows = res.body as SavingsRow[];
    expect(rows[0].netSavingsThb).toBe(1000);
  });
});
