import { describe, expect, it } from 'vitest'
import {
  buildGeminiUsageGraphqlUrl,
  createGeminiAdapter,
  resolveGeminiAuthSource,
  type GeminiBridgeSource
} from './gemini'
import type { GeminiBridgeReport } from './geminiBridge'
import { parseImportedGeminiCookie, type GeminiCookieCredential } from './geminiAuth'
import {
  buildGeminiProviderUsage,
  parseGeminiGraphqlResponse,
  parseGeminiUsageDomText
} from './geminiParser'
import type { NetHttpRequestOptions, NetHttpResponse } from './netHttp'

/**
 * Exact replica of Chromium DevTools `escapeStringWin` in NetworkLogView.ts
 * used by Windows Chrome/Edge "Copy as cURL (cmd)".
 */
function chromiumEscapeStringWin(str: string): string {
  return (
    '^"' +
    str
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/[^a-zA-Z0-9\s_\-:=+~'/.,?;]/g, '^$&')
      .replace(/%(?=[a-zA-Z0-9_])/g, '%^') +
    '^"'
  )
}

describe('parseImportedGeminiCookie', () => {
  it('extracts Cookie header from Chrome DevTools Copy as cURL (-b and -H variants)', () => {
    const curlB = `curl 'https://gemini.google.com/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery' \\
      -H 'accept: application/json' \\
      -b '__Secure-1PSID=abc123; __Secure-1PSIDTS=def456; NID=789'`

    const res1 = parseImportedGeminiCookie(curlB)
    expect(res1.ok).toBe(true)
    expect(res1.credential?.cookieHeader).toBe('__Secure-1PSID=abc123; __Secure-1PSIDTS=def456; NID=789')

    const curlH = `curl "https://gemini.google.com/usage" -H "cookie: SID=xyz; SAPISID=999"`
    const res2 = parseImportedGeminiCookie(curlH)
    expect(res2.ok).toBe(true)
    expect(res2.credential?.cookieHeader).toBe('SID=xyz; SAPISID=999')
  })

  it('accepts raw Cookie header and rejects unrelated text without Google session cookies', () => {
    const raw = 'Cookie: __Secure-1PSID=token_val; HSID=abc'
    expect(parseImportedGeminiCookie(raw).ok).toBe(true)
    expect(parseImportedGeminiCookie(raw).credential?.cookieHeader).toBe(
      '__Secure-1PSID=token_val; HSID=abc'
    )

    expect(parseImportedGeminiCookie('foo=bar; baz=1').ok).toBe(false)
    expect(parseImportedGeminiCookie('').ok).toBe(false)
  })

  it('extracts cookies from Windows Chrome/Edge Copy as cURL (cmd) and Copy as PowerShell', () => {
    const winCmd = `curl ^"https://gemini.google.com/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery^" ^
  -H ^"accept: application/json^" ^
  -b ^"__Secure-1PSID=win_abc^; __Secure-1PSIDTS=win_def^; NID=511^"`

    const cmdRes = parseImportedGeminiCookie(winCmd)
    expect(cmdRes.ok).toBe(true)
    expect(cmdRes.credential?.cookieHeader).toBe(
      '__Secure-1PSID=win_abc; __Secure-1PSIDTS=win_def; NID=511'
    )

    const winPs = `$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$session.Cookies.Add((New-Object System.Net.Cookie("__Secure-1PSID", "ps_token1", "/", ".google.com")))
$session.Cookies.Add((New-Object System.Net.Cookie("SAPISID", "ps_\`"quoted\`"", "/", ".google.com")))
Invoke-WebRequest -UseBasicParsing -Uri "https://gemini.google.com/usage" -WebSession $session`

    const psRes = parseImportedGeminiCookie(winPs)
    expect(psRes.ok).toBe(true)
    expect(psRes.credential?.cookieHeader).toBe('__Secure-1PSID=ps_token1; SAPISID=ps_"quoted"')
  })

  it('roundtrips real Chromium escapeStringWin cookies containing %XX (^%^3D), quotes (^\\^"), carets, and symbols', () => {
    const originalCookie =
      'PREF="f6=400&tz=Asia.Seoul"; NID=520=abc%3Ddef%2Fghi; AEC=AQTF6!#$@[]{}()~; ' +
      '__Secure-1PSID=g.a000^caret; __Secure-1PSIDTS=sidts-%%3D-%^3; ' +
      'COMPASS=a\\b; ESC=foo\\"bar; TAIL=end\\'

    const winCurl = [
      `curl ${chromiumEscapeStringWin('https://gemini.google.com/usage')} ^`,
      `  -H ${chromiumEscapeStringWin('sec-ch-ua: "Google Chrome";v="142"')} ^`,
      `  -b ${chromiumEscapeStringWin(originalCookie)} ^`,
      `  -H ${chromiumEscapeStringWin('user-agent: Mozilla/5.0')}`
    ].join('\r\n')

    const res = parseImportedGeminiCookie(winCurl)
    expect(res.ok).toBe(true)
    expect(res.credential?.cookieHeader).toBe(originalCookie)
  })

  it('supports Chrome Copy as cURL (bash) ANSI-C $\'...\' quoting, Copy as fetch, and multi-line Request Headers', () => {
    const bashAnsiC = `curl 'https://gemini.google.com/usage' \\
  -b $'__Secure-1PSID=tok_1; NOTE=it\\'s_ok; SID=sid_2'`
    const ansiRes = parseImportedGeminiCookie(bashAnsiC)
    expect(ansiRes.ok).toBe(true)
    expect(ansiRes.credential?.cookieHeader).toBe("__Secure-1PSID=tok_1; NOTE=it's_ok; SID=sid_2")

    const fetchNode = `fetch("https://gemini.google.com/usage", {
  "headers": {
    "accept": "text/html",
    "cookie": "__Secure-1PSID=f_1; PREF=\\"tz=Seoul\\"; SAPISID=f_2"
  },
  "method": "GET"
});`
    const fetchRes = parseImportedGeminiCookie(fetchNode)
    expect(fetchRes.ok).toBe(true)
    expect(fetchRes.credential?.cookieHeader).toBe(
      '__Secure-1PSID=f_1; PREF="tz=Seoul"; SAPISID=f_2'
    )

    const rawHeaders = [
      ':authority: gemini.google.com',
      ':method: GET',
      ':path: /usage',
      ':scheme: https',
      'accept: text/html',
      'cookie: __Secure-1PSID=hdr_1; __Secure-1PSIDTS=hdr_2; NID=520=abc%3D',
      'user-agent: Mozilla/5.0'
    ].join('\r\n')
    const headersRes = parseImportedGeminiCookie(rawHeaders)
    expect(headersRes.ok).toBe(true)
    expect(headersRes.credential?.cookieHeader).toBe(
      '__Secure-1PSID=hdr_1; __Secure-1PSIDTS=hdr_2; NID=520=abc%3D'
    )
  })

  it('detects Google multi-account /u/N/ index from copied Gemini requests and builds matching GraphQL URL', () => {
    const multiAccountCurl = `curl ^"https://gemini.google.com/u/1/usage^" ^
  -b ^"__Secure-1PSID=acct1_tok; __Secure-1PSIDTS=acct1_ts^"`
    const res = parseImportedGeminiCookie(multiAccountCurl)
    expect(res.ok).toBe(true)
    expect(res.credential?.authUserIndex).toBe(1)

    expect(buildGeminiUsageGraphqlUrl()).toContain(
      'https://gemini.google.com/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery'
    )
    expect(buildGeminiUsageGraphqlUrl(1)).toContain(
      'https://gemini.google.com/u/1/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery'
    )
  })

  it('rejects non-ASCII garbage inside Cookie header before fetch throws ByteString errors', () => {
    const invalid = '__Secure-1PSID=abc; 한글쿠키=값'
    const res = parseImportedGeminiCookie(invalid)
    expect(res.ok).toBe(false)
    expect(res.error).toContain('지원되지 않는 문자')
  })
})

describe('parseGeminiGraphqlResponse', () => {
  it('strips Google XSSI prefix and converts 0..1 percentageUsed fractions into remaining %', () => {
    const body = `)]}'\n${JSON.stringify([
      {
        data: {
          viewer: {
            rpcs: {
              getUsageInfo: {
                subscriptionTier: 'TIER1',
                pools: [
                  {
                    poolType: 'GXU_FIVE_HOURLY',
                    percentageUsed: 0.71,
                    gxu: { windowRefreshesAt: '2026-11-25T05:43:00Z' }
                  },
                  {
                    poolType: 'GXU_WEEKLY',
                    percentageUsed: 0.04,
                    gxu: { windowRefreshesAt: '2026-12-01T12:43:00Z' }
                  }
                ]
              }
            }
          }
        }
      }
    ])}`

    const outcome = parseGeminiGraphqlResponse(body)
    expect(outcome.kind).toBe('ok')
    if (outcome.kind === 'ok') {
      expect(outcome.parsed.sessionRemainingPct).toBe(29)
      expect(outcome.parsed.sessionResetAt).toBe('2026-11-25T05:43:00.000Z')
      expect(outcome.parsed.weeklyRemainingPct).toBe(96)
      expect(outcome.parsed.weeklyResetAt).toBe('2026-12-01T12:43:00.000Z')
      expect(outcome.parsed.subscriptionTier).toBe('TIER1')

      const usage = buildGeminiProviderUsage(outcome.parsed, 1_780_000_000_000)
      expect(usage.id).toBe('gemini')
      expect(usage.status).toBe('ok')
      expect(usage.planName).toBe('Pro')
    }
  })

  it('handles 0% used cleanly as 100% remaining and flags viewer=null or HTML as auth_required', () => {
    const zeroBody = JSON.stringify([
      {
        data: {
          viewer: {
            rpcs: {
              getUsageInfo: {
                pools: [
                  {
                    poolType: 'GXU_FIVE_HOURLY',
                    percentageUsed: 0,
                    gxu: { windowRefreshesAt: '2026-11-25T05:00:00Z' }
                  }
                ]
              }
            }
          }
        }
      }
    ])
    const zeroOutcome = parseGeminiGraphqlResponse(zeroBody)
    expect(zeroOutcome.kind).toBe('ok')
    if (zeroOutcome.kind === 'ok') {
      expect(zeroOutcome.parsed.sessionRemainingPct).toBe(100)
    }

    expect(parseGeminiGraphqlResponse('[{"data":{"viewer":null}}]').kind).toBe('auth_required')
    expect(parseGeminiGraphqlResponse('<!doctype html><html>Sign in</html>').kind).toBe('auth_required')
  })
})

describe('parseGeminiUsageDomText', () => {
  it('parses English and Korean gemini.google.com/usage page copy', () => {
    const enText = `
      Usage limits — PRO
      Current usage
      29% used
      Resets at 1:43 PM

      Weekly limit
      4% used
      Resets Oct 21 at 12:43 PM
    `
    const parsedEn = parseGeminiUsageDomText(enText)
    expect(parsedEn?.sessionRemainingPct).toBe(71)
    expect(parsedEn?.sessionResetAt).toBe('1:43 PM')
    expect(parsedEn?.weeklyRemainingPct).toBe(96)
    expect(parsedEn?.weeklyResetAt).toBe('Oct 21 at 12:43 PM')
    expect(parsedEn?.subscriptionTier).toBe('PRO')
    expect(buildGeminiProviderUsage(parsedEn!, 1_780_000_000_000).planName).toBe('Pro')
  })
})

describe('parseGeminiGraphqlResponse signed-out responses', () => {
  // Shape observed from a real signed-out Chromium request (HTTP 200, no XSSI prefix)
  const signedOutBody = JSON.stringify([
    {
      data: {
        viewer: {
          rpcs: {
            getUserStatus: { featureGates: ['CAN_ENROLL_IN_AUREUS'] },
            getUsageInfo: null,
            id: 'ViewerRpcs__viewer_rpcs_v1',
            getG1Interventions: null
          }
        }
      },
      errors: [
        {
          message: 'The caller does not have permission',
          errorType: 'DATA_FETCHING_EXCEPTION',
          path: ['viewer', 'rpcs', 'getUsageInfo'],
          extensions: { status: { code: 7, message: 'The caller does not have permission' } }
        }
      ]
    }
  ])

  it('treats getUsageInfo permission errors as auth_required instead of a schema change', () => {
    expect(parseGeminiGraphqlResponse(signedOutBody).kind).toBe('auth_required')
  })

  it('still reports unrelated missing usage data as invalid', () => {
    const body = JSON.stringify([{ data: { viewer: { rpcs: { getUsageInfo: null } } } }])
    expect(parseGeminiGraphqlResponse(body).kind).toBe('invalid')
  })
})

describe('createGeminiAdapter self-healing & transport resilience', () => {
  const validGraphqlBody = `)]}'\n${JSON.stringify([
    {
      data: {
        viewer: {
          rpcs: {
            getUsageInfo: {
              subscriptionTier: 'TIER1',
              pools: [
                {
                  poolType: 'GXU_FIVE_HOURLY',
                  percentageUsed: 0.21,
                  gxu: { windowRefreshesAt: '2026-11-27T05:00:00Z' }
                },
                {
                  poolType: 'GXU_WEEKLY',
                  percentageUsed: 0.03,
                  gxu: { windowRefreshesAt: '2026-12-01T12:00:00Z' }
                }
              ]
            }
          }
        }
      }
    }
  ])}`

  it('auto-rotates stale __Secure-1PSIDTS via accounts.google.com/RotateCookies, persists updated cookie, and retries seamlessly', async () => {
    let stored: GeminiCookieCredential = {
      cookieHeader: '__Secure-1PSID=psid_ok; __Secure-1PSIDTS=stale_ts; SID=sid_ok',
      source: 'imported_cookie'
    }
    const calls: NetHttpRequestOptions[] = []

    const adapter = createGeminiAdapter(
      () => stored,
      (next) => {
        stored = next
      },
      async (req): Promise<NetHttpResponse> => {
        calls.push(req)
        if (req.url.includes('RotateCookies')) {
          return {
            status: 200,
            headers: {
              'set-cookie': ['__Secure-1PSIDTS=fresh_ts_2026; Path=/; Secure; HttpOnly']
            },
            body: '["fresh"]'
          }
        }
        // First executeQuery returns 302 redirect to accounts.google.com due to stale 1PSIDTS
        if (req.headers?.Cookie?.includes('stale_ts')) {
          return {
            status: 302,
            headers: { location: 'https://accounts.google.com/ServiceLogin' },
            body: '',
            redirectUrl: 'https://accounts.google.com/ServiceLogin'
          }
        }
        // Retry with fresh_ts_2026 succeeds and returns passive Set-Cookie update
        return {
          status: 200,
          headers: {
            'set-cookie': ['__Secure-1PSIDCC=cc_updated; Path=/; Secure']
          },
          body: validGraphqlBody
        }
      }
    )

    const result = await adapter.collect()
    expect(result.usage.status).toBe('ok')
    expect(result.usage.sessionRemainingPct).toBe(79)
    expect(result.usage.weeklyRemainingPct).toBe(97)
    expect(result.diagnostic).toContain('쿠키 자동 갱신(__Secure-1PSIDTS)')
    expect(calls).toHaveLength(3)
    expect(calls[1].url).toBe('https://accounts.google.com/RotateCookies')
    expect(calls[1].method).toBe('POST')
    expect(stored.cookieHeader).toContain('__Secure-1PSIDTS=fresh_ts_2026')
    expect(stored.cookieHeader).toContain('__Secure-1PSIDCC=cc_updated')
  })

  it('retries once on transient network socket failure and surfaces cause details when persistent', async () => {
    const stored: GeminiCookieCredential = {
      cookieHeader: '__Secure-1PSID=psid_ok; __Secure-1PSIDTS=valid_ts',
      source: 'imported_cookie'
    }
    let attempt = 0

    const recoveringAdapter = createGeminiAdapter(
      () => stored,
      undefined,
      async (): Promise<NetHttpResponse> => {
        attempt += 1
        if (attempt === 1) {
          throw new Error('net::ERR_CONNECTION_RESET')
        }
        return { status: 200, headers: {}, body: validGraphqlBody }
      }
    )

    const recovered = await recoveringAdapter.collect()
    expect(recovered.usage.status).toBe('ok')
    expect(attempt).toBe(2)

    const failingAdapter = createGeminiAdapter(
      () => stored,
      undefined,
      async (): Promise<NetHttpResponse> => {
        const err = new TypeError('fetch failed') as Error & { cause?: { code: string } }
        err.cause = { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }
        throw err
      }
    )

    const failed = await failingAdapter.collect()
    expect(failed.usage.status).toBe('error')
    expect(failed.usage.errorMessage).toContain('UNABLE_TO_VERIFY_LEAF_SIGNATURE')
  })
  it('proactively rotates __Secure-1PSIDTS before it expires (no failure needed) and rate-limits RotateCookies', async () => {
    let clock = 1_000_000
    let stored: GeminiCookieCredential = {
      cookieHeader: '__Secure-1PSID=psid_ok; __Secure-1PSIDTS=ts_v1',
      source: 'imported_cookie'
    }
    const calls: NetHttpRequestOptions[] = []
    let rotateCount = 0
    const adapter = createGeminiAdapter(
      () => stored,
      (next) => {
        stored = next
      },
      async (req): Promise<NetHttpResponse> => {
        calls.push(req)
        if (req.url.includes('RotateCookies')) {
          rotateCount += 1
          return {
            status: 200,
            headers: { 'set-cookie': [`__Secure-1PSIDTS=ts_v${rotateCount + 1}; Path=/; Secure`] },
            body: ''
          }
        }
        return { status: 200, headers: {}, body: validGraphqlBody }
      },
      () => clock
    )

    // Fresh import: no rotation on first collect
    expect((await adapter.collect()).usage.status).toBe('ok')
    expect(rotateCount).toBe(0)

    // 5 minutes later: still no rotation
    clock += 5 * 60_000
    await adapter.collect()
    expect(rotateCount).toBe(0)

    // 9 minutes after import: rotates before querying, even though the query would succeed
    clock += 4 * 60_000
    const res = await adapter.collect()
    expect(res.usage.status).toBe('ok')
    expect(rotateCount).toBe(1)
    expect(stored.cookieHeader).toContain('__Secure-1PSIDTS=ts_v2')
    const lastQuery = calls[calls.length - 1]
    expect(lastQuery.headers?.Cookie).toContain('__Secure-1PSIDTS=ts_v2')

    // Next minute: schedule restarted from the rotation, no extra call
    clock += 60_000
    await adapter.collect()
    expect(rotateCount).toBe(1)
  })

  it('does not hammer RotateCookies when the session is dead (at most once per minute)', async () => {
    let clock = 5_000_000
    const stored: GeminiCookieCredential = {
      cookieHeader: '__Secure-1PSID=dead; __Secure-1PSIDTS=dead_ts',
      source: 'imported_cookie'
    }
    let rotateCount = 0
    const adapter = createGeminiAdapter(
      () => stored,
      undefined,
      async (req): Promise<NetHttpResponse> => {
        if (req.url.includes('RotateCookies')) {
          rotateCount += 1
          return { status: 401, headers: {}, body: '' }
        }
        return { status: 302, headers: { location: 'https://accounts.google.com/ServiceLogin' }, body: '' }
      },
      () => clock
    )

    const first = await adapter.collect()
    expect(first.usage.status).toBe('auth_required')
    expect(first.diagnostic).toContain('rotate=401')
    expect(rotateCount).toBe(1)

    clock += 10_000
    await adapter.collect()
    expect(rotateCount).toBe(1)

    clock += 60_000
    await adapter.collect()
    expect(rotateCount).toBe(2)
  })
  describe('Chrome extension bridge', () => {
    const report = (overrides: Partial<GeminiBridgeReport> = {}): GeminiBridgeReport => ({
      receivedAt: 1_000_000,
      fetchedAt: 1_000_000,
      httpStatus: 200,
      body: validGraphqlBody,
      authUser: 0,
      extensionVersion: '0.1.5',
      ...overrides
    })
    const bridgeOf = (r: GeminiBridgeReport | null): GeminiBridgeSource => ({
      getLatestReport: () => r,
      getMaxAgeMs: () => 5 * 60_000
    })
    const failingTransport = async (): Promise<NetHttpResponse> => {
      throw new Error('network must not be used when the bridge report is fresh')
    }
    const cookie: GeminiCookieCredential = {
      cookieHeader: '__Secure-1PSID=pasted; __Secure-1PSIDTS=ts',
      source: 'imported_cookie'
    }

    it('uses a fresh extension report without any network call', async () => {
      const adapter = createGeminiAdapter(
        () => cookie,
        undefined,
        failingTransport,
        () => 1_000_000 + 60_000,
        bridgeOf(report())
      )
      const res = await adapter.collect()
      expect(res.usage.status).toBe('ok')
      expect(res.usage.sessionRemainingPct).toBe(79)
      expect(res.strategy).toBe('browser_extension')
      expect(res.diagnostic).toContain('chrome_ext')
    })

    it('maps a redirect seen by the extension to auth_required with Chrome guidance', async () => {
      const adapter = createGeminiAdapter(
        () => null,
        undefined,
        failingTransport,
        () => 1_000_000,
        bridgeOf(report({ httpStatus: 302, body: '' }))
      )
      const res = await adapter.collect()
      expect(res.usage.status).toBe('auth_required')
      expect(res.usage.errorMessage).toContain('Chrome에서 Gemini에 로그인')
    })

    it('reports an extension-side fetch failure as an error', async () => {
      const adapter = createGeminiAdapter(
        () => null,
        undefined,
        failingTransport,
        () => 1_000_000,
        bridgeOf(report({ httpStatus: 0, body: '', error: 'Failed to fetch' }))
      )
      const res = await adapter.collect()
      expect(res.usage.status).toBe('error')
      expect(res.usage.errorMessage).toContain('Failed to fetch')
    })

    it('falls back to the pasted cookie when the extension report is stale', async () => {
      const calls: NetHttpRequestOptions[] = []
      const adapter = createGeminiAdapter(
        () => cookie,
        undefined,
        async (req): Promise<NetHttpResponse> => {
          calls.push(req)
          return { status: 200, headers: {}, body: validGraphqlBody }
        },
        () => 1_000_000 + 6 * 60_000,
        bridgeOf(report())
      )
      const res = await adapter.collect()
      expect(res.usage.status).toBe('ok')
      expect(res.diagnostic).toContain('cookie')
      expect(calls[0].headers?.Cookie).toContain('__Secure-1PSID=pasted')
    })

    it('explains a stale extension when there is no cookie to fall back to', async () => {
      const adapter = createGeminiAdapter(
        () => null,
        undefined,
        failingTransport,
        () => 1_000_000 + 10 * 60_000,
        bridgeOf(report())
      )
      const res = await adapter.collect()
      expect(res.usage.status).toBe('error')
      expect(res.usage.errorMessage).toContain('10분째')
    })

    it('resolves the extension as the auth source while its report is fresh', () => {
      expect(resolveGeminiAuthSource(() => cookie, () => true)).toBe('browser_extension')
      expect(resolveGeminiAuthSource(() => cookie, () => false)).toBe('imported_cookie')
      expect(resolveGeminiAuthSource(() => null, () => false)).toBe('none')
    })
  })
})
