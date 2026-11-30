import type { ProviderAuthSource, ProviderUsage } from '../../shared/types'
import { delay, runSingleFlightCollection, type ProviderAdapter, type ProviderCollectResult } from './base'
import { mergeSetCookieHeaders, parseCookieHeaderPairs, parseSetCookieNameValue } from './cookieMerge'
import type { GeminiCookieCredential } from './geminiAuth'
import { buildGeminiProviderUsage, parseGeminiGraphqlResponse } from './geminiParser'
import {
  formatNetworkError,
  getHeaderValue,
  getSetCookieHeaders,
  netHttpRequest,
  type NetHttpRequestOptions,
  type NetHttpResponse,
  type NetHttpTransport
} from './netHttp'

// Public UsagePageQuery persisted query used by https://gemini.google.com/usage
const GEMINI_USAGE_QUERY_SIGNATURE = '2/dWbCvkVB0X16r9NPnxifeOAAqdCqMf0xeWvau9yPy7g='
const GEMINI_USAGE_QUERY_VARIABLES = JSON.stringify({
  g1Request: { entrypoints: ['GEMINI_USAGE_SETTINGS_UPGRADE_BANNER'] },
  workspaceRequest: { recommendationsForSurfaceRequests: [] }
})
const GOOGLE_ROTATE_COOKIES_URL = 'https://accounts.google.com/RotateCookies'
const GOOGLE_ROTATE_COOKIES_BODY = '[000,"-0000000000000000000"]'

/**
 * `__Secure-1PSIDTS` is short-lived. Rotating only *after* a failure is too late: once it has
 * expired, RotateCookies itself is usually refused (401) and the session is lost. Rotate it
 * proactively before it expires (reference client gemini-webapi uses a 600s timer).
 */
export const GEMINI_PROACTIVE_ROTATE_INTERVAL_MS = 9 * 60_000
/** Never call RotateCookies more than once per minute (avoids 429 from accounts.google.com). */
export const GEMINI_MIN_ROTATE_GAP_MS = 60_000

const GEMINI_COOKIE_RECOVERY_HINT =
  ' Windows Chrome/Edge에서 복사한 Google 쿠키는 기기 바인딩(DBSC) 때문에 앱에서 갱신할 수 없어 빨리 만료됩니다. ' +
  '설정의 [앱에서 Google 로그인]으로 연결하면 앱이 세션을 직접 유지합니다.'
const GEMINI_PARTITION_RECOVERY_HINT =
  ' 설정에서 [앱에서 Google 로그인]을 눌러 다시 로그인해 주세요.'

function getPrimarySessionId(cookieHeader: string): string | null {
  for (const [name, value] of parseCookieHeaderPairs(cookieHeader)) {
    if (name === '__Secure-1PSID') return value
  }
  return null
}

export function buildGeminiUsageGraphqlUrl(authUserIndex?: number): string {
  const userPrefix =
    typeof authUserIndex === 'number' && Number.isInteger(authUserIndex) && authUserIndex > 0
      ? `/u/${authUserIndex}`
      : ''
  return (
    `https://gemini.google.com${userPrefix}/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery` +
    `?query_signature=${encodeURIComponent(GEMINI_USAGE_QUERY_SIGNATURE)}` +
    `&variables=${encodeURIComponent(GEMINI_USAGE_QUERY_VARIABLES)}`
  )
}

function makeAuthRequiredResult(
  message: string,
  httpStatus?: number,
  diagnostic?: string
): ProviderCollectResult {
  const usage: ProviderUsage = {
    id: 'gemini',
    status: 'auth_required',
    sessionRemainingPct: null,
    sessionResetAt: null,
    weeklyRemainingPct: null,
    weeklyResetAt: null,
    updatedAt: Date.now(),
    errorMessage: message
  }
  return {
    usage,
    strategy: 'auth_check',
    httpStatus,
    diagnostic: diagnostic ?? message
  }
}

