import type { NextConfig } from "next";
import { PROXY_MAX_UPLOAD_MB } from "./src/lib/upload-limits";

// Next.js dev server blocks cross-origin requests (including the HMR
// websocket) from any host not in this list, to guard against DNS
// rebinding. Set NEXT_ALLOWED_DEV_ORIGINS (comma-separated hostnames, no
// protocol/port) to access the dev server from a LAN IP or custom hostname.
const allowedDevOrigins = process.env.NEXT_ALLOWED_DEV_ORIGINS
  ? process.env.NEXT_ALLOWED_DEV_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)
  : undefined;

const nextConfig: NextConfig = {
  // Enable standalone output for optimized Docker deployment
  output: "standalone",

  // The guide for agents is AGENTS.md at the root of the repository. Without this,
  // `next dev` writes another one here.
  agentRules: false,

  ...(allowedDevOrigins && allowedDevOrigins.length > 0 ? { allowedDevOrigins } : {}),

  // Experimental features
  // Type assertion needed: proxyClientMaxBodySize is valid in Next.js 15 but types lag behind
  experimental: {
    // Increase proxy body size limit for file uploads (default is 10MB)
    // This allows larger files to be uploaded through the /api/* rewrite proxy to FastAPI.
    // The Add Source dialog checks against the same value before uploading.
    proxyClientMaxBodySize: `${PROXY_MAX_UPLOAD_MB}mb`,
    // The rewrites proxy defaults to 30s (proxyTimeout || 30000 in
    // router-utils/proxy-request.js), which is shorter than the browser
    // client's own budget (DEFAULT_API_TIMEOUT_MS = 600000 in
    // src/lib/api/client.ts). Slow text searches then abort with
    // "Failed to proxy ... socket hang up" even though the API finishes.
    proxyTimeout: 600_000,
  } as NextConfig['experimental'],

  // API Rewrites: Proxy /api/* requests to FastAPI backend
  // This simplifies reverse proxy configuration - users only need to proxy to port 8502
  // Next.js handles internal routing to the API backend on port 5055
  async rewrites() {
    // INTERNAL_API_URL: Where Next.js server-side should proxy API requests
    // Default: http://localhost:5055 (single-container deployment)
    // Override for multi-container: INTERNAL_API_URL=http://api-service:5055
    const internalApiUrl = process.env.INTERNAL_API_URL || 'http://localhost:5055'

    console.log(`[Next.js Rewrites] Proxying /api/* to ${internalApiUrl}/api/*`)

    return [
      {
        source: '/api/:path*',
        destination: `${internalApiUrl}/api/:path*`,
      },
    ]
  },

  // Redirect the legacy credentials route to the canonical "Models" route so
  // existing bookmarks and links keep working.
  async redirects() {
    return [
      {
        source: '/settings/api-keys',
        destination: '/settings/models',
        permanent: true,
      },
    ]
  },
};

export default nextConfig;
