import type { NextConfig } from "next";

// The dev server answers only a localhost Origin. Trust the bound interface and
// any configured origin too, so another device can reach it. A wildcard bind
// names no interface, thus it is dropped. Production ignores this.
const WILDCARD_BINDS = ['0.0.0.0', '::'];

const devOrigins = [
  ...(process.env.ENGY_ALLOWED_ORIGINS ?? '').split(','),
  process.env.ENGY_BIND_HOST ?? '',
]
  .map((origin) => origin.trim())
  .filter((origin) => origin && !WILDCARD_BINDS.includes(origin))
  .map((origin) => (URL.canParse(origin) ? new URL(origin).hostname : origin));

const nextConfig: NextConfig = {
  serverExternalPackages: ['better-sqlite3', '@tobilu/qmd', 'node-llama-cpp', 'sherpa-onnx-node'],
  // /_next/image sits outside the auth gate, and no page needs it.
  images: { unoptimized: true },
  ...(devOrigins.length > 0 ? { allowedDevOrigins: devOrigins } : {}),
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },
};

export default nextConfig;
