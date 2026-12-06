import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ALLOW_API_TOKEN_KEY } from './allow-api-token.decorator';
import { ApiTokensController } from './api-tokens.controller';
import { AssetsController } from '../assets/assets.controller';
import { AuthController } from '../auth/auth.controller';
import { BackupController } from '../backup/backup.controller';
import { LiabilitiesController } from '../liabilities/liabilities.controller';
import { NetWorthController } from '../net-worth/net-worth.controller';
import { PortfoliosController } from '../portfolios/portfolios.controller';
import { PricesController } from '../prices/prices.controller';
import { TransactionsController } from '../transactions/transactions.controller';

/**
 * Read-only API tokens must never reach a handler that changes data.
 * Every route opted in with @AllowApiToken() has to be a GET, except the ones
 * listed in NON_GET_ALLOWLIST (e.g. the MCP endpoint, whose tools only read).
 */
const CONTROLLERS = [
  ApiTokensController,
  AssetsController,
  AuthController,
  BackupController,
  LiabilitiesController,
  NetWorthController,
  PortfoliosController,
  PricesController,
  TransactionsController,
];
const NON_GET_ALLOWLIST: string[] = [];

function optedInRoutes() {
  const routes: { id: string; method: RequestMethod }[] = [];
  for (const ctrl of CONTROLLERS) {
    const proto = ctrl.prototype as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(proto)) {
      const handler = proto[key];
      if (key === 'constructor' || typeof handler !== 'function') continue;
      if (Reflect.getMetadata(ALLOW_API_TOKEN_KEY, handler) !== true) continue;
      routes.push({
        id: `${ctrl.name}.${key} (${String(Reflect.getMetadata(PATH_METADATA, handler))})`,
        method: Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod,
      });
    }
  }
  return routes;
}

describe('@AllowApiToken routes', () => {
  it('opts in only GET handlers (outside the allowlist)', () => {
    const routes = optedInRoutes();
    expect(routes.length).toBeGreaterThan(0);
    const writes = routes
      .filter((r) => r.method !== RequestMethod.GET)
      .filter((r) => !NON_GET_ALLOWLIST.some((a) => r.id.startsWith(a)))
      .map((r) => r.id);
    expect(writes).toEqual([]);
  });

  it('never opts in token management', () => {
    const ids = optedInRoutes().map((r) => r.id);
    expect(ids.filter((id) => id.startsWith('ApiTokensController.'))).toEqual(
      [],
    );
  });
});
