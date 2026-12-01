import { describe, expect, it, vi } from 'vitest'
import {
  buildAntigravityCandidatePaths,
  createAntigravityAdapter,
  findAntigravityCliBinary
} from './antigravity'
import {
  buildAntigravityProviderUsage,
  normalizeAntigravityResetAt,
  parseAntigravityUsageOutput
} from './antigravityParser'

describe('parseAntigravityUsageOutput', () => {
  const fixedNow = Date.parse('2026-12-01T10:00:00Z')

  it('parses official 4-bucket agy JSON envelope and selects lowest remaining across pools', () => {
    const stdout = JSON.stringify({
      status: 'SUCCESS',
      num_turns: 0,
      usage: { total_tokens: 0 },
      command: {
        name: 'usage',
        data: {
          plan_tier: 'GOOGLE_AI_PRO',
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 0.853,
                  reset_time: '2026-12-06T06:16:21Z'
                },
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0.724,
                  reset_time: '2026-12-01T13:51:03Z'
                }
              ]
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                {
                  id: '3p-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 0.61,
                  reset_time: '2026-12-05T12:00:00Z'
                },
                {
                  id: '3p-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0.34,
                  reset_time: '2026-12-01T12:20:00Z'
                }
              ]
            }
          ]
        }
      }
    })

    const outcome = parseAntigravityUsageOutput(stdout, '', fixedNow)
    expect(outcome.kind).toBe('ok')
    if (outcome.kind !== 'ok') return

    expect(outcome.data.planName).toBe('Pro')
    expect(outcome.data.sessionRemainingPct).toBe(34)
    expect(outcome.data.sessionResetAt).toBe('2026-12-01T12:20:00.000Z')
    expect(outcome.data.activePoolLabel).toBe('Claude·GPT 5시간')
    expect(outcome.data.weeklyRemainingPct).toBe(61)
    expect(outcome.data.weeklyResetAt).toBe('2026-12-05T12:00:00.000Z')
    expect(outcome.data.pools).toEqual([
      {
        id: 'gemini',
        label: 'Gemini',
        sessionRemainingPct: 72,
        sessionResetAt: '2026-12-01T13:51:03.000Z',
        weeklyRemainingPct: 85,
        weeklyResetAt: '2026-12-06T06:16:21.000Z'
      },
      {
        id: 'third_party',
        label: 'Claude·GPT',
        sessionRemainingPct: 34,
        sessionResetAt: '2026-12-01T12:20:00.000Z',
        weeklyRemainingPct: 61,
        weeklyResetAt: '2026-12-05T12:00:00.000Z'
      }
    ])

    const usage = buildAntigravityProviderUsage(outcome.data, fixedNow)
    expect(usage.id).toBe('antigravity')
    expect(usage.status).toBe('ok')
    expect(usage.pools).toHaveLength(2)
  })

  it('drops Unix epoch 0 and Go zero sentinel reset timestamps on untouched 100% buckets', () => {
    expect(normalizeAntigravityResetAt('1970-01-01T00:00:00Z', null, fixedNow)).toBeNull()
    expect(normalizeAntigravityResetAt('0001-01-01T00:00:00Z', null, fixedNow)).toBeNull()
    expect(normalizeAntigravityResetAt('2026-12-01T15:00:00Z', null, fixedNow)).toBe(
      '2026-12-01T15:00:00.000Z'
    )
    expect(normalizeAntigravityResetAt(null, 3600, fixedNow)).toBe('2026-12-01T11:00:00.000Z')
  })

  it('picks a depleted weekly limit over an untouched 100% 5-hour window', () => {
    const stdout = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-5h',
                  window: '5h',
                  remaining_fraction: 1,
                  reset_time: '1970-01-01T00:00:00Z'
                },
                {
                  id: 'gemini-weekly',
                  window: 'weekly',
                  remaining_fraction: 0.15,
                  reset_time: '2026-12-05T10:00:00Z'
                }
              ]
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                {
                  id: '3p-5h',
                  window: '5h',
                  remaining_fraction: 1,
                  reset_time: '0001-01-01T00:00:00Z'
                },
                {
                  id: '3p-weekly',
                  window: 'weekly',
                  remaining_fraction: 0,
                  reset_time: '2026-12-02T08:00:00Z'
                }
              ]
            }
          ]
        }
      }
    })

    const outcome = parseAntigravityUsageOutput(stdout, '', fixedNow)
    expect(outcome.kind).toBe('ok')
    if (outcome.kind !== 'ok') return

    expect(outcome.data.sessionRemainingPct).toBe(0)
    expect(outcome.data.sessionResetAt).toBe('2026-12-02T08:00:00.000Z')
    expect(outcome.data.activePoolLabel).toBe('Claude·GPT 주간')
    expect(outcome.data.pools[0].sessionResetAt).toBeNull()
    expect(outcome.data.pools[1].sessionResetAt).toBeNull()
  })

  it('handles Free/Starter weekly-only payloads and noisy stdout log prefixes', () => {
    const stdout = [
      'eligibility verdict did not settle within 1m0s; proceeding',
      JSON.stringify({
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  {
                    id: 'gemini-weekly',
                    window: 'weekly',
                    remaining_fraction: 0.58,
                    reset_time: '2026-12-07T00:00:00Z'
                  }
                ]
              }
            ]
          }
        }
      })
    ].join('\n')

    const outcome = parseAntigravityUsageOutput(stdout, '', fixedNow)
    expect(outcome.kind).toBe('ok')
    if (outcome.kind !== 'ok') return

    expect(outcome.data.pools).toHaveLength(1)
    expect(outcome.data.sessionRemainingPct).toBe(58)
    expect(outcome.data.weeklyRemainingPct).toBe(58)
    expect(outcome.data.activePoolLabel).toBe('Gemini 주간')
  })

  it('keeps legacy Argon weekly bucket separate from main Gemini pool', () => {
    const stdout = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.9 },
                { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.8 }
              ]
            },
            {
              name: 'Gemini 4 Argon',
              buckets: [
                { id: 'gemini-argon-wtu-weekly', window: 'weekly', remaining_fraction: 0.42 }
              ]
            }
          ]
        }
      }
    })

    const outcome = parseAntigravityUsageOutput(stdout, '', fixedNow)
    expect(outcome.kind).toBe('ok')
    if (outcome.kind !== 'ok') return

    expect(outcome.data.pools.map((p) => p.id)).toEqual(['gemini', 'argon'])
    expect(outcome.data.pools[0].weeklyRemainingPct).toBe(80)
    expect(outcome.data.pools[1].weeklyRemainingPct).toBe(42)
    expect(outcome.data.sessionRemainingPct).toBe(42)
    expect(outcome.data.activePoolLabel).toBe('Argon 주간')
  })

  it('parses keyed quota map and plain-text /usage fallback formats', () => {
    const mapStdout = JSON.stringify({
      quota: {
        'gemini-5h': { remaining_fraction: 0.88, reset_in_seconds: 7200 },
        '3p-5h': { remaining_fraction: 0.49, reset_in_seconds: 3600 }
      }
    })
    const mapRes = parseAntigravityUsageOutput(mapStdout, '', fixedNow)
    expect(mapRes.kind).toBe('ok')
    if (mapRes.kind === 'ok') {
      expect(mapRes.data.sessionRemainingPct).toBe(49)
      expect(mapRes.data.activePoolLabel).toBe('Claude·GPT 5시간')
    }

    const plainText = `
Gemini Models
  Five Hour Limit Remaining: 82% (resets in 2h 15m)
  Weekly Limit Remaining: 91% (resets in 4d 12h)
Claude and GPT models
  Five Hour Limit Remaining: 64% (resets in 3h 40m)
  Weekly Limit Remaining: 88% (resets in 5d 2h)
`
    const textRes = parseAntigravityUsageOutput(plainText, '', fixedNow)
    expect(textRes.kind).toBe('ok')
    if (textRes.kind === 'ok') {
      expect(textRes.data.sessionRemainingPct).toBe(64)
      expect(textRes.data.activePoolLabel).toBe('Claude·GPT 5시간')
      expect(textRes.data.pools).toHaveLength(2)
    }
  })

  it('classifies unauthenticated CLI errors and outdated CLI flag errors accurately', () => {
    const authRes = parseAntigravityUsageOutput('', 'Error: User is not signed in. Run agy to log in.')
    expect(authRes.kind).toBe('auth_required')

    const oldFlagRes = parseAntigravityUsageOutput(
      '',
      'flag provided but not defined: -output-format'
    )
    expect(oldFlagRes.kind).toBe('unsupported_version')
  })
})

