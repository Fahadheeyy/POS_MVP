import { buildSecurityHeaderRules } from './lib/security/securityHeaders.mjs';

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async redirects() {
    return [{ source: '/admin/login', destination: '/login', permanent: false }];
  },
  async headers() {
    return buildSecurityHeaderRules();
  },
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
