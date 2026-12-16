import createNextIntlPlugin from 'next-intl/plugin';
import type { NextConfig } from 'next';
import path from 'node:path';

const api = process.env.API_INTERNAL_URL ?? (process.env.NODE_ENV === 'production' ? 'http://localhost:4100' : 'http://localhost:4000');

const config: NextConfig = {
  turbopack: { root: path.resolve(import.meta.dirname, '../..') },
  poweredByHeader: false,
  // The browser only ever talks to this origin; /api is forwarded to the NestJS service.
  rewrites: async () => [{ source: '/api/:path*', destination: `${api}/api/:path*` }],
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      ],
    },
  ],
};

export default createNextIntlPlugin('./src/i18n/request.ts')(config);
