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

// ---- JSON-RPC envelopes ----
interface RpcErrorBody {
  code: number;
  message: string;
}
interface RpcEnvelope<TResult> {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: TResult;
  error?: RpcErrorBody;
}
interface InitializeResult {
  protocolVersion: string;
  serverInfo: { name: string; version: string };
  capabilities: { tools?: unknown } & Record<string, unknown>;
}
interface ToolDescriptor {
  name: string;
  annotations?: { readOnlyHint?: boolean };
}
interface ToolsListResult {
  tools: ToolDescriptor[];
}
interface ToolCallResult {
  content: { type: string; text: string }[];
  isError?: boolean;
}

// ---- tool payloads (shapes from src/mcp/mcp-tools.service.ts) ----
interface HoldingPayload {
  symbol: string;
  portfolio: string;
  quantity: number;
  currentPrice: number;
  marketValueThb: number;
}
interface TransactionPayload {
  date: string;
  side: string;
  total: number;
}
interface TransactionsPayload {
  total: number;
  returned: number;
  transactions: TransactionPayload[];
}
interface LiabilityPayload {
  name: string;
  amountThb: number;
}
interface SavingsPayload {
  period: string;
  netSavingsThb: number;
  pctOfStart: number | null;
  isPartial: boolean;
}
interface PortfolioPayload {
  name: string;
  holdings: number;
  marketValueThb: number;
}

