import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { GET } from './route'

/**
 * Runtime config hands out ONLY the explicitly configured API_URL. When none
 * is set it returns an empty apiUrl, so the client (lib/config.ts) falls back
 * to its same-origin relative default and the browser talks to the API
 * through the Next.js /api/* proxy instead of connecting directly to the
 * API host.
 *
 * The response structurally never depends on client-controlled headers
 * (Host, X-Forwarded-*): the handler does not read the request at all, which
 * is what keeps the browser's subsequent, bearer-token-bearing API traffic
 * (lib/api/client.ts) from being steered by an attacker-chosen header. The
 * former header-based auto-detection (and its validation suite) was removed
 * for exactly that reason.
 */
describe('GET /config', () => {
  const originalEnv = process.env

  beforeEach(() => {
    process.env = { ...originalEnv }
    delete process.env.API_URL
    delete process.env.NEXT_PUBLIC_API_URL
  })

  afterEach(() => {
    process.env = originalEnv
  })

  it('returns API_URL verbatim when explicitly set', async () => {
    process.env.API_URL = 'https://api.example.com:5055'

    const response = await GET()
    const body = await response.json()

    expect(body.apiUrl).toBe('https://api.example.com:5055')
  })

  it('returns NEXT_PUBLIC_API_URL verbatim when API_URL is not set', async () => {
    process.env.NEXT_PUBLIC_API_URL = 'https://public.example.com'

    const response = await GET()
    const body = await response.json()

    expect(body.apiUrl).toBe('https://public.example.com')
  })

  it('prefers API_URL over NEXT_PUBLIC_API_URL', async () => {
    process.env.API_URL = 'https://api.example.com'
    process.env.NEXT_PUBLIC_API_URL = 'https://public.example.com'

    const response = await GET()
    const body = await response.json()

    expect(body.apiUrl).toBe('https://api.example.com')
  })

  it('returns an empty apiUrl when no API_URL is configured, so the client uses the same-origin proxy', async () => {
    const response = await GET()
    const body = await response.json()

    expect(body.apiUrl).toBe('')
  })
})
