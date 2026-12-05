/**
 * Security headers and Content Security Policy builders shared by next.config.mjs and tests.
 */

export function resolveSupabaseOrigins(
  supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL,
  isDev = process.env.NODE_ENV === 'development'
) {
  const httpOrigins = new Set(['https://*.supabase.co']);
  const wsOrigins = new Set(['wss://*.supabase.co']);

  if (supabaseUrl) {
    try {
      const parsed = new URL(supabaseUrl.trim());
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        httpOrigins.add(parsed.origin);
        const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
        wsOrigins.add(`${wsProtocol}//${parsed.host}`);
      }
    } catch {
      // Fall back cleanly to standard Supabase Cloud wildcards if URL is malformed.
    }
  }

  if (isDev) {
    httpOrigins.add('http://127.0.0.1:54321');
    httpOrigins.add('http://localhost:54321');
    wsOrigins.add('ws://127.0.0.1:54321');
    wsOrigins.add('ws://localhost:54321');
  }

  return {
    httpOrigins: Array.from(httpOrigins),
    wsOrigins: Array.from(wsOrigins),
  };
}

export function buildAppCsp({
  isDev = process.env.NODE_ENV === 'development',
  supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL,
  upgradeInsecureRequests = false,
} = {}) {
  const { httpOrigins, wsOrigins } = resolveSupabaseOrigins(supabaseUrl, isDev);
  const scriptSrc = ["'self'", "'unsafe-inline'", ...(isDev ? ["'unsafe-eval'"] : [])];
  const imgSrc = ["'self'", 'blob:', 'data:', ...httpOrigins];
  const connectSrc = ["'self'", ...httpOrigins, ...wsOrigins];

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${imgSrc.join(' ')}`,
    "font-src 'self'",
    `connect-src ${connectSrc.join(' ')}`,
    "frame-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://rzp.io https://*.razorpay.com",
    ...(upgradeInsecureRequests ? ['upgrade-insecure-requests'] : []),
  ];

  return directives.join('; ');
}

export function buildUiKitAssetCsp() {
  return [
    "default-src 'none'",
    "script-src 'none'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data:",
    "frame-ancestors 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

export function buildSecurityHeaderRules(options = {}) {
  const baseCsp = buildAppCsp({ ...options, upgradeInsecureRequests: false });
  const httpsCsp = buildAppCsp({ ...options, upgradeInsecureRequests: true });
  const uiKitCsp = buildUiKitAssetCsp();

  return [
    {
      source: '/(.*)',
      headers: [
        { key: 'Content-Security-Policy', value: baseCsp },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()' },
      ],
    },
    {
      source: '/(.*)',
      has: [{ type: 'header', key: 'x-forwarded-proto', value: 'https' }],
      headers: [
        { key: 'Content-Security-Policy', value: httpsCsp },
        { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
      ],
    },
    {
      // /ui-kit embeds /assets/design/tikkit-ui-kit.html in a same-origin sandboxed iframe.
      source: '/assets/design/:path*',
      headers: [
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        { key: 'Content-Security-Policy', value: uiKitCsp },
      ],
    },
    {
      source: '/assets/:path*',
      headers: [
        {
          key: 'Cache-Control',
          value: 'public, max-age=31536000, immutable',
        },
      ],
    },
  ];
}
