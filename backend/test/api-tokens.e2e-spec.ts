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
interface UserBody {
  userId: string;
  email: string;
  name: string;
  isDemo: boolean;
}
interface ApiTokenRow {
  id: string;
  name: string;
  prefix: string;
  scope: string;
  lastUsedAt: string | null;
  createdAt: string;
}
interface CreatedApiToken extends ApiTokenRow {
  token: string;
}

// Read-only API tokens end to end: issuing, listing, use on opted-in read
// routes, refusal on writes and on token management itself, revocation, and
// per-user isolation. Same boot style as app.e2e-spec.ts: one app for the
// whole file (the throttler keeps counters in memory — this file registers
// exactly 2 users against the 3/min register limit).
describe('API tokens (e2e)', () => {
  let app: NestExpressApplication;
  let server: App;

  const run = randomUUID().slice(0, 8);
  const carol = {
    email: `carol-${run}@e2e.test`,
    name: 'Carol',
    pass: 'carol-password',
  };
  const dave = {
    email: `dave-${run}@e2e.test`,
    name: 'Dave',
    pass: 'dave-password',
  };
  let jwt: string;
  let daveJwt: string;
  let apiToken: string;
  let tokenId: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();
    server = app.getHttpServer();

    const resCarol = await request(server)
      .post('/api/auth/register')
      .send(carol)
      .expect(201);
    jwt = (resCarol.body as AuthResponse).token;

    const resDave = await request(server)
      .post('/api/auth/register')
      .send(dave)
      .expect(201);
    daveJwt = (resDave.body as AuthResponse).token;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('starts with an empty token list', async () => {
    const res = await request(server)
      .get('/api/api-tokens')
      .set('Authorization', `Bearer ${jwt}`)
      .expect(200);
    expect(res.body as ApiTokenRow[]).toEqual([]);
  });

  it('requires a session for token creation', async () => {
    await request(server)
      .post('/api/api-tokens')
      .send({ name: 'Ghost' })
      .expect(401);
  });

  it('validates the create body', async () => {
    await request(server)
      .post('/api/api-tokens')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ name: '' })
      .expect(400);
    // forbidNonWhitelisted: unknown fields are rejected, not silently dropped
    await request(server)
      .post('/api/api-tokens')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ name: 'x', extra: 1 })
      .expect(400);
  });

  it('creates a read-scoped token and shows the plaintext once', async () => {
    const res = await request(server)
      .post('/api/api-tokens')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ name: 'Hermes' })
      .expect(201);
    const body = res.body as CreatedApiToken;
    expect(body.token).toMatch(/^porto_[A-Za-z0-9_-]{40,}$/);
    expect(body.prefix).toBe(body.token.slice(0, 12));
    expect(body.scope).toBe('read');
    // the hash never leaves the database
    expect(body).not.toHaveProperty('tokenHash');
    apiToken = body.token;
    tokenId = body.id;
  });

  it('lists tokens without exposing the plaintext', async () => {
    const res = await request(server)
      .get('/api/api-tokens')
      .set('Authorization', `Bearer ${jwt}`)
      .expect(200);
    const rows = res.body as ApiTokenRow[];
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('Hermes');
    expect(rows[0]).not.toHaveProperty('token');
    expect(rows[0]).not.toHaveProperty('tokenHash');
  });

  it('authorizes read routes opted in with AllowApiToken', async () => {
    const me = await request(server)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${apiToken}`)
      .expect(200);
    expect((me.body as UserBody).email).toBe(carol.email);

    const portfolios = await request(server)
      .get('/api/portfolios')
      .set('Authorization', `Bearer ${apiToken}`)
      .expect(200);
    expect(Array.isArray(portfolios.body)).toBe(true);

    await request(server)
      .get('/api/net-worth/summary')
      .set('Authorization', `Bearer ${apiToken}`)
      .expect(200);
  });

  it('refuses write routes with 403', async () => {
    await request(server)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${apiToken}`)
      .send({ name: 'Nope' })
      .expect(403);
    await request(server)
      .post('/api/net-worth/snapshot')
      .set('Authorization', `Bearer ${apiToken}`)
      .expect(403);
    await request(server)
      .post('/api/backup/export')
      .set('Authorization', `Bearer ${apiToken}`)
      .send({ password: 'whatever-123' })
      .expect(403);
  });

  it('refuses token management with 403 (no escalation)', async () => {
    await request(server)
      .get('/api/api-tokens')
      .set('Authorization', `Bearer ${apiToken}`)
      .expect(403);
    await request(server)
      .post('/api/api-tokens')
      .set('Authorization', `Bearer ${apiToken}`)
      .send({ name: 'escalate' })
      .expect(403);
    await request(server)
      .delete(`/api/api-tokens/${tokenId}`)
      .set('Authorization', `Bearer ${apiToken}`)
      .expect(403);
  });

  it('rejects an unknown token on an opted-in route with 401', async () => {
    await request(server)
      .get('/api/portfolios')
      .set('Authorization', `Bearer porto_${'a'.repeat(43)}`)
      .expect(401);
  });

  it("does not let another user revoke carol's token", async () => {
    await request(server)
      .delete(`/api/api-tokens/${tokenId}`)
      .set('Authorization', `Bearer ${daveJwt}`)
      .expect(404);

    const res = await request(server)
      .get('/api/api-tokens')
      .set('Authorization', `Bearer ${jwt}`)
      .expect(200);
    expect(res.body as ApiTokenRow[]).toHaveLength(1);
  });

  it('rejects a non-UUID token id with 400', async () => {
    await request(server)
      .delete('/api/api-tokens/not-a-uuid')
      .set('Authorization', `Bearer ${jwt}`)
      .expect(400);
  });

  it('revokes the token and kills it immediately', async () => {
    await request(server)
      .delete(`/api/api-tokens/${tokenId}`)
      .set('Authorization', `Bearer ${jwt}`)
      .expect(204);

    await request(server)
      .get('/api/portfolios')
      .set('Authorization', `Bearer ${apiToken}`)
      .expect(401);

    const res = await request(server)
      .get('/api/api-tokens')
      .set('Authorization', `Bearer ${jwt}`)
      .expect(200);
    expect(res.body as ApiTokenRow[]).toEqual([]);
  });
});
