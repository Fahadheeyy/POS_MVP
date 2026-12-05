import assert from 'node:assert/strict';
import { after, beforeEach, describe, test } from 'node:test';
import { GET } from '../../app/api/health/route';

const ENV_KEYS = [
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'RAZORPAY_PLAN_STARTER',
  'VERCEL_ENV',
] as const;

const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function clearCheckedEnv() {
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
}

beforeEach(() => {
  clearCheckedEnv();
});

after(() => {
  for (const key of ENV_KEYS) {
    const val = savedEnv[key];
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
});

describe('GET /api/health', () => {
  test('returns 503 misconfigured when public Supabase env vars are missing', async () => {
    const res = await GET();
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await res.json();
    assert.equal(body.status, 'misconfigured');
    assert.deepEqual(body.checks, {
      supabasePublic: false,
      supabaseAdmin: false,
      razorpay: false,
    });
  });

  test('returns 200 ok with non-secret readiness flags when configured', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_dummy';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_service_role_dummy';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_dummy';
    process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_dummy';
    process.env.RAZORPAY_WEBHOOK_SECRET = 'rzp_webhook_dummy';
    process.env.RAZORPAY_PLAN_STARTER = 'plan_starter_dummy';
    process.env.VERCEL_ENV = 'preview';

    const res = await GET();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const text = await res.text();
    assert.equal(text.includes('example.supabase.co'), false);
    assert.equal(text.includes('dummy'), false);

    const body = JSON.parse(text);
    assert.deepEqual(body, {
      status: 'ok',
      checks: {
        supabasePublic: true,
        supabaseAdmin: true,
        razorpay: true,
      },
      environment: 'preview',
    });
  });
});
