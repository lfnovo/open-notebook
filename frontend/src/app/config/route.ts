import { NextResponse } from 'next/server'

/**
 * Runtime Configuration Endpoint
 *
 * This endpoint provides server-side environment variables to the client at runtime.
 * This solves the NEXT_PUBLIC_* limitation where variables are baked into the build.
 *
 * Environment Variables:
 * - API_URL: Where the browser/client should make API requests (public/external URL)
 * - INTERNAL_API_URL: Where Next.js server-side should proxy API requests (internal URL)
 *   Default: http://localhost:5055 (used by Next.js rewrites in next.config.ts)
 *
 * Why two different variables?
 * - API_URL: Optional. Only needed in deployments where the FastAPI backend is
 *   actually reachable by the browser at some absolute URL (e.g. the API is
 *   exposed on its own host). Set it to that URL and it is returned verbatim.
 * - INTERNAL_API_URL: Used by Next.js rewrites for server-side proxying,
 *   typically http://localhost:5055. It is never sent to the browser.
 *
 * When API_URL is NOT set, an empty string is returned: the client
 * (src/lib/config.ts) then falls back to its same-origin relative default, so
 * the browser calls /api/* on the frontend origin and next.config.ts rewrites
 * proxy those to INTERNAL_API_URL. The API can stay bound to localhost and
 * never needs to be network-exposed.
 *
 * Deliberately NOT auto-detected from the request's Host / X-Forwarded-*
 * headers. Those are client-controlled: the previous behaviour built
 * `${proto}://${hostname}:5055` from them, which pointed browsers at
 * "frontend-host:5055" (broken whenever the API is bound to localhost, and
 * the reason a remote browser saw "Failed to fetch") and would let any
 * caller steer the app's subsequent, bearer-token-bearing API traffic
 * (see src/lib/api/client.ts) to a host of its choosing. With no API_URL
 * configured, nothing client-controlled reaches this response, so no header
 * validation is needed here.
 */
export async function GET() {
  // Explicit override: the API is genuinely exposed to the browser; honour it verbatim.
  const envApiUrl = process.env.API_URL || process.env.NEXT_PUBLIC_API_URL

  if (envApiUrl) {
    return NextResponse.json({
      apiUrl: envApiUrl,
    })
  }

  // No explicit API_URL: hand back the relative marker. The client reads ''
  // as "not set" and selects its same-origin (Next.js proxy) default.
  return NextResponse.json({
    apiUrl: '',
  })
}
