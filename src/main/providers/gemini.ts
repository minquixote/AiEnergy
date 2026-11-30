import type { ProviderAuthSource, ProviderUsage } from '../../shared/types'
import { delay, runSingleFlightCollection, type ProviderAdapter, type ProviderCollectResult } from './base'
import { mergeSetCookieHeaders, parseCookieHeaderPairs } from './cookieMerge'
import type { GeminiCookieCredential } from './geminiAuth'
import type { GeminiBridgeReport } from './geminiBridge'
import {
  buildGeminiProviderUsage,
  parseGeminiGraphqlResponse,
  type GeminiGraphqlParseOutcome
} from './geminiParser'
import {
  formatNetworkError,
  getHeaderValue,
  getSetCookieHeaders,
  netHttpRequest,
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
  '설정의 Gemini [Chrome 확장 연동]을 사용하면 Chrome이 세션을 직접 유지합니다.'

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

/** Read access to the latest report posted by the Chrome extension bridge. */
export interface GeminiBridgeSource {
  getLatestReport: () => GeminiBridgeReport | null
  /** Reports older than this are ignored (Chrome closed / extension disabled). */
  getMaxAgeMs: () => number
}

export function resolveGeminiAuthSource(
  getImportedCookie: () => GeminiCookieCredential | null,
  hasFreshBridgeReport?: () => boolean
): ProviderAuthSource {
  if (hasFreshBridgeReport?.()) return 'browser_extension'
  return getImportedCookie() ? 'imported_cookie' : 'none'
}

interface GeminiResultContext {
  authFailureMessage: string
  sessionExpiredMessage: string
  /** Appended to diagnostics, e.g. "cookie, u/0, rotate=401" */
  diagnosticLabel: string
  redirectHost?: string
  successSuffix?: string
}

/** Maps an HTTP status + GraphQL body to a collect result (shared by cookie and extension paths). */
function buildGeminiResult(
  status: number,
  body: string,
  parsedOutcome: GeminiGraphqlParseOutcome | null,
  ctx: GeminiResultContext
): ProviderCollectResult {
  // Redirects (3xx -> accounts.google.com) or 401/403 mean an expired/invalid Google session
  if (isHttpAuthFailure(status)) {
    return makeAuthRequiredResult(
      ctx.authFailureMessage,
      status,
      `Gemini 인증 실패 (HTTP ${status}, ${ctx.diagnosticLabel}${ctx.redirectHost ?? ''})`
    )
  }

  if (status === 429) {
    return makeErrorResult(
      'Gemini 요청 제한(429)이 감지되었습니다. 잠시 후 자동으로 다시 시도합니다.',
      { httpStatus: 429, rateLimited: true }
    )
  }

  if (status >= 500) {
    return makeErrorResult(`Gemini 서버가 일시적으로 응답하지 않습니다 (HTTP ${status}).`, {
      httpStatus: status
    })
  }

  if (status < 200 || status >= 300) {
    return makeErrorResult(`Gemini 사용량 조회 실패 (HTTP ${status}).`, { httpStatus: status })
  }

  const outcome = parsedOutcome ?? parseGeminiGraphqlResponse(body)

  if (outcome.kind === 'auth_required') {
    return makeAuthRequiredResult(
      ctx.sessionExpiredMessage,
      status,
      `Gemini 세션 만료 또는 권한 없음 (viewer=null 또는 getUsageInfo 권한 오류, ${ctx.diagnosticLabel})`
    )
  }

  if (outcome.kind === 'no_windows') {
    return makeErrorResult(
      '이 Google 계정에서 표시할 Gemini 사용량 한도 구간을 찾지 못했습니다. (AI Pro/Ultra 구독 계정인지 확인해 주세요.)',
      { httpStatus: status }
    )
  }

  if (outcome.kind === 'invalid') {
    return makeErrorResult('Gemini 사용량 응답 형식이 변경되었거나 해석에 실패했습니다.', {
      httpStatus: status
    })
  }

  return {
    usage: buildGeminiProviderUsage(outcome.parsed),
    strategy: 'session_fetch',
    httpStatus: status,
    diagnostic: `Gemini GraphQL 조회 완료 (${outcome.parsed.subscriptionTier ?? 'unknown'}, ${ctx.diagnosticLabel})${ctx.successSuffix ?? ''}`
  }
}

/** Converts a report from the Chrome extension bridge into a collect result. */
export function buildGeminiResultFromBridgeReport(report: GeminiBridgeReport): ProviderCollectResult {
  const label = `chrome_ext, u/${report.authUser}${report.extensionVersion ? `, ext v${report.extensionVersion}` : ''}`
  if (report.error || report.httpStatus === 0) {
    const reason = report.error ?? '네트워크 오류'
    return makeErrorResult(`Chrome 확장이 Gemini 사용량을 가져오지 못했습니다: ${reason}`, {
      diagnostic: `Gemini 확장 조회 실패 (${label}): ${reason}`
    })
  }
  const result = buildGeminiResult(report.httpStatus, report.body, null, {
    authFailureMessage:
      'Chrome에서 Gemini에 로그인되어 있지 않거나 세션이 만료되었습니다. Chrome에서 gemini.google.com을 열어 로그인 상태를 확인해 주세요. (다른 Google 계정이면 확장 아이콘에서 계정 번호를 선택)',
    sessionExpiredMessage:
      'Chrome에서 Gemini 사용량을 볼 권한이 없습니다. Chrome에서 gemini.google.com에 AI Pro/Ultra 계정으로 로그인되어 있는지 확인해 주세요. (여러 계정이면 확장 아이콘에서 계정 번호를 선택)',
    diagnosticLabel: label
  })
  return { ...result, strategy: 'browser_extension' }
}

export function createGeminiAdapter(
  getImportedCookie: () => GeminiCookieCredential | null,
  saveImportedCookie?: (credential: GeminiCookieCredential) => void,
  transport: NetHttpTransport = netHttpRequest,
  now: () => number = Date.now,
  bridge?: GeminiBridgeSource
): ProviderAdapter {
  // Per-session rotation bookkeeping (reset whenever a different __Secure-1PSID is imported)
  const rotationState: { psid: string | null; scheduleBaseAt: number; lastAttemptAt: number } = {
    psid: null,
    scheduleBaseAt: 0,
    lastAttemptAt: 0
  }

  const persistMergedCookies = (
    cred: GeminiCookieCredential,
    response: NetHttpResponse
  ): { cred: GeminiCookieCredential; updatedNames: string[] } => {
    const merged = mergeSetCookieHeaders(cred.cookieHeader, getSetCookieHeaders(response.headers))
    if (merged.updatedNames.length === 0) {
      return { cred, updatedNames: [] }
    }
    const updatedCred: GeminiCookieCredential = {
      ...cred,
      cookieHeader: merged.cookieHeader
    }
    saveImportedCookie?.(updatedCred)
    return { cred: updatedCred, updatedNames: merged.updatedNames }
  }

  const executeUsageQuery = async (cred: GeminiCookieCredential): Promise<NetHttpResponse> => {
    const refererUrl = cred.authUserIndex
      ? `https://gemini.google.com/u/${cred.authUserIndex}/usage`
      : 'https://gemini.google.com/usage'

    const requestOptions = {
      url: buildGeminiUsageGraphqlUrl(cred.authUserIndex),
      method: 'GET' as const,
      redirect: 'manual' as const,
      headers: {
        Accept: 'application/json',
        Referer: refererUrl,
        Cookie: cred.cookieHeader
      },
      timeoutMs: 12_000
    }

    try {
      return await transport(requestOptions)
    } catch (firstErr) {
      // Retry once after a brief pause for transient Windows socket / DNS blips
      await delay(300)
      try {
        return await transport(requestOptions)
      } catch {
        throw firstErr
      }
    }
  }

  /**
   * Attempts to renew Google's short-lived `__Secure-1PSIDTS` / `__Secure-3PSIDTS` cookies
   * via `accounts.google.com/RotateCookies` so imported sessions self-heal instead of expiring.
   */
  const tryRotateGoogleCookies = async (
    cred: GeminiCookieCredential
  ): Promise<{ rotated: boolean; cred: GeminiCookieCredential; updatedNames: string[]; status?: number }> => {
    try {
      const rotateRes = await transport({
        url: GOOGLE_ROTATE_COOKIES_URL,
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://gemini.google.com',
          Referer: 'https://gemini.google.com/',
          Cookie: cred.cookieHeader
        },
        body: GOOGLE_ROTATE_COOKIES_BODY,
        timeoutMs: 10_000
      })

      if (rotateRes.status >= 200 && rotateRes.status < 300) {
        const merged = persistMergedCookies(cred, rotateRes)
        return {
          rotated: merged.updatedNames.length > 0,
          cred: merged.cred,
          updatedNames: merged.updatedNames,
          status: rotateRes.status
        }
      }
      return { rotated: false, cred, updatedNames: [], status: rotateRes.status }
    } catch {
      return { rotated: false, cred, updatedNames: [] }
    }
  }

  return {
    id: 'gemini',

    collect(): Promise<ProviderCollectResult> {
      return runSingleFlightCollection('gemini', async () => {
        // Tier 1: Chrome extension bridge (Chrome keeps the device-bound session alive itself)
        const bridgeReport = bridge?.getLatestReport() ?? null
        const bridgeAgeMs = bridgeReport ? now() - bridgeReport.receivedAt : Infinity
        if (bridgeReport && bridge && bridgeAgeMs <= bridge.getMaxAgeMs()) {
          return buildGeminiResultFromBridgeReport(bridgeReport)
        }

        // Tier 2: Cookie pasted from the browser
        let activeCred = getImportedCookie()
        if (!activeCred) {
          if (bridgeReport) {
            const minutes = Math.max(1, Math.round(bridgeAgeMs / 60_000))
            return makeErrorResult(
              `Chrome 확장에서 ${minutes}분째 Gemini 사용량이 오지 않습니다. Chrome이 실행 중인지, 확장 프로그램이 켜져 있는지 확인해 주세요.`,
              { diagnostic: `Gemini 확장 수신 지연 (${minutes}분 전 마지막 수신)` }
            )
          }
          return makeAuthRequiredResult(
            'Gemini 연결이 필요합니다. 설정에서 [Chrome 확장 연동]을 설정하거나 브라우저 쿠키(Copy as cURL)를 붙여넣어 주세요.'
          )
        }

        try {
          const authUserLabel = activeCred.authUserIndex ? `u/${activeCred.authUserIndex}` : 'u/0'

          let rotatedNames: string[] = []
          let rotateNote = ''

          const psid = getPrimarySessionId(activeCred.cookieHeader)
          if (psid !== rotationState.psid) {
            // Newly imported session: its 1PSIDTS was just issued, so schedule from now
            rotationState.psid = psid
            rotationState.scheduleBaseAt = now()
            rotationState.lastAttemptAt = 0
          }

          const attemptRotation = async (): Promise<boolean> => {
            rotationState.lastAttemptAt = now()
            const rotation = await tryRotateGoogleCookies(activeCred!)
            if (rotation.rotated) {
              activeCred = rotation.cred
              rotationState.scheduleBaseAt = now()
              for (const name of rotation.updatedNames) {
                if (!rotatedNames.includes(name)) rotatedNames.push(name)
              }
              rotateNote = ''
              return true
            }
            rotateNote = rotation.status !== undefined ? `, rotate=${rotation.status}` : ', rotate=network_error'
            return false
          }

          // Proactive rotation: renew 1PSIDTS before Google expires it
          if (now() - rotationState.scheduleBaseAt >= GEMINI_PROACTIVE_ROTATE_INTERVAL_MS) {
            await attemptRotation()
          }

          let response = await executeUsageQuery(activeCred)
          activeCred = persistMergedCookies(activeCred, response).cred

          let parsedOutcome =
            response.status >= 200 && response.status < 300
              ? parseGeminiGraphqlResponse(response.body)
              : null

          const needsCookieRescue =
            isHttpAuthFailure(response.status) || parsedOutcome?.kind === 'auth_required'

          if (needsCookieRescue && now() - rotationState.lastAttemptAt >= GEMINI_MIN_ROTATE_GAP_MS) {
            if (await attemptRotation()) {
              response = await executeUsageQuery(activeCred)
              activeCred = persistMergedCookies(activeCred, response).cred
              parsedOutcome =
                response.status >= 200 && response.status < 300
                  ? parseGeminiGraphqlResponse(response.body)
                  : null
            }
          }

          const rotationSuffix =
            rotatedNames.length > 0 ? ` · 쿠키 자동 갱신(${rotatedNames.join(', ')})` : ''

          return buildGeminiResult(response.status, response.body, parsedOutcome, {
            authFailureMessage:
              'Gemini 브라우저 쿠키가 만료되었거나 유효하지 않습니다. 설정에서 gemini.google.com/usage 쿠키를 다시 붙여넣어 주세요.' +
              GEMINI_COOKIE_RECOVERY_HINT,
            sessionExpiredMessage:
              'Gemini 로그인 세션이 만료되었습니다. 설정에서 쿠키를 다시 복사해 붙여넣어 주세요.' +
              GEMINI_COOKIE_RECOVERY_HINT,
            diagnosticLabel: `cookie, ${authUserLabel}${rotateNote}`,
            redirectHost: isHttpAuthFailure(response.status) ? formatRedirectHost(response) : '',
            successSuffix: rotationSuffix
          })
        } catch (err) {
          const msg = formatNetworkError(err)
          return makeErrorResult(`Gemini 조회 중 네트워크 오류: ${msg}`, { diagnostic: msg })
        }
      })
    }
  }
}