// Remote MCP endpoint (POST /api/mcp, JSON-RPC 2.0, stateless, JSON answers).
// One app for the whole file (in-memory throttler; register is 3/min — this
// file registers exactly 2 users). Erin owns a full data set (portfolio
// 'Main', one THB deposit holding, one deposit transaction, one THB
// liability) and a read-only API token; Frank owns nothing, for isolation.
// The deposit asset prices at 1 with no external price call, so nothing
// here depends on Yahoo/Binance being reachable for its assertions.
describe('MCP endpoint (e2e)', () => {
  let app: NestExpressApplication;
  let server: App;

  const run = randomUUID().slice(0, 8);
  const erin = {
    email: `erin-${run}@e2e.test`,
    name: 'Erin',
    pass: 'erin-password-1',
  };
  const frank = {
    email: `frank-${run}@e2e.test`,
    name: 'Frank',
    pass: 'frank-password-1',
  };
  let erinJwt: string;
  let frankJwt: string;
  let apiToken: string;
  let tokenId: string;

  // Every MCP POST must advertise that it accepts JSON *or* SSE.
  const rpc = (
    auth: string | undefined,
    method: string,
    params?: object,
    id = 1,
  ): request.Test => {
    const test = request(server).post('/api/mcp');
    test.set('Content-Type', 'application/json');
    test.set('Accept', 'application/json, text/event-stream');
    if (auth !== undefined) {
      test.set('Authorization', auth);
    }
    return test.send({ jsonrpc: '2.0', id, method, params });
  };
  const callTool = (
    auth: string | undefined,
    name: string,
    args: Record<string, unknown> = {},
  ) => rpc(auth, 'tools/call', { name, arguments: args });

  // Unwraps the single text content block a tool returned and parses its JSON.
  const toolPayload = <T>(res: request.Response): T => {
    const body = res.body as RpcEnvelope<ToolCallResult>;
    const text = body.result?.content?.[0]?.text;
    if (typeof text !== 'string') {
      throw new Error(`missing tool payload: ${JSON.stringify(body)}`);
    }
    return JSON.parse(text) as T;
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();
    server = app.getHttpServer();

    const resErin = await request(server)
      .post('/api/auth/register')
      .send(erin)
      .expect(201);
    erinJwt = (resErin.body as AuthResponse).token;

    const resFrank = await request(server)
      .post('/api/auth/register')
      .send(frank)
      .expect(201);
    frankJwt = (resFrank.body as AuthResponse).token;

    const portfolio = await request(server)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${erinJwt}`)
      .send({ name: 'Main' })
      .expect(201);
    const portfolioId = (portfolio.body as PortfolioBody).id;

    const asset = await request(server)
      .post('/api/assets')
      .set('Authorization', `Bearer ${erinJwt}`)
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
      .set('Authorization', `Bearer ${erinJwt}`)
      .send({
        assetId,
        side: 'deposit',
        quantity: 1000,
        price: 1,
        fee: 0,
        date: '2026-01-02',
      })
      .expect(201);

    await request(server)
      .post('/api/liabilities')
      .set('Authorization', `Bearer ${erinJwt}`)
      .send({ name: 'Card', amount: 250, currency: 'THB' })
      .expect(201);

    const token = await request(server)
      .post('/api/api-tokens')
      .set('Authorization', `Bearer ${erinJwt}`)
      .send({ name: 'mcp-e2e' })
      .expect(201);
    apiToken = (token.body as ApiTokenBody).token;
    tokenId = (token.body as ApiTokenBody).id;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('rejects an unauthenticated POST with 401', async () => {
    await rpc(undefined, 'initialize').expect(401);
  });

  it('answers initialize with server info and tool capability', async () => {
    const res = await rpc(
      `Bearer ${apiToken}`,
      'initialize',
      {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'e2e', version: '1' },
      },
      1,
    ).expect(200);
    const body = res.body as RpcEnvelope<InitializeResult>;
    expect(body.result?.serverInfo.name).toBe('porto');
    expect(body.result?.capabilities.tools).toBeDefined();
  });

  it('lists exactly the eight read-only tools', async () => {
    const res = await rpc(`Bearer ${apiToken}`, 'tools/list').expect(200);
    const body = res.body as RpcEnvelope<ToolsListResult>;
    const tools = body.result?.tools ?? [];
    expect(tools.map((t) => t.name).sort()).toEqual([
      'get_fx_rate',
      'get_net_worth_history',
      'get_net_worth_summary',
      'get_savings_rate',
      'list_holdings',
      'list_liabilities',
      'list_portfolios',
      'list_transactions',
    ]);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
    }
  });

  it('returns erin holdings from list_holdings', async () => {
    const res = await callTool(`Bearer ${apiToken}`, 'list_holdings').expect(
      200,
    );
    const holdings = toolPayload<HoldingPayload[]>(res);
    expect(holdings).toHaveLength(1);
    expect(holdings[0]).toMatchObject({
      symbol: 'CASH',
      quantity: 1000,
      currentPrice: 1,
      marketValueThb: 1000,
      portfolio: 'Main',
    });
  });

  it('filters list_transactions by side', async () => {
    // TransactionsService stores the deposit as side 'buy'; the MCP layer shows
    // cash-asset rows as 'deposit'/'withdraw' and filters on that.
    const res = await callTool(`Bearer ${apiToken}`, 'list_transactions', {
      side: 'deposit',
    }).expect(200);
    const out = toolPayload<TransactionsPayload>(res);
    expect(out.total).toBe(1);
    expect(out.returned).toBe(1);
    expect(out.transactions[0].side).toBe('deposit');
    expect(out.transactions[0].total).toBe(1000);
    expect(out.transactions[0].date).toBe('2026-01-02');
  });

  it('returns monthly savings from get_savings_rate', async () => {
    const res = await callTool(`Bearer ${apiToken}`, 'get_savings_rate', {
      period: 'month',
    }).expect(200);
    const rows = toolPayload<SavingsPayload[]>(res);
    expect(rows[0]).toMatchObject({
      period: '2026-01',
      netSavingsThb: 1000,
      pctOfStart: null,
    });
    expect(rows[rows.length - 1].isPartial).toBe(true);

    const lastOnly = await callTool(`Bearer ${apiToken}`, 'get_savings_rate', {
      period: 'year',
      last: 1,
    }).expect(200);
    expect(toolPayload<SavingsPayload[]>(lastOnly)).toHaveLength(1);
  });

  it('returns erin liabilities from list_liabilities', async () => {
    const res = await callTool(`Bearer ${apiToken}`, 'list_liabilities').expect(
      200,
    );
    const liabilities = toolPayload<LiabilityPayload[]>(res);
    expect(liabilities).toHaveLength(1);
    expect(liabilities[0]).toMatchObject({ name: 'Card', amountThb: 250 });
  });

  it('aggregates portfolio values in list_portfolios', async () => {
    const res = await callTool(`Bearer ${apiToken}`, 'list_portfolios').expect(
      200,
    );
    const portfolios = toolPayload<PortfolioPayload[]>(res);
    expect(portfolios).toHaveLength(1);
    expect(portfolios[0]).toMatchObject({
      name: 'Main',
      holdings: 1,
      marketValueThb: 1000,
    });
  });

  it('surfaces an invalid date argument as an MCP error', async () => {
    const res = await callTool(`Bearer ${apiToken}`, 'list_transactions', {
      from: 'bad-date',
    });
    const body = res.body as RpcEnvelope<ToolCallResult>;
    // The SDK may answer either as a tool error result or a JSON-RPC error.
    const rejected =
      (res.status === 200 && body.result?.isError === true) ||
      body.error !== undefined;
    expect(rejected).toBe(true);
  });

  it("shows nothing of erin's data to frank", async () => {
    const tokenRes = await request(server)
      .post('/api/api-tokens')
      .set('Authorization', `Bearer ${frankJwt}`)
      .send({ name: 'frank-mcp' })
      .expect(201);
    const frankToken = (tokenRes.body as ApiTokenBody).token;

    const res = await callTool(`Bearer ${frankToken}`, 'list_holdings').expect(
      200,
    );
    expect(toolPayload<HoldingPayload[]>(res)).toEqual([]);
  });

  it('also accepts a session JWT', async () => {
    const res = await callTool(`Bearer ${erinJwt}`, 'list_liabilities').expect(
      200,
    );
    expect(toolPayload<LiabilityPayload[]>(res)).toHaveLength(1);
  });

  it('answers 405 for GET and DELETE (stateless server)', async () => {
    const getRes = await request(server)
      .get('/api/mcp')
      .set('Authorization', `Bearer ${apiToken}`)
      .expect(405);
    expect((getRes.body as RpcEnvelope<never>).error?.code).toBe(-32000);
    await request(server)
      .delete('/api/mcp')
      .set('Authorization', `Bearer ${apiToken}`)
      .expect(405);
  });

  it('stops working once the token is revoked', async () => {
    await request(server)
      .delete(`/api/api-tokens/${tokenId}`)
      .set('Authorization', `Bearer ${erinJwt}`)
      .expect(204);

    await rpc(`Bearer ${apiToken}`, 'tools/list').expect(401);
  });
});
