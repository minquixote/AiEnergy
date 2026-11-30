/**
 * Pure (Electron-free) pieces of the Chrome extension bridge for Gemini usage.
 *
 * Chrome on Windows binds Google sign-in cookies to the device (DBSC), so cookies copied out of
 * Chrome cannot be renewed by this app. The companion extension (extensions/gemini-bridge) fetches
 * the usage GraphQL response *inside* Chrome, where Chrome keeps the session alive itself, and
 * posts only the response (never cookies) to this app on 127.0.0.1.
 */

export const GEMINI_BRIDGE_HOST = '127.0.0.1'
export const GEMINI_BRIDGE_PORT = 47615
export const GEMINI_BRIDGE_PATH = '/v1/gemini/usage'
/** Upper bound for the posted JSON (the GraphQL response is normally a few KB). */
export const GEMINI_BRIDGE_MAX_BODY_BYTES = 2 * 1024 * 1024

export interface GeminiBridgeReport {
  receivedAt: number
  fetchedAt: number
  /** HTTP status of the extension's request to gemini.google.com (302 for redirects, 0 on network error). */
  httpStatus: number
  body: string
  authUser: number
  extensionVersion?: string
  error?: string
}

export type GeminiBridgeParseResult =
  | { ok: true; report: GeminiBridgeReport }
  | { ok: false; error: string }

function asFiniteInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback
}

function asShortString(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

export function parseGeminiBridgePayload(raw: string, now: number): GeminiBridgeParseResult {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return { ok: false, error: 'invalid_json' }
  }
  if (!data || typeof data !== 'object') {
    return { ok: false, error: 'invalid_payload' }
  }
  const obj = data as Record<string, unknown>
  if (obj.version !== 1) {
    return { ok: false, error: 'unsupported_version' }
  }

  const httpStatus = asFiniteInt(obj.httpStatus, -1)
  if (httpStatus < 0 || httpStatus > 599) {
    return { ok: false, error: 'invalid_status' }
  }

  const body = typeof obj.body === 'string' ? obj.body : ''
  const authUser = asFiniteInt(obj.authUser, 0)

  return {
    ok: true,
    report: {
      receivedAt: now,
      fetchedAt: asFiniteInt(obj.fetchedAt, now),
      httpStatus,
      body,
      authUser: authUser >= 0 && authUser <= 20 ? authUser : 0,
      extensionVersion: asShortString(obj.extensionVersion, 32),
      error: asShortString(obj.error, 300)
    }
  }
}

/**
 * Only Chrome extensions may post. Web pages always carry an http(s) Origin, so a site the user
 * visits cannot inject fake usage numbers into the app.
 */
export function isAllowedGeminiBridgeOrigin(origin: string | undefined): boolean {
  return typeof origin === 'string' && /^chrome-extension:\/\/[a-p]{32}$/.test(origin)
}

/** Rejects DNS-rebinding style requests that reach the loopback port under a foreign Host. */
export function isAllowedGeminiBridgeHost(host: string | undefined, port: number): boolean {
  if (typeof host !== 'string') return false
  return host === `${GEMINI_BRIDGE_HOST}:${port}` || host === `localhost:${port}`
}

/** A report older than this is treated as "Chrome is not delivering data". */
export function getGeminiBridgeMaxAgeMs(refreshIntervalMinutes: number): number {
  return Math.max(5, refreshIntervalMinutes * 2 + 1) * 60_000
}

export class GeminiBridgeStore {
  private latest: GeminiBridgeReport | null = null

  set(report: GeminiBridgeReport): void {
    this.latest = report
  }

  get(): GeminiBridgeReport | null {
    return this.latest
  }

  clear(): void {
    this.latest = null
  }
}