function makeErrorResult(
  message: string,
  options?: { httpStatus?: number; rateLimited?: boolean; diagnostic?: string }
): ProviderCollectResult {
  const usage: ProviderUsage = {
    id: 'gemini',
    status: 'error',
    sessionRemainingPct: null,
    sessionResetAt: null,
    weeklyRemainingPct: null,
    weeklyResetAt: null,
    updatedAt: Date.now(),
    errorMessage: message
  }
  return {
    usage,
    strategy: 'session_fetch',
    httpStatus: options?.httpStatus,
    rateLimited: options?.rateLimited,
    diagnostic: options?.diagnostic ?? message
  }
}

function isHttpAuthFailure(status: number): boolean {
  return (status >= 300 && status < 400) || status === 401 || status === 403
}

function formatRedirectHost(response: NetHttpResponse): string {
  const location = response.redirectUrl ?? getHeaderValue(response.headers, 'location')
  if (!location) return ''
  try {
    return ` -> ${new URL(location, 'https://gemini.google.com').host}`
  } catch {
    return ''
  }
}

/**
 * Access to the in-app Google login made in the `persist:gemini` partition (login window).
 * Cookies live in Chromium's own jar, so rotation `Set-Cookie`s are stored natively.
 */
export interface GeminiPartitionAccess {
  /** `__Secure-1PSID` currently stored in the partition, or null when not signed in. */
  getSessionId: () => Promise<string | null>
  /** Transport whose requests send/store cookies through the partition's session. */
  transport: NetHttpTransport
}

export async function resolveGeminiAuthSource(
  getImportedCookie: () => GeminiCookieCredential | null,
  getPartitionSessionId?: () => Promise<string | null>
): Promise<ProviderAuthSource> {
  if (getPartitionSessionId && (await getPartitionSessionId())) return 'browser_partition'
  return getImportedCookie() ? 'imported_cookie' : 'none'
}

type GeminiAccessKind = 'browser_partition' | 'imported_cookie'

interface GeminiSessionAccess {
  kind: GeminiAccessKind
  sessionKey: string | null
  authUserIndex?: number
  /** Sends a request with this session's cookies; returns cookie names the response changed. */
  send: (
    req: Omit<NetHttpRequestOptions, 'session'>
  ) => Promise<{ response: NetHttpResponse; updatedNames: string[] }>
}

function listSetCookieNames(response: NetHttpResponse): string[] {
  const names: string[] = []
  for (const line of getSetCookieHeaders(response.headers)) {
    const parsed = parseSetCookieNameValue(line)
    if (parsed && !parsed.expired && !names.includes(parsed.name)) names.push(parsed.name)
  }
  return names
}

