import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import {
  GEMINI_BRIDGE_HOST,
  GEMINI_BRIDGE_MAX_BODY_BYTES,
  GEMINI_BRIDGE_PATH,
  isAllowedGeminiBridgeHost,
  isAllowedGeminiBridgeOrigin,
  parseGeminiBridgePayload,
  type GeminiBridgeReport
} from './providers/geminiBridge'

export interface GeminiBridgeServerOptions {
  port: number
  onReport: (report: GeminiBridgeReport) => void
  /** Tells the extension how often to fetch (mirrors the app's refresh interval). */
  getPollMinutes: () => number
  now?: () => number
}

export interface GeminiBridgeServerHandle {
  port: number
  close: () => Promise<void>
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const text = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  })
  res.end(text)
}

function readBody(req: IncomingMessage, limit: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let tooLarge = false
    req.on('data', (chunk: Buffer) => {
      if (tooLarge) return
      size += chunk.length
      if (size > limit) {
        tooLarge = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(tooLarge ? null : Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/**
 * Loopback-only HTTP receiver for the Chrome extension bridge. Accepts JSON reports from
 * `chrome-extension://` origins and nothing else.
 */
export function startGeminiBridgeServer(
  options: GeminiBridgeServerOptions
): Promise<GeminiBridgeServerHandle> {
  const now = options.now ?? Date.now

  const server: Server = createServer((req, res) => {
    void (async () => {
      const address = server.address()
      const boundPort = typeof address === 'object' && address ? address.port : options.port

      if (!isAllowedGeminiBridgeHost(req.headers.host, boundPort)) {
        sendJson(res, 421, { ok: false, error: 'host_not_allowed' })
        return
      }
      if (!isAllowedGeminiBridgeOrigin(req.headers.origin)) {
        sendJson(res, 403, { ok: false, error: 'origin_not_allowed' })
        return
      }
      if (req.method !== 'POST' || req.url !== GEMINI_BRIDGE_PATH) {
        sendJson(res, 404, { ok: false, error: 'not_found' })
        return
      }

      const raw = await readBody(req, GEMINI_BRIDGE_MAX_BODY_BYTES)
      if (raw === null) {
        sendJson(res, 413, { ok: false, error: 'payload_too_large' })
        return
      }

      const parsed = parseGeminiBridgePayload(raw, now())
      if (!parsed.ok) {
        sendJson(res, 400, { ok: false, error: parsed.error })
        return
      }

      options.onReport(parsed.report)
      sendJson(res, 200, { ok: true, pollMinutes: options.getPollMinutes() })
    })().catch(() => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal_error' })
    })
  })

  return new Promise((resolve, reject) => {
    const onError = (err: Error): void => {
      server.removeListener('listening', onListening)
      reject(err)
    }
    const onListening = (): void => {
      server.removeListener('error', onError)
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : options.port
      resolve({
        port,
        close: () => new Promise<void>((done) => server.close(() => done()))
      })
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(options.port, GEMINI_BRIDGE_HOST)
  })
}
