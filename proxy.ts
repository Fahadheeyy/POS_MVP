import { type NextRequest } from 'next/server';
import { updateSession } from './lib/supabase/middleware';

export async function proxy(request: NextRequest) {
  return await updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - assets/ (public assets: logos, SVGs, images)
     * - api/webhooks/ (signed server-to-server calls such as Razorpay; no user session)
     * - api/health (platform readiness probe; no user session)
     * - .*\\.(?:svg|png|jpg|jpeg|gif|webp)$
     */
    '/((?!_next/static|_next/image|favicon.ico|assets/|api/webhooks/|api/health$|api/health/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
