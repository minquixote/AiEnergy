import { execFile } from 'node:child_process'
import { accessSync, constants as fsConstants, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ProviderAuthSource, ProviderUsage } from '../../shared/types'
import {
  buildAntigravityProviderUsage,
  parseAntigravityUsageOutput
} from './antigravityParser'
import {
  runSingleFlightCollection,
  type ProviderAdapter,
  type ProviderCollectOptions,
  type ProviderCollectResult
} from './base'

// Background auto-refresh caches CLI readings for 5 minutes so 1-minute global polling
// does not spawn `agy` every 60 seconds; manual refresh always bypasses this cache.
const MIN_AUTO_REFRESH_CACHE_MS = 5 * 60_000
const CLI_TIMEOUT_MS = 35_000

export interface AntigravityCliExecResult {
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut?: boolean
  spawnErrorCode?: string
  spawnErrorMessage?: string
}

export type AntigravityCliRunner = (
  binaryPath: string,
  args: readonly string[],
  timeoutMs: number
) => Promise<AntigravityCliExecResult>

export interface AntigravityBinaryLocatorOptions {
  customPath?: string | null
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
  isExecutable?: (candidatePath: string) => boolean
}

function defaultIsExecutable(candidatePath: string, platform: NodeJS.Platform): boolean {
  try {
    const stat = statSync(candidatePath)
    if (!stat.isFile()) return false
    if (platform === 'win32') {
      accessSync(candidatePath, fsConstants.R_OK)
      return true
    }
    accessSync(candidatePath, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

function expandUserPath(
  raw: string,
  homeDir: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string {
  let expanded = raw.trim().replace(/^["']|["']$/g, '')
  if (!expanded) return ''

  if (platform === 'win32') {
    expanded = expanded.replace(/%([^%]+)%/g, (_match, key: string) => {
      const upper = key.toUpperCase()
      if (upper === 'USERPROFILE') return env['USERPROFILE'] ?? homeDir
      return env[key] ?? env[upper] ?? _match
    })
  }

  if (expanded === '~') {
    return homeDir
  }
  if (expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    const pathApi = platform === 'win32' ? path.win32 : path.posix
    return pathApi.join(homeDir, expanded.slice(2))
  }

  return expanded
}

/**
 * Builds an ordered, deduplicated list of candidate `agy` binary locations across
 * macOS, Windows, and Linux — compensating for GUI Electron apps inheriting minimal PATHs.
 */
export function buildAntigravityCandidatePaths(
  options: AntigravityBinaryLocatorOptions = {}
): string[] {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const pathApi = platform === 'win32' ? path.win32 : path.posix

  const candidates: string[] = []
  const seen = new Set<string>()
  const add = (raw: string | null | undefined): void => {
    if (!raw) return
    const trimmed = expandUserPath(raw, homeDir, env, platform)
    if (!trimmed) return
    const key = platform === 'win32' ? trimmed.toLowerCase() : trimmed
    if (seen.has(key)) return
    seen.add(key)
    candidates.push(trimmed)
  }

  // 1. Explicit user-configured path in settings (takes top priority)
  add(options.customPath)

  // 2. AGY_PATH environment override (matching official Antigravity CLI plugins)
  add(env['AGY_PATH'])

  const exeNames = platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy.bat'] : ['agy']

  // 3. Directories currently on PATH
  const rawPathEnv = env['PATH'] ?? env['Path'] ?? ''
  const delimiter = platform === 'win32' ? ';' : ':'
  for (const rawDir of rawPathEnv.split(delimiter)) {
    const dir = rawDir.trim().replace(/^["']|["']$/g, '')
    if (!dir) continue
    for (const exe of exeNames) {
      add(pathApi.join(dir, exe))
    }
  }

  // 4. Official & common install locations when GUI apps inherit a minimal PATH
  if (platform === 'win32') {
    const localAppData = env['LOCALAPPDATA'] ?? pathApi.join(homeDir, 'AppData', 'Local')
    const appData = env['APPDATA'] ?? pathApi.join(homeDir, 'AppData', 'Roaming')

    const winDirs = [
      // Official Windows PowerShell/CMD installer default (`irm https://antigravity.google/cli/install.ps1 | iex`)
      pathApi.join(localAppData, 'agy', 'bin'),
      pathApi.join(localAppData, 'Antigravity'),
      pathApi.join(localAppData, 'Programs', 'Antigravity', 'bin'),
      pathApi.join(localAppData, 'Programs', 'antigravity-cli'),
      pathApi.join(homeDir, '.antigravity', 'bin'),
      pathApi.join(homeDir, '.local', 'bin'),
      pathApi.join(appData, 'npm')
    ]
    for (const dir of winDirs) {
      for (const exe of exeNames) {
        add(pathApi.join(dir, exe))
      }
    }
  } else {
    const unixDirs = [
      // Official macOS/Linux installer default (`curl -fsSL https://antigravity.google/cli/install.sh | bash`)
      pathApi.join(homeDir, '.local', 'bin'),
      pathApi.join(homeDir, '.antigravity', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/Applications/Antigravity.app/Contents/Resources/app/bin'
    ]
    for (const dir of unixDirs) {
      add(pathApi.join(dir, 'agy'))
    }
  }

  return candidates
}

/**
 * Resolves the first existing, executable Antigravity CLI (`agy`) binary path on the host.
 */
export function findAntigravityCliBinary(
  options: AntigravityBinaryLocatorOptions = {}
): string | null {
  const platform = options.platform ?? process.platform
  const check = options.isExecutable ?? ((p: string) => defaultIsExecutable(p, platform))
  const candidates = buildAntigravityCandidatePaths(options)
  for (const candidate of candidates) {
    if (check(candidate)) {
      return candidate
    }
  }
  return null
}

/**
 * Returns `'antigravity_cli'` if the official `agy` binary is detected locally, else `'none'`.
 */
export function resolveAntigravityAuthSource(
  getCustomPath?: () => string | null | undefined
): ProviderAuthSource {
  const found = findAntigravityCliBinary({ customPath: getCustomPath?.() })
  return found ? 'antigravity_cli' : 'none'
}

/**
 * Invokes the unmodified official `agy` CLI without shell interpolation and with
 * `windowsHide: true` + `AGY_CLI_DISABLE_AUTO_UPDATE=true` so Windows never flashes a console window.
 */
export function runAntigravityCliProcess(
  binaryPath: string,
  args: readonly string[],
  timeoutMs: number = CLI_TIMEOUT_MS
): Promise<AntigravityCliExecResult> {
  return new Promise((resolve) => {
    const isWindowsCmdShim =
      process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(binaryPath)

    const execTarget = isWindowsCmdShim ? process.env['ComSpec'] || 'cmd.exe' : binaryPath
    const execArgs = isWindowsCmdShim ? ['/d', '/s', '/c', binaryPath, ...args] : [...args]

    execFile(
      execTarget,
      execArgs,
      {
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
          AGY_HUD_NESTED: '1',
          NO_COLOR: '1'
        }
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            exitCode: 0
          })
          return
        }

        const errObj = error as NodeJS.ErrnoException & {
          killed?: boolean
          signal?: string | null
          code?: string | number
        }
        const exitCode = typeof errObj.code === 'number' ? errObj.code : null
        const spawnErrorCode = typeof errObj.code === 'string' ? errObj.code : undefined
        const timedOut = Boolean(errObj.killed && errObj.signal === 'SIGTERM')

        resolve({
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          exitCode,
          timedOut,
          spawnErrorCode,
          spawnErrorMessage: errObj.message
        })
      }
    )
  })
}

function buildAuthRequiredResult(
  now: number,
  message: string,
  diagnostic: string
): ProviderCollectResult {
  const usage: ProviderUsage = {
    id: 'antigravity',
    status: 'auth_required',
    sessionRemainingPct: null,
    sessionResetAt: null,
    weeklyRemainingPct: null,
    weeklyResetAt: null,
    planName: null,
    updatedAt: now,
    errorMessage: message
  }
  return {
    usage,
    strategy: 'auth_check',
    diagnostic
  }
}

function buildErrorResult(
  now: number,
  message: string,
  diagnostic: string
): ProviderCollectResult {
  const usage: ProviderUsage = {
    id: 'antigravity',
    status: 'error',
    sessionRemainingPct: null,
    sessionResetAt: null,
    weeklyRemainingPct: null,
    weeklyResetAt: null,
    planName: null,
    updatedAt: now,
    errorMessage: message
  }
  return {
    usage,
    strategy: 'cli_json',
    diagnostic
  }
}

export interface AntigravityAdapterOptions {
  getCustomBinaryPath?: () => string | null | undefined
  locateBinary?: (customPath?: string | null) => string | null
  runCli?: AntigravityCliRunner
  now?: () => number
  cacheTtlMs?: number
}

/**
 * Antigravity live adapter using ONLY the official unmodified `agy` CLI:
 * `agy --output-format json -p /usage` (num_turns: 0, zero quota consumption, no OAuth extraction).
 */
export function createAntigravityAdapter(
  options: AntigravityAdapterOptions = {}
): ProviderAdapter {
  const locateBinary =
    options.locateBinary ??
    ((customPath?: string | null) => findAntigravityCliBinary({ customPath }))
  const runCli = options.runCli ?? runAntigravityCliProcess
  const getNow = options.now ?? (() => Date.now())
  const cacheTtlMs = options.cacheTtlMs ?? MIN_AUTO_REFRESH_CACHE_MS

  let cachedSuccess: {
    result: ProviderCollectResult
    fetchedAt: number
    binaryPath: string
  } | null = null

  return {
    id: 'antigravity',
    async collect(collectOptions?: ProviderCollectOptions): Promise<ProviderCollectResult> {
      const forceRefresh = Boolean(collectOptions?.forceRefresh)

      return runSingleFlightCollection('antigravity', async () => {
        const now = getNow()
        const customPath = options.getCustomBinaryPath?.()?.trim() || null
        const binaryPath = locateBinary(customPath)

        if (!binaryPath) {
          cachedSuccess = null
          const hint = customPath
            ? `지정한 Antigravity CLI 경로(${customPath})에서 실행 파일을 찾지 못했습니다.`
            : 'Antigravity CLI(agy)가 설치되어 있지 않거나 PATH에서 찾지 못했습니다. 공식 CLI를 설치한 뒤 터미널에서 agy로 로그인해 주세요.'
          return buildAuthRequiredResult(now, hint, 'agy CLI 바이너리 미감지')
        }

        // Reuse fresh in-memory CLI reading during background auto-refresh ticks
        if (
          !forceRefresh &&
          cachedSuccess &&
          cachedSuccess.binaryPath === binaryPath &&
          now - cachedSuccess.fetchedAt < cacheTtlMs
        ) {
          const ageSec = Math.max(0, Math.round((now - cachedSuccess.fetchedAt) / 1000))
          return {
            ...cachedSuccess.result,
            diagnostic: `${cachedSuccess.result.diagnostic ?? 'agy CLI 캐시'} (캐시 유지 ${ageSec}초)`
          }
        }

        const execRes = await runCli(binaryPath, ['--output-format', 'json', '-p', '/usage'], CLI_TIMEOUT_MS)
        const completedAt = getNow()

        if (execRes.timedOut) {
          return buildErrorResult(
            completedAt,
            `Antigravity CLI 응답 시간이 초과되었습니다 (${Math.round(CLI_TIMEOUT_MS / 1000)}초). 네트워크 상태를 확인한 뒤 다시 시도해 주세요.`,
            'agy CLI 타임아웃'
          )
        }

        if (execRes.spawnErrorCode === 'ENOENT' || execRes.spawnErrorCode === 'EACCES') {
          cachedSuccess = null
          return buildAuthRequiredResult(
            completedAt,
            'Antigravity CLI(agy)를 실행할 수 없습니다. 설치 상태와 실행 권한을 확인해 주세요.',
            `agy 실행 실패 (${execRes.spawnErrorCode})`
          )
        }

        const parsed = parseAntigravityUsageOutput(execRes.stdout, execRes.stderr, completedAt)

        if (parsed.kind === 'ok') {
          const usage = buildAntigravityProviderUsage(parsed.data, completedAt)
          const poolSummary = parsed.data.pools
            .map((p) => {
              const parts: string[] = []
              if (p.sessionRemainingPct !== null) parts.push(`5h ${p.sessionRemainingPct}%`)
              if (p.weeklyRemainingPct !== null) parts.push(`주간 ${p.weeklyRemainingPct}%`)
              return `${p.label}(${parts.join('/')})`
            })
            .join(', ')

          const result: ProviderCollectResult = {
            usage,
            strategy: 'cli_json',
            diagnostic: `agy CLI 직접 조회 완료 · ${poolSummary}`
          }
          cachedSuccess = {
            result,
            fetchedAt: completedAt,
            binaryPath
          }
          return result
        }

        if (parsed.kind === 'auth_required') {
          cachedSuccess = null
          return buildAuthRequiredResult(completedAt, parsed.message, parsed.diagnostic)
        }

        if (parsed.kind === 'unsupported_version') {
          return buildErrorResult(completedAt, parsed.message, parsed.diagnostic)
        }

        return buildErrorResult(completedAt, parsed.message, parsed.diagnostic)
      })
    }
  }
}
