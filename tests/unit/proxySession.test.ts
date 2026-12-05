// CT-MW: the request proxy (proxy.ts -> lib/supabase/middleware.ts updateSession).
// @supabase/ssr is replaced by a fake whose getClaims result each test controls; next/server is real.
import { before, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

type Claims = { sub: string } | null;
const fake = {
  claims: null as Claims,
  initThrows: false,
  throws: false,
  refreshedCookies: [] as { name: string; value: string; options?: Record<string, unknown> }[],
};

mock.module('@supabase/ssr', {
  namedExports: {
    createServerClient: (_url: string, _key: string, options: { cookies: { setAll(c: unknown[]): void } }) => {
      if (fake.initThrows) throw new Error("Your project's URL and Key are required");
      return {
        auth: {
          async getClaims() {
            if (fake.refreshedCookies.length) options.cookies.setAll(fake.refreshedCookies);
            if (fake.throws) throw new Error('JWKS unreachable');
            return { data: fake.claims ? { claims: fake.claims } : null, error: null };
          },
        },
      };
    },
  },
});

let updateSession: (request: NextRequest) => Promise<Response & { cookies: any }>;
const env = process.env as Record<string, string | undefined>;
const originalNodeEnv = env.NODE_ENV;

const request = (path: string) => new NextRequest(new URL(path, 'http://pos.localhost'));
const isRedirectToLogin = (response: Response) =>
  response.status >= 300 && response.status < 400 && new URL(response.headers.get('location')!).pathname === '/login';

describe('CT-MW request proxy', () => {
  before(async () => {
    ({ updateSession } = (await import('../../lib/supabase/middleware')) as any);
  });
  beforeEach(() => {
    fake.claims = null;
    fake.initThrows = false;
    fake.throws = false;
    fake.refreshedCookies = [];
    env.NODE_ENV = originalNodeEnv;
  });

  test('CT-MW-01 signed out on protected pages redirects to /login and keeps refreshed cookies', async () => {
    fake.refreshedCookies = [{ name: 'sb-test-auth-token', value: 'cleared', options: { path: '/', maxAge: 0 } }];
    for (const path of ['/pos', '/admin', '/settings', '/kds', '/owner/reports']) {
      const response = await updateSession(request(path));
      assert.ok(isRedirectToLogin(response), `${path} should redirect to /login (status ${response.status})`);
      assert.equal(response.cookies.get('sb-test-auth-token')?.value, 'cleared', `${path} keeps the refreshed cookie`);
    }
  });

  test('CT-MW-01b signed in on a protected page passes through', async () => {
    fake.claims = { sub: '90000000-0000-0000-0000-000000000001' };
    const response = await updateSession(request('/pos'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('location'), null);
  });

  test('CT-MW-02 the eight public paths pass through when signed out', async () => {
    const publicPaths = ['/join', '/pickup', '/', '/login', '/auth/callback', '/auth/reset', '/ui-kit', '/access-denied'];
    for (const path of publicPaths) {
      const response = await updateSession(request(path));
      assert.equal(response.status, 200, `${path} should pass through`);
    }
  });

  test('CT-MW-03 public paths match exactly; sub-paths are protected', async () => {
    for (const path of ['/pickup/anything', '/login/x', '/join/x', '/auth/callback/x', '/access-denied/x']) {
      assert.ok(isRedirectToLogin(await updateSession(request(path))), `${path} should be protected`);
    }
  });

  test('CT-MW-04 /demo/admin is public only in development', async () => {
    env.NODE_ENV = 'production';
    assert.ok(isRedirectToLogin(await updateSession(request('/demo/admin'))), 'protected in production');
    env.NODE_ENV = 'development';
    assert.equal((await updateSession(request('/demo/admin'))).status, 200, 'open in development');
  });

  test('CT-MW-05 getClaims throwing is treated as signed out, not a 500', async () => {
    fake.throws = true;
    assert.ok(isRedirectToLogin(await updateSession(request('/pos'))));
    assert.equal((await updateSession(request('/login'))).status, 200);
  });

  test('CT-MW-06 createServerClient throwing (missing env) does not return 500', async () => {
    fake.initThrows = true;
    assert.ok(isRedirectToLogin(await updateSession(request('/pos'))));
    assert.equal((await updateSession(request('/login'))).status, 200);
    assert.equal((await updateSession(request('/'))).status, 200);
  });
});
