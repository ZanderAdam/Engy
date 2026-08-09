import type { NextConfig } from "next";

// Security headers applied to every route.
//
// CSP notes:
//   'unsafe-eval'   — required by Monaco editor (web workers) and mermaid (dynamic rendering)
//   'unsafe-inline' — required by Next.js injected scripts and Tailwind inline styles
//   cdn.jsdelivr.net — @monaco-editor/react fetches the Monaco loader + workers from this
//     CDN at runtime. The app has always depended on it; allowing the single host it
//     already trusts keeps the rest of the policy strict. HARDENING FOLLOW-UP: self-host
//     Monaco (loader.config paths → same-origin assets) to drop this CDN allowance.
//   worker-src blob: — Monaco spawns workers as blob: URLs
//   connect-src ws: wss: — same-origin WebSocket (terminal relay, events stream)
//   frame-ancestors 'none' — primary clickjacking control (replaces X-Frame-Options on modern browsers)
const MONACO_CDN = 'https://cdn.jsdelivr.net';
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-eval' 'unsafe-inline' ${MONACO_CDN}`,
  `style-src 'self' 'unsafe-inline' ${MONACO_CDN}`,
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  // 'self' covers same-origin ws:/wss: (all Engy sockets connect to the page's
  // own host), so bare ws:/wss: wildcards are dropped — an injected script can't
  // exfiltrate to an arbitrary WebSocket host.
  `connect-src 'self' ${MONACO_CDN}`,
  `worker-src 'self' blob: ${MONACO_CDN}`,
  "frame-ancestors 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  // Keeps an injected <form> from posting the login credentials off-origin.
  "form-action 'self'",
].join('; ');

// The dev server answers only a localhost Origin. Trust the bound interface and
// any configured origin too, so another device can reach it. A wildcard bind
// names no interface, thus it is dropped. Production ignores this.
const WILDCARD_BINDS = ['0.0.0.0', '::'];

const devOrigins = [
  ...(process.env.ENGY_ALLOWED_ORIGINS ?? '').split(','),
  process.env.ENGY_BIND_HOST ?? '',
]
  .map((origin) => origin.trim())
  .filter((origin) => origin && !WILDCARD_BINDS.includes(origin));

const nextConfig: NextConfig = {
  serverExternalPackages: ['better-sqlite3', '@tobilu/qmd', 'node-llama-cpp'],
  ...(devOrigins.length > 0 ? { allowedDevOrigins: devOrigins } : {}),
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },
};

export default nextConfig;
