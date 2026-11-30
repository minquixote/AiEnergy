import { request } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { startGeminiBridgeServer, type GeminiBridgeServerHandle } from './geminiBridgeServer'
import type { GeminiBridgeReport } from './providers/geminiBridge'

const EXT_ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'

function post(
  port: number,
  options: { path?: string; origin?: string; host?: string; body: string; method?: string }
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (options.origin) headers.Origin = options.origin
    headers.Host = options.host ?? `127.0.0.1:${port}`
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: options.path ?? '/v1/gemini/usage',
        method: options.method ?? 'POST',
        headers
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            json: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
          })
        )
      }
    )
    req.on('error', reject)
    req.end(options.body)
  })
}

describe('startGeminiBridgeServer', () => {
  let handle: GeminiBridgeServerHandle | null = null
  afterEach(async () => {
    await handle?.close()
    handle = null
  })

  it('accepts extension reports, forwards them, and returns the poll interval', async () => {
    const reports: GeminiBridgeReport[] = []
    handle = await startGeminiBridgeServer({
      port: 0,
      onReport: (r) => reports.push(r),
      getPollMinutes: () => 5,
      now: () => 4242
    })

    const res = await post(handle.port, {
      origin: EXT_ORIGIN,
      body: JSON.stringify({ version: 1, httpStatus: 200, body: 'x', authUser: 0 })
    })
    expect(res.status).toBe(200)
    expect(res.json).toEqual({ ok: true, pollMinutes: 5 })
    expect(reports).toHaveLength(1)
    expect(reports[0].receivedAt).toBe(4242)
  })

  it('rejects web pages, foreign hosts, unknown paths, bad JSON and oversized bodies', async () => {
    const reports: GeminiBridgeReport[] = []
    handle = await startGeminiBridgeServer({
      port: 0,
      onReport: (r) => reports.push(r),
      getPollMinutes: () => 1
    })
    const valid = JSON.stringify({ version: 1, httpStatus: 200, body: '' })

    expect((await post(handle.port, { origin: 'https://evil.example', body: valid })).status).toBe(403)
    expect((await post(handle.port, { body: valid })).status).toBe(403)
    expect(
      (await post(handle.port, { origin: EXT_ORIGIN, host: 'rebind.example', body: valid })).status
    ).toBe(421)
    expect(
      (await post(handle.port, { origin: EXT_ORIGIN, path: '/other', body: valid })).status
    ).toBe(404)
    expect((await post(handle.port, { origin: EXT_ORIGIN, body: '{oops' })).status).toBe(400)
    expect(
      (await post(handle.port, { origin: EXT_ORIGIN, body: 'x'.repeat(3 * 1024 * 1024) })).status
    ).toBe(413)
    expect(reports).toHaveLength(0)
  })

  it('fails to start when the port is already taken', async () => {
    handle = await startGeminiBridgeServer({ port: 0, onReport: () => {}, getPollMinutes: () => 1 })
    await expect(
      startGeminiBridgeServer({ port: handle.port, onReport: () => {}, getPollMinutes: () => 1 })
    ).rejects.toThrow()
  })
})
