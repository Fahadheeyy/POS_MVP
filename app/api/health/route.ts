import { razorpayConfig } from '@/lib/billing/razorpay';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Non-secret readiness check for Vercel deployments and uptime monitors.
 * Verifies required public Supabase env vars without hitting external databases
 * or exposing keys, URLs, or secrets.
 */
export async function GET() {
  const supabasePublic = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
  );
  const supabaseAdmin = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY,
  );
  const razorpayConfigured = razorpayConfig() !== null;

  return Response.json(
    {
      status: supabasePublic ? 'ok' : 'misconfigured',
      checks: {
        supabasePublic,
        supabaseAdmin,
        razorpay: razorpayConfigured,
      },
      environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? 'unknown',
    },
    {
      status: supabasePublic ? 200 : 503,
      headers: {
        'Cache-Control': 'no-store',
      },
    },
  );
}
