import type { NextConfig } from "next";
import path from "node:path";
import { buildSecurityHeaders } from "./src/lib/securityHeaders.mjs";

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  turbopack: {
    root: path.resolve(process.cwd(), '..'),
  },
  async rewrites() {
    return [
      {
        source: '/s3-proxy/covers/:path*',
        destination: 'https://s3.onepiece-index.com/covers/:path*',
      },
    ];
  },
  async redirects() {
    return [
      {
        source: '/:path*',
        has: [
          {
            type: 'host',
            value: 'onepiece-index.com',
          },
        ],
        destination: 'https://poneglyph.fr/:path*',
        permanent: true,
      },
      {
        source: '/:path*',
        has: [
          {
            type: 'host',
            value: 'www.onepiece-index.com',
          },
        ],
        destination: 'https://poneglyph.fr/:path*',
        permanent: true,
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: buildSecurityHeaders({
          backendUrl: process.env.NEXT_PUBLIC_BACKEND_URL,
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
          isDevelopment: process.env.NODE_ENV === 'development',
        }),
      },
    ];
  },
};
export default nextConfig;
