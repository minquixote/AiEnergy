import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  getGeminiBridgeMaxAgeMs,
  isAllowedGeminiBridgeHost,
  isAllowedGeminiBridgeOrigin,
  parseGeminiBridgePayload
} from './geminiBridge'

describe('parseGeminiBridgePayload', () => {
  it('accepts a version 1 report and normalizes fields', () => {
    const res = parseGeminiBridgePayload(
      JSON.stringify({
        version: 1,
        httpStatus: 200,
        body: ")]}'\n[]",
        authUser: 1,
        fetchedAt: 123,
        extensionVersion: '0.1.5'
      }),
      999
    )
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.report).toEqual({
        receivedAt: 999,
        fetchedAt: 123,
        httpStatus: 200,
        body: ")]}'\n[]",
        authUser: 1,
        extensionVersion: '0.1.5',
        error: undefined
      })
    }
  })

  it('rejects malformed payloads', () => {
    expect(parseGeminiBridgePayload('not json', 0)).toEqual({ ok: false, error: 'invalid_json' })
    expect(parseGeminiBridgePayload('null', 0)).toEqual({ ok: false, error: 'invalid_payload' })
    expect(parseGeminiBridgePayload(JSON.stringify({ version: 2, httpStatus: 200 }), 0)).toEqual({
      ok: false,
      error: 'unsupported_version'
    })
    expect(parseGeminiBridgePayload(JSON.stringify({ version: 1, httpStatus: 900 }), 0)).toEqual({
      ok: false,
      error: 'invalid_status'
    })
  })

  it('clamps an out-of-range account index to 0', () => {
    const res = parseGeminiBridgePayload(JSON.stringify({ version: 1, httpStatus: 302, authUser: 99 }), 1)
    expect(res.ok && res.report.authUser).toBe(0)
  })
})

describe('bridge request guards', () => {
  it('only allows chrome-extension origins', () => {
    expect(isAllowedGeminiBridgeOrigin('chrome-extension://abcdefghijklmnopabcdefghijklmnop')).toBe(true)
    expect(isAllowedGeminiBridgeOrigin('https://evil.example')).toBe(false)
    expect(isAllowedGeminiBridgeOrigin('null')).toBe(false)
    expect(isAllowedGeminiBridgeOrigin(undefined)).toBe(false)
  })

  it('only allows loopback Host headers on the bound port', () => {
    expect(isAllowedGeminiBridgeHost('127.0.0.1:47615', 47615)).toBe(true)
    expect(isAllowedGeminiBridgeHost('localhost:47615', 47615)).toBe(true)
    expect(isAllowedGeminiBridgeHost('attacker.example:47615', 47615)).toBe(false)
    expect(isAllowedGeminiBridgeHost(undefined, 47615)).toBe(false)
  })

  it('keeps reports fresh for at least 5 minutes and two refresh intervals', () => {
    expect(getGeminiBridgeMaxAgeMs(1)).toBe(5 * 60_000)
    expect(getGeminiBridgeMaxAgeMs(15)).toBe(31 * 60_000)
  })
})

describe('bundled Chrome extension', () => {
  const root = join(__dirname, '..', '..', '..')
  const manifest = JSON.parse(
    readFileSync(join(root, 'extensions', 'gemini-bridge', 'manifest.json'), 'utf8')
  ) as { version: string; host_permissions: string[]; manifest_version: number }
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }

  it('ships with the same version as the app', () => {
    expect(manifest.version).toBe(pkg.version)
  })

  it('is MV3 and only reaches Gemini and the local app port', () => {
    expect(manifest.manifest_version).toBe(3)
    expect(manifest.host_permissions).toEqual([
      'https://gemini.google.com/*',
      'http://127.0.0.1:47615/*'
    ])
  })
})
