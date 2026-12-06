import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpToolsService } from './mcp-tools.service';

const ASSET_TYPES = ['crypto', 'th', 'us', 'fund', 'deposit'] as const;
const SAVINGS_PERIODS = ['month', 'quarter', 'year'] as const;
const SIDES = ['buy', 'sell', 'deposit', 'withdraw'] as const;
const YMD = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

function json(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  };
}

/**
 * Builds a fresh MCP server bound to one user. The endpoint is stateless, so
 * a server is created per request and every tool is scoped to `userId`.
 * All tools are read-only.
 */
export function buildMcpServer(
  tools: McpToolsService,
  userId: string,
  version: string,
): McpServer {
  const server = new McpServer(
    { name: 'porto', version },
    {
      instructions:
        "Porto is the user's personal net-worth tracker. All tools are read-only. " +
        'Totals are in THB with a USD equivalent (fxThbPerUsd = THB per 1 USD). ' +
        "Per-asset prices and costs are in the asset's own currency (THB or USD). " +
        'Short positions count negatively toward assets. Start with get_net_worth_summary, ' +
        'then list_holdings for allocation and P&L. Use get_savings_rate for how much new money ' +
        'is saved per month/quarter/year and its % of the portfolio.',
    },
  );

  server.registerTool(
    'get_net_worth_summary',
    {
      title: 'Net worth summary',
      description:
        'Current total assets, liabilities, net worth, 24h P&L and total cost basis, in THB and USD, using live prices.',
      annotations: READ_ONLY,
    },
    async () => json(await tools.getNetWorthSummary(userId)),
  );

  server.registerTool(
    'get_net_worth_history',
    {
      title: 'Net worth history',
      description:
        'Daily net-worth snapshots (THB), oldest first. Omit days for the full history.',
      inputSchema: {
        days: z
          .number()
          .int()
          .min(1)
          .max(3650)
          .optional()
          .describe('Only the last N days'),
      },
      annotations: READ_ONLY,
    },
    async ({ days }) => json(await tools.getNetWorthHistory(userId, days)),
  );

  server.registerTool(
    'list_holdings',
    {
      title: 'Holdings',
      description:
        'Positions with quantity, average cost, live price, market value (native and THB), unrealized and realized P&L. Open positions only unless include_closed is true.',
      inputSchema: {
        portfolio: z
          .string()
          .max(100)
          .optional()
          .describe('Portfolio name (case-insensitive) or id'),
        type: z.enum(ASSET_TYPES).optional().describe('Asset type'),
        include_closed: z
          .boolean()
          .optional()
          .describe('Include positions with quantity 0'),
      },
      annotations: READ_ONLY,
    },
    async ({ portfolio, type, include_closed }) =>
      json(
        await tools.listHoldings(userId, {
          portfolio,
          type,
          includeClosed: include_closed,
        }),
      ),
  );

  server.registerTool(
    'list_portfolios',
    {
      title: 'Portfolios',
      description:
        'Portfolios with the number of open positions and market value in THB.',
      annotations: READ_ONLY,
    },
    async () => json(await tools.listPortfolios(userId)),
  );

  server.registerTool(
    'list_transactions',
    {
      title: 'Transactions',
      description:
        "Buy/sell/deposit/withdraw transactions, newest first, in each asset's own currency. Returns the total match count and up to `limit` rows.",
      inputSchema: {
        symbol: z.string().max(40).optional().describe('Asset symbol'),
        portfolio: z
          .string()
          .max(100)
          .optional()
          .describe('Portfolio name (case-insensitive) or id'),
        side: z.enum(SIDES).optional(),
        from: YMD.optional().describe('Start date, inclusive'),
        to: YMD.optional().describe('End date, inclusive'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe('Default 100'),
      },
      annotations: READ_ONLY,
    },
    async (args) => json(await tools.listTransactions(userId, args)),
  );

  server.registerTool(
    'list_liabilities',
    {
      title: 'Liabilities',
      description: 'Debts with their outstanding amount, native and THB.',
      annotations: READ_ONLY,
    },
    async () => json(await tools.listLiabilities(userId)),
  );

  server.registerTool(
    'get_savings_rate',
    {
      title: 'Savings rate',
      description:
        'Net new money saved per month, quarter or year (buys + deposits - sells - withdrawals, fees included; price gains and short positions excluded), in THB and USD, and as a % of total assets in the last snapshot before each period started (pctOfStart, null when no earlier snapshot). Oldest first; the current period has isPartial true.',
      inputSchema: {
        period: z
          .enum(SAVINGS_PERIODS)
          .optional()
          .describe('Bucket size, default month'),
        last: z
          .number()
          .int()
          .min(1)
          .max(240)
          .optional()
          .describe('Only the most recent N periods'),
      },
      annotations: READ_ONLY,
    },
    async ({ period, last }) =>
      json(await tools.getSavingsRate(userId, period ?? 'month', last)),
  );

  server.registerTool(
    'get_fx_rate',
    {
      title: 'FX rate',
      description: 'Current THB per 1 USD.',
      annotations: READ_ONLY,
    },
    async () => json(await tools.getFxRate()),
  );

  return server;
}
