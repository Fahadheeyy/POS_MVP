import { createAdminClient } from '@/lib/supabase/admin';
import { handleRazorpayWebhook, razorpayConfig } from '@/lib/billing/razorpay';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Razorpay subscription webhooks (Dashboard → Webhooks → <site>/api/webhooks/razorpay).
// The signature check needs the raw body, so this reads request.text() before parsing.
export async function POST(request: Request) {
  return handleRazorpayWebhook(request, {
    config: razorpayConfig(),
    applyEvent: async (event) => {
      if (!process.env.NEXT_PUBLIC_SUPABASE_URL) return { error: new Error('NEXT_PUBLIC_SUPABASE_URL is missing') };
      if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return { error: new Error('SUPABASE_SERVICE_ROLE_KEY is missing') };
      const { error } = await createAdminClient().rpc('apply_razorpay_event', { p_event: event });
      return { error };
    },
  });
}
