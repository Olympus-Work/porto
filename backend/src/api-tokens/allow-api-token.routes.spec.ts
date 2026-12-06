import {
  Controller,
  DynamicModule,
  Module,
  RequestMethod,
  Type,
  forwardRef,
} from '@nestjs/common';
import {
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { ALLOW_API_TOKEN_KEY } from './allow-api-token.decorator';
import { AppModule } from '../app.module';

/**
 * Read-only API tokens must never reach a handler that changes data.
 * Every route opted in with @AllowApiToken() has to be a GET, except the ones
 * listed in NON_GET_ALLOWLIST (e.g. the MCP endpoint, whose tools only read).
 *
 * Controllers are discovered from AppModule's import graph, so a new module is
 * covered without touching this file.
 */
// Exact non-GET handlers (Class.method) allowed to accept API tokens. Listed
// one by one so a new write handler on the same controller still fails.
// McpController.handle (POST) runs read-only tools; deleteNotAllowed only
// answers 405.
const NON_GET_ALLOWLIST: string[] = [
  'McpController.handle',
  'McpController.deleteNotAllowed',
];

type ModuleRef = Type | DynamicModule | Promise<DynamicModule>;

function isDynamicModule(m: unknown): m is DynamicModule {
  return typeof m === 'object' && m !== null && 'module' in m;
}

async function collectControllers(root: Type): Promise<Type[]> {
  const seen = new Set<unknown>();
  const controllers = new Set<Type>();
  const visit = async (ref: unknown): Promise<void> => {
    // Async-registered modules are imported as Promise<DynamicModule>.
    if (ref instanceof Promise) {
      ref = await ref;
    }
    // forwardRef(() => X) is stored as { forwardRef: () => X }
    if (typeof ref === 'object' && ref !== null && 'forwardRef' in ref) {
      ref = (ref as { forwardRef: () => unknown }).forwardRef();
    }
    if (!ref || seen.has(ref)) return;
    seen.add(ref);
    const cls = (isDynamicModule(ref) ? ref.module : ref) as Type;
    const dyn = isDynamicModule(ref) ? ref : undefined;
    const ctrls = [
      ...((Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, cls) as
        Type[] | undefined) ?? []),
      ...(dyn?.controllers ?? []),
    ];
    ctrls.forEach((c) => controllers.add(c));
    const imports = [
      ...((Reflect.getMetadata(MODULE_METADATA.IMPORTS, cls) as
        ModuleRef[] | undefined) ?? []),
      ...((dyn?.imports as ModuleRef[] | undefined) ?? []),
    ];
    if (cls !== ref) await visit(cls);
    for (const imp of imports) await visit(imp);
  };
  await visit(root);
  return [...controllers];
}

let CONTROLLERS: Type[] = [];
beforeAll(async () => {
  CONTROLLERS = await collectControllers(AppModule);
});

function optedInRoutes() {
  const routes: { id: string; handler: string; method: RequestMethod }[] = [];
  for (const ctrl of CONTROLLERS) {
    // The guard honours class-level metadata too (getAllAndOverride).
    const classOptIn = Reflect.getMetadata(ALLOW_API_TOKEN_KEY, ctrl) === true;
    const proto = ctrl.prototype as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(proto)) {
      const handler = proto[key];
      if (key === 'constructor' || typeof handler !== 'function') continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as
        RequestMethod | undefined;
      if (method === undefined) continue; // not a route handler
      const optIn =
        classOptIn ||
        Reflect.getMetadata(ALLOW_API_TOKEN_KEY, handler) === true;
      if (!optIn) continue;
      routes.push({
        handler: `${ctrl.name}.${key}`,
        id: `${ctrl.name}.${key} (${String(Reflect.getMetadata(PATH_METADATA, handler))})`,
        method,
      });
    }
  }
  return routes;
}

describe('collectControllers', () => {
  it('follows Promise<DynamicModule> and forwardRef imports', async () => {
    @Controller('async-only')
    class AsyncOnlyController {}
    @Controller('fwd-only')
    class FwdOnlyController {}
    @Module({})
    class AsyncChildModule {}
    @Module({ controllers: [FwdOnlyController] })
    class FwdChildModule {}
    @Module({
      imports: [
        Promise.resolve({
          module: AsyncChildModule,
          controllers: [AsyncOnlyController],
        }),
        forwardRef(() => FwdChildModule),
      ],
    })
    class RootModule {}

    const found = await collectControllers(RootModule);
    expect(found).toEqual(
      expect.arrayContaining([AsyncOnlyController, FwdOnlyController]),
    );
  });
});

describe('@AllowApiToken routes', () => {
  it('discovers the app controllers from AppModule', () => {
    const names = CONTROLLERS.map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'ApiTokensController',
        'AssetsController',
        'AuthController',
        'BackupController',
        'LiabilitiesController',
        'NetWorthController',
        'PortfoliosController',
        'PricesController',
        'TransactionsController',
      ]),
    );
  });

  it('opts in only GET handlers (outside the allowlist)', () => {
    const routes = optedInRoutes();
    expect(routes.length).toBeGreaterThan(0);
    const writes = routes
      .filter((r) => r.method !== RequestMethod.GET)
      .filter((r) => !NON_GET_ALLOWLIST.includes(r.handler))
      .map((r) => r.id);
    expect(writes).toEqual([]);
  });

  it('has no stale NON_GET_ALLOWLIST entries', () => {
    const nonGet = optedInRoutes()
      .filter((r) => r.method !== RequestMethod.GET)
      .map((r) => r.handler);
    expect(NON_GET_ALLOWLIST.filter((a) => !nonGet.includes(a))).toEqual([]);
  });

  it('never opts in token management', () => {
    const ids = optedInRoutes().map((r) => r.id);
    expect(ids.filter((id) => id.startsWith('ApiTokensController.'))).toEqual(
      [],
    );
  });
});
