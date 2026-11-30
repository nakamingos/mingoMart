import 'reflect-metadata';
import { INestApplication, MiddlewareConsumer, Module, RequestMethod, Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';

import * as fs from 'fs';
import * as path from 'path';
import { AddressInfo } from 'net';

import { AppConfigService } from '@/config/config.service';
import { JwtAuthGuard } from '@/modules/auth/guards/jwt-auth.guard';
import { IPThrottlerGuard } from '@/modules/ethscriptions-mint/guards/ip-throttle.guard';

import { ApiKeyMiddleware } from './api-key.middleware';
import { PROTECTED_ROUTES } from './protected-routes';

const API_KEY = 'test-private-key';

// Every route must be listed as one or the other, so a new one can't be left open by accident.
const NEEDS_API_KEY = [
  'POST /admin/has-access',
  'POST /admin/reindex-block',
  'POST /admin/reindex-transaction',
  'POST /admin/sync-emblem-vault-token',
  'POST /admin/create-collection',
  'POST /admin/create-collection-images',
  'POST /admin/index-collection',
  'POST /admin/reindex-ethscription',
  'POST /bridge-l1/bridge-phunk',
  'POST /notifications/resend/:hashId',
];
const NO_API_KEY = [
  'GET /bridge-l1/generate-nonce',
  'GET /cards/ethscription/:hashId',
  'GET /cards/collection/:slug',
  'GET /mint/random',
  // Behind JwtAuthGuard instead
  'POST /collection-admin/generate-collection-metadata',
];

/** Every controller class in src/, found by file name. */
function loadControllers(): Type[] {
  const files: string[] = [];
  const walk = (dir: string) => fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.controller.ts')) files.push(full);
  });
  walk(path.join(__dirname, '..'));
  return files.flatMap((file) =>
    Object.values(require(file)).filter(
      (value): value is Type => typeof value === 'function' && Reflect.hasMetadata(PATH_METADATA, value),
    ),
  );
}

function routesOf(controller: Type): string[] {
  const base = Reflect.getMetadata(PATH_METADATA, controller);
  return Object.getOwnPropertyNames(controller.prototype).flatMap((name) => {
    const handler = controller.prototype[name];
    if (typeof handler !== 'function' || !Reflect.hasMetadata(METHOD_METADATA, handler)) return [];
    const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler)];
    const full = `/${base}/${Reflect.getMetadata(PATH_METADATA, handler)}`.replace(/\/+/g, '/');
    return [`${method} ${full}`];
  });
}

describe('API key protection', () => {
  const controllers = loadControllers();
  let app: INestApplication;
  let url: string;

  beforeAll(async () => {
    @Module({
      controllers,
      providers: [{ provide: AppConfigService, useValue: { api: { privateKey: API_KEY } } }],
    })
    class TestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(ApiKeyMiddleware).forRoutes(...PROTECTED_ROUTES);
      }
    }

    // Services are empty mocks, and the other guards are open, so only the API key can block.
    const moduleRef = await Test.createTestingModule({ imports: [TestModule] })
      .useMocker(() => ({}))
      .overrideGuard(JwtAuthGuard).useValue({ canActivate: () => true })
      .overrideGuard(IPThrottlerGuard).useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  afterAll(() => app?.close());

  const call = async (route: string, headers: Record<string, string> = {}) => {
    const [method, routePath] = route.split(' ');
    const response = await fetch(url + routePath.replace(/:\w+/g, 'x'), { method, headers });
    return { status: response.status, blocked: (await response.text()).includes('Invalid API key') };
  };

  it('lists every route as protected or not', () => {
    expect(controllers.flatMap(routesOf).sort()).toEqual([...NEEDS_API_KEY, ...NO_API_KEY].sort());
  });

  it.each(NEEDS_API_KEY)('%s is blocked without the key', async (route) => {
    expect(await call(route)).toEqual({ status: 401, blocked: true });
    expect(await call(route, { 'x-api-key': 'wrong' })).toEqual({ status: 401, blocked: true });
  });

  it.each(NEEDS_API_KEY)('%s gets past the key check with the key', async (route) => {
    const { status, blocked } = await call(route, { 'x-api-key': API_KEY });
    expect(blocked).toBe(false);
    expect(status).not.toBe(404);
  });

  it.each(NO_API_KEY)('%s does not need the key', async (route) => {
    const { status, blocked } = await call(route);
    expect(blocked).toBe(false);
    expect(status).not.toBe(404);
  });

  it.each(['POST /admin/has-access/', 'POST /ADMIN/has-access', 'POST /admin/a/b/c', 'GET /admin/x'])(
    '%s is also blocked',
    async (route) => {
      expect(await call(route)).toEqual({ status: 401, blocked: true });
    },
  );
});