export function createGeminiAdapter(
  getImportedCookie: () => GeminiCookieCredential | null,
  saveImportedCookie?: (credential: GeminiCookieCredential) => void,
  transport: NetHttpTransport = netHttpRequest,
  now: () => number = Date.now,
  partition?: GeminiPartitionAccess
): ProviderAdapter {
  // Rotation bookkeeping, reset whenever the session identity (source + __Secure-1PSID) changes
  const rotationState: { key: string | null; scheduleBaseAt: number; lastAttemptAt: number } = {
    key: null,
    scheduleBaseAt: 0,
    lastAttemptAt: 0
  }

  const makeImportedAccess = (initial: GeminiCookieCredential): GeminiSessionAccess => {
    let current = initial
    return {
      kind: 'imported_cookie',
      sessionKey: getPrimarySessionId(initial.cookieHeader),
      authUserIndex: initial.authUserIndex,
      send: async (req) => {
        const response = await transport({
          ...req,
          headers: { ...req.headers, Cookie: current.cookieHeader }
        })
        const merged = mergeSetCookieHeaders(
          current.cookieHeader,
          getSetCookieHeaders(response.headers)
        )
        if (merged.updatedNames.length > 0) {
          current = { ...current, cookieHeader: merged.cookieHeader }
          saveImportedCookie?.(current)
        }
        return { response, updatedNames: merged.updatedNames }
      }
    }
  }

  const makePartitionAccess = (
    access: GeminiPartitionAccess,
    sessionId: string
  ): GeminiSessionAccess => ({
    kind: 'browser_partition',
    sessionKey: sessionId,
    send: async (req) => {
      const response = await access.transport(req)
      return { response, updatedNames: listSetCookieNames(response) }
    }
  })

  const executeUsageQuery = async (access: GeminiSessionAccess): Promise<NetHttpResponse> => {
    const refererUrl = access.authUserIndex
      ? `https://gemini.google.com/u/${access.authUserIndex}/usage`
      : 'https://gemini.google.com/usage'

    const requestOptions = {
      url: buildGeminiUsageGraphqlUrl(access.authUserIndex),
      method: 'GET' as const,
      redirect: 'manual' as const,
      headers: {
        Accept: 'application/json',
        Referer: refererUrl
      },
      timeoutMs: 12_000
    }

    try {
      return (await access.send(requestOptions)).response
    } catch (firstErr) {
      // Retry once after a brief pause for transient Windows socket / DNS blips
      await delay(300)
      try {
        return (await access.send(requestOptions)).response
      } catch {
        throw firstErr
      }
    }
  }

  /**
   * Renews Google's short-lived `__Secure-1PSIDTS` / `__Secure-3PSIDTS` cookies via
   * `accounts.google.com/RotateCookies` so sessions self-heal instead of expiring.
   */
  const tryRotateGoogleCookies = async (
    access: GeminiSessionAccess
  ): Promise<{ rotated: boolean; updatedNames: string[]; status?: number }> => {
    try {
      const { response, updatedNames } = await access.send({
        url: GOOGLE_ROTATE_COOKIES_URL,
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://gemini.google.com',
          Referer: 'https://gemini.google.com/'
        },
        body: GOOGLE_ROTATE_COOKIES_BODY,
        timeoutMs: 10_000
      })
      const ok = response.status >= 200 && response.status < 300
      return { rotated: ok && updatedNames.length > 0, updatedNames, status: response.status }
    } catch {
      return { rotated: false, updatedNames: [] }
    }
  }

  return {
    id: 'gemini',

    collect(): Promise<ProviderCollectResult> {
      return runSingleFlightCollection('gemini', async () => {
        let access: GeminiSessionAccess | null = null
        try {
          const partitionSessionId = partition ? await partition.getSessionId() : null
          if (partition && partitionSessionId) {
            access = makePartitionAccess(partition, partitionSessionId)
          }
        } catch {
          // Fall through to the imported cookie when the partition cannot be read
        }
        if (!access) {
          const imported = getImportedCookie()
          if (imported) access = makeImportedAccess(imported)
        }
        if (!access) {
          return makeAuthRequiredResult(
            'Gemini 연결이 필요합니다. 설정에서 [앱에서 Google 로그인]을 진행하거나 브라우저 쿠키(Copy as cURL)를 붙여넣어 주세요.'
          )
        }

        const isPartition = access.kind === 'browser_partition'
        const sourceLabel = isPartition ? 'app_login' : 'cookie'
        const recoveryHint = isPartition
          ? GEMINI_PARTITION_RECOVERY_HINT
          : GEMINI_COOKIE_RECOVERY_HINT

        try {
          const authUserLabel = access.authUserIndex ? `u/${access.authUserIndex}` : 'u/0'

          const rotatedNames: string[] = []
          let rotateNote = ''

          const identity = `${access.kind}:${access.sessionKey ?? ''}`
          if (identity !== rotationState.key) {
            // New session: its 1PSIDTS was just issued, so schedule from now
            rotationState.key = identity
            rotationState.scheduleBaseAt = now()
            rotationState.lastAttemptAt = 0
          }

          const attemptRotation = async (): Promise<boolean> => {
            rotationState.lastAttemptAt = now()
            const rotation = await tryRotateGoogleCookies(access!)
            if (rotation.rotated) {
              rotationState.scheduleBaseAt = now()
              for (const name of rotation.updatedNames) {
                if (!rotatedNames.includes(name)) rotatedNames.push(name)
              }
              rotateNote = ''
              return true
            }
            rotateNote =
              rotation.status !== undefined
                ? `, rotate=${rotation.status}`
                : ', rotate=network_error'
            return false
          }

          // Proactive rotation: renew 1PSIDTS before Google expires it
          if (now() - rotationState.scheduleBaseAt >= GEMINI_PROACTIVE_ROTATE_INTERVAL_MS) {
            await attemptRotation()
          }

          let response = await executeUsageQuery(access)

          let parsedOutcome =
            response.status >= 200 && response.status < 300
              ? parseGeminiGraphqlResponse(response.body)
              : null

          const needsCookieRescue =
            isHttpAuthFailure(response.status) || parsedOutcome?.kind === 'auth_required'

          if (
            needsCookieRescue &&
            now() - rotationState.lastAttemptAt >= GEMINI_MIN_ROTATE_GAP_MS
          ) {
            if (await attemptRotation()) {
              response = await executeUsageQuery(access)
              parsedOutcome =
                response.status >= 200 && response.status < 300
                  ? parseGeminiGraphqlResponse(response.body)
                  : null
            }
          }

          // Redirects (3xx -> accounts.google.com) or 401/403 mean expired/invalid Google cookies
          if (isHttpAuthFailure(response.status)) {
            const redirectHost = formatRedirectHost(response)
            return makeAuthRequiredResult(
              (isPartition
                ? '앱 내 Google 로그인 세션이 만료되었습니다.'
                : 'Gemini 브라우저 쿠키가 만료되었거나 유효하지 않습니다.') + recoveryHint,
              response.status,
              `Gemini 인증 실패 (HTTP ${response.status}, ${sourceLabel}, ${authUserLabel}${redirectHost}${rotateNote})`
            )
          }

          if (response.status === 429) {
            return makeErrorResult(
              'Gemini 요청 제한(429)이 감지되었습니다. 잠시 후 자동으로 다시 시도합니다.',
              { httpStatus: 429, rateLimited: true }
            )
          }

          if (response.status >= 500) {
            return makeErrorResult(
              `Gemini 서버가 일시적으로 응답하지 않습니다 (HTTP ${response.status}).`,
              { httpStatus: response.status }
            )
          }

          if (response.status < 200 || response.status >= 300) {
            return makeErrorResult(`Gemini 사용량 조회 실패 (HTTP ${response.status}).`, {
              httpStatus: response.status
            })
          }

          const outcome = parsedOutcome ?? parseGeminiGraphqlResponse(response.body)

          if (outcome.kind === 'auth_required') {
            return makeAuthRequiredResult(
              'Gemini 로그인 세션이 만료되었습니다.' + recoveryHint,
              response.status,
              `Gemini 세션 만료 (viewer=null, ${sourceLabel}, ${authUserLabel}${rotateNote})`
            )
          }

          if (outcome.kind === 'no_windows') {
            return makeErrorResult(
              '이 Google 계정에서 표시할 Gemini 사용량 한도 구간을 찾지 못했습니다. (AI Pro/Ultra 구독 계정인지 확인해 주세요.)',
              { httpStatus: response.status }
            )
          }

          if (outcome.kind === 'invalid') {
            return makeErrorResult(
              'Gemini 사용량 응답 형식이 변경되었거나 해석에 실패했습니다.',
              { httpStatus: response.status }
            )
          }

          const rotationSuffix =
            rotatedNames.length > 0 ? ` · 쿠키 자동 갱신(${rotatedNames.join(', ')})` : ''

          return {
            usage: buildGeminiProviderUsage(outcome.parsed),
            strategy: 'session_fetch',
            httpStatus: response.status,
            diagnostic: `Gemini GraphQL 직접 조회 완료 (${outcome.parsed.subscriptionTier ?? 'unknown'}, ${sourceLabel})${rotationSuffix}`
          }
        } catch (err) {
          const msg = formatNetworkError(err)
          return makeErrorResult(`Gemini 조회 중 네트워크 오류: ${msg}`, { diagnostic: msg })
        }
      })
    }
  }
}
