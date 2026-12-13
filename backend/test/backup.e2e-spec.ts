import { Test, TestingModule } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';
import { Transaction } from './../src/transactions/entities/transaction.entity';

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

const TX_COUNT = 3000;
const PASSWORD = 'backup-pass-123';

// POST /api/backup/import sends the whole encrypted backup as base64 inside
// JSON. Express's 100kb body default 413'd real backups; configureApp now
// raises it to 20mb. One user, one app. Transactions are inserted through the
// DataSource because 3000 POSTs would trip the global 100/min throttle.
// Register is throttled to 3/min — this file registers exactly 1 user.
describe('Backup import body limit (e2e)', () => {
  let app: NestExpressApplication;
  let server: App;
  let jwt: string;
  let backupData: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();
    server = app.getHttpServer();

    const run = randomUUID().slice(0, 8);
    const res = await request(server)
      .post('/api/auth/register')
      .send({
        email: `backup-${run}@e2e.test`,
        name: 'Iris',
        pass: 'iris-password-1',
      })
      .expect(201);
    jwt = (res.body as AuthResponse).token;

    const portfolio = await request(server)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ name: 'Main' })
      .expect(201);
    const portfolioId = (portfolio.body as PortfolioBody).id;

    const asset = await request(server)
      .post('/api/assets')
      .set('Authorization', `Bearer ${jwt}`)
      .send({
        portfolioId,
        type: 'deposit',
        symbol: 'CASH',
        name: 'Cash',
        currency: 'THB',
      })
      .expect(201);
    const assetId = (asset.body as AssetBody).id;

    const ds = app.get(DataSource);
    await ds.getRepository(Transaction).insert(
      Array.from({ length: TX_COUNT }, () => ({
        assetId,
        side: 'buy',
        quantity: 1,
        price: 1,
        fee: 0,
        date: '2026-01-01',
      })),
    );

    const exp = await request(server)
      .post('/api/backup/export')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ password: PASSWORD })
      .expect(201);
    backupData = (exp.body as { data: string }).data;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('exports a payload bigger than the old 100kb limit', () => {
    expect(backupData.length).toBeGreaterThan(200_000);
  });

  it('imports that payload without 413', async () => {
    const res = await request(server)
      .post('/api/backup/import')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ password: PASSWORD, data: backupData })
      .expect(201);
    expect(res.body).toEqual({ success: true });
  });

  it('keeps every transaction through the round trip', async () => {
    const res = await request(server)
      .get('/api/transactions')
      .set('Authorization', `Bearer ${jwt}`)
      .expect(200);
    expect(res.body).toHaveLength(TX_COUNT);
  });

  it('rejects an import with the wrong password', async () => {
    await request(server)
      .post('/api/backup/import')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ password: 'wrong-password-1', data: backupData })
      .expect(400);
  });

  it('keeps the 100kb limit on every other route', async () => {
    await request(server)
      .post('/api/auth/login')
      .send({ email: 'x@e2e.test', pass: 'x'.repeat(200_000) })
      .expect(413);
  });

  it('rejects a transaction date that is not zero-padded', async () => {
    const assets = await request(server)
      .get('/api/assets')
      .set('Authorization', `Bearer ${jwt}`)
      .expect(200);
    const assetId = (assets.body as AssetBody[])[0].id;
    await request(server)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ assetId, side: 'deposit', quantity: 1, date: '2026-1-5' })
      .expect(400);
    await request(server)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ assetId, side: 'deposit', quantity: 1, date: '2026-01-05' })
      .expect(201);
  });
});