describe('Antigravity CLI binary discovery & adapter caching', () => {
  it('checks official Windows and macOS default install locations', () => {
    const winCandidates = buildAntigravityCandidatePaths({
      platform: 'win32',
      homeDir: 'C:\\Users\\min',
      env: {
        LOCALAPPDATA: 'C:\\Users\\min\\AppData\\Local',
        APPDATA: 'C:\\Users\\min\\AppData\\Roaming',
        PATH: 'C:\\Windows\\System32'
      }
    })
    expect(winCandidates).toContain('C:\\Users\\min\\AppData\\Local\\agy\\bin\\agy.exe')

    const macCandidates = buildAntigravityCandidatePaths({
      platform: 'darwin',
      homeDir: '/Users/min',
      env: { PATH: '/usr/bin:/bin' }
    })
    expect(macCandidates).toContain('/Users/min/.local/bin/agy')
    expect(macCandidates).toContain('/Users/min/.antigravity/bin/agy')
    expect(macCandidates).toContain('/opt/homebrew/bin/agy')

    const found = findAntigravityCliBinary({
      platform: 'win32',
      homeDir: 'C:\\Users\\min',
      env: { LOCALAPPDATA: 'C:\\Users\\min\\AppData\\Local', PATH: '' },
      isExecutable: (p) => p === 'C:\\Users\\min\\AppData\\Local\\agy\\bin\\agy.exe'
    })
    expect(found).toBe('C:\\Users\\min\\AppData\\Local\\agy\\bin\\agy.exe')

    // Expands ~/ on macOS and %LOCALAPPDATA% on Windows when user enters custom path
    const expandedMac = findAntigravityCliBinary({
      customPath: '~/.local/bin/agy',
      platform: 'darwin',
      homeDir: '/Users/min',
      env: { PATH: '' },
      isExecutable: (p) => p === '/Users/min/.local/bin/agy'
    })
    expect(expandedMac).toBe('/Users/min/.local/bin/agy')

    const expandedWin = findAntigravityCliBinary({
      customPath: '%LOCALAPPDATA%\\agy\\bin\\agy.exe',
      platform: 'win32',
      homeDir: 'C:\\Users\\min',
      env: { LOCALAPPDATA: 'C:\\Users\\min\\AppData\\Local', PATH: '' },
      isExecutable: (p) => p === 'C:\\Users\\min\\AppData\\Local\\agy\\bin\\agy.exe'
    })
    expect(expandedWin).toBe('C:\\Users\\min\\AppData\\Local\\agy\\bin\\agy.exe')
  })

  it('caches auto-refresh CLI calls within TTL and bypasses cache on forceRefresh', async () => {
    let clock = Date.parse('2026-12-01T10:00:00Z')
    let remaining = 0.8
    const runCli = vi.fn(async () => ({
      stdout: JSON.stringify({
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: remaining }]
              }
            ]
          }
        }
      }),
      stderr: '',
      exitCode: 0
    }))

    const adapter = createAntigravityAdapter({
      locateBinary: () => '/usr/local/bin/agy',
      runCli,
      now: () => clock,
      cacheTtlMs: 5 * 60_000
    })

    const first = await adapter.collect()
    expect(first.usage.status).toBe('ok')
    expect(first.usage.sessionRemainingPct).toBe(80)
    expect(runCli).toHaveBeenCalledTimes(1)

    // 1 minute later (auto-refresh): uses cache without re-spawning agy
    clock += 60_000
    remaining = 0.65
    const second = await adapter.collect({ forceRefresh: false })
    expect(second.usage.sessionRemainingPct).toBe(80)
    expect(runCli).toHaveBeenCalledTimes(1)

    // Manual refresh: bypasses cache and picks up fresh 65%
    const third = await adapter.collect({ forceRefresh: true })
    expect(third.usage.sessionRemainingPct).toBe(65)
    expect(runCli).toHaveBeenCalledTimes(2)
  })

  it('returns auth_required when agy binary is not installed', async () => {
    const adapter = createAntigravityAdapter({
      locateBinary: () => null
    })
    const res = await adapter.collect()
    expect(res.usage.status).toBe('auth_required')
    expect(res.strategy).toBe('auth_check')
  })
})
