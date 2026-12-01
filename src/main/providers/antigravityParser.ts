import { formatAntigravityPlanName } from '../../shared/planNames'
import type { ProviderQuotaPool, ProviderUsage } from '../../shared/types'
import { clampPercentage } from '../../shared/usage'

export interface ParsedAntigravityUsage {
  pools: ProviderQuotaPool[]
  sessionRemainingPct: number
  sessionResetAt: string | null
  weeklyRemainingPct: number | null
  weeklyResetAt: string | null
  activePoolLabel: string | null
  planName: string | null
  bucketCount: number
}

export type AntigravityParseOutcome =
  | { kind: 'ok'; data: ParsedAntigravityUsage }
  | { kind: 'auth_required'; message: string; diagnostic: string }
  | { kind: 'unsupported_version'; message: string; diagnostic: string }
  | { kind: 'error'; message: string; diagnostic: string }

interface NormalizedBucket {
  poolId: string
  poolLabel: string
  windowKind: '5h' | 'weekly'
  remainingPct: number
  resetAt: string | null
}

const AUTH_ERROR_PATTERNS = [
  /not\s+(?:logged|signed)\s+in/i,
  /unauthenticated/i,
  /authentication\s+required/i,
  /login\s+required/i,
  /sign\s+in\s+required/i,
  /please\s+(?:log|sign)\s+in/i,
  /no\s+(?:valid\s+)?credentials/i,
  /missing\s+credentials/i,
  /invalid_grant/i,
  /oauth.*expired/i,
  /token.*expired/i,
  /auth_required/i,
  /run\s+`?agy`?\s+to\s+(?:log|sign)\s+in/i
]

const UNSUPPORTED_FLAG_PATTERNS = [
  /flag\s+provided\s+but\s+not\s+defined:\s*-?output-format/i,
  /unknown\s+flag:\s*--?output-format/i,
  /unrecognized\s+option.*output-format/i
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim().replace(/%$/, ''))
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

/**
 * Normalizes a reset timestamp or relative countdown while discarding sentinel zero dates
 * emitted by Antigravity CLI for untouched 100% buckets (Unix epoch 0 or Go zero time).
 */
export function normalizeAntigravityResetAt(
  rawTime: unknown,
  rawResetInSeconds: unknown,
  now: number
): string | null {
  const seconds = asFiniteNumber(rawResetInSeconds)
  if (seconds !== null && seconds > 0 && seconds < 365 * 86_400) {
    return new Date(now + Math.round(seconds * 1000)).toISOString()
  }

  const text = asString(rawTime)
  if (!text) return null

  const parsed = new Date(text)
  if (!Number.isNaN(parsed.getTime())) {
    // Discard Unix epoch 0 (1970-01-01T00:00:00Z) and Go zero time (0001-01-01T00:00:00Z)
    if (parsed.getUTCFullYear() <= 1971) {
      return null
    }
    return parsed.toISOString()
  }

  // Allow relative duration strings like "2h 15m" or "4d 12h"
  const relativeIso = parseRelativeDurationToIso(text, now)
  if (relativeIso) return relativeIso

  return null
}

function parseRelativeDurationToIso(text: string, now: number): string | null {
  let totalSeconds = 0
  let matched = false

  const dayMatch = text.match(/(\d+)\s*d(?:ays?)?\b/i)
  const hourMatch = text.match(/(\d+)\s*h(?:ours?|r|rs)?\b/i)
  const minMatch = text.match(/(\d+)\s*m(?:in(?:ute)?s?)?\b/i)
  const secMatch = text.match(/(\d+)\s*s(?:ec(?:ond)?s?)?\b/i)

  if (dayMatch) {
    totalSeconds += Number(dayMatch[1]) * 86_400
    matched = true
  }
  if (hourMatch) {
    totalSeconds += Number(hourMatch[1]) * 3_600
    matched = true
  }
  if (minMatch) {
    totalSeconds += Number(minMatch[1]) * 60
    matched = true
  }
  if (secMatch) {
    totalSeconds += Number(secMatch[1])
    matched = true
  }

  if (!matched || totalSeconds <= 0) return null
  return new Date(now + totalSeconds * 1000).toISOString()
}

function classifyPool(bucketId: string, groupName: string): { poolId: string; poolLabel: string } {
  const combined = `${bucketId} ${groupName}`.toLowerCase()

  if (combined.includes('argon')) {
    return { poolId: 'argon', poolLabel: 'Argon' }
  }
  if (
    /^3p(?:[-_]|$)/i.test(bucketId) ||
    combined.includes('3p') ||
    combined.includes('claude') ||
    combined.includes('gpt') ||
    combined.includes('third') ||
    combined.includes('anthropic') ||
    combined.includes('openai')
  ) {
    return { poolId: 'third_party', poolLabel: 'Claude·GPT' }
  }
  if (combined.includes('gemini')) {
    return { poolId: 'gemini', poolLabel: 'Gemini' }
  }

  const cleanLabel = groupName.trim() || bucketId.trim() || 'Antigravity'
  const slug = cleanLabel
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
  return { poolId: slug || 'default', poolLabel: cleanLabel }
}

function classifyWindow(bucketId: string, windowField: string, bucketName: string): '5h' | 'weekly' {
  const combined = `${bucketId} ${windowField} ${bucketName}`.toLowerCase()
  if (
    combined.includes('week') ||
    combined.includes('7d') ||
    combined.includes('7_day') ||
    combined.includes('seven_day') ||
    combined.includes('wtu')
  ) {
    return 'weekly'
  }
  if (
    combined.includes('5h') ||
    combined.includes('5_h') ||
    combined.includes('five_hour') ||
    combined.includes('five hour') ||
    combined.includes('5-hour') ||
    combined.includes('session') ||
    combined.includes('short')
  ) {
    return '5h'
  }
  return '5h'
}

function extractRemainingPct(obj: Record<string, unknown>): number | null {
  const fraction =
    asFiniteNumber(obj['remaining_fraction']) ??
    asFiniteNumber(obj['remainingFraction']) ??
    asFiniteNumber(obj['quota_remaining_fraction'])
  if (fraction !== null) {
    if (fraction >= 0 && fraction <= 1) {
      return clampPercentage(fraction * 100)
    }
    return clampPercentage(fraction)
  }

  const remainingPct =
    asFiniteNumber(obj['remaining_percent']) ??
    asFiniteNumber(obj['remainingPercent']) ??
    asFiniteNumber(obj['remaining_pct']) ??
    asFiniteNumber(obj['remainingPct'])
  if (remainingPct !== null) {
    return clampPercentage(remainingPct)
  }

  const usedFraction = asFiniteNumber(obj['used_fraction']) ?? asFiniteNumber(obj['usedFraction'])
  if (usedFraction !== null) {
    if (usedFraction >= 0 && usedFraction <= 1) {
      return clampPercentage((1 - usedFraction) * 100)
    }
    return clampPercentage(100 - usedFraction)
  }

  const usedPct =
    asFiniteNumber(obj['used_percent']) ??
    asFiniteNumber(obj['usedPercent']) ??
    asFiniteNumber(obj['used_pct']) ??
    asFiniteNumber(obj['usedPct'])
  if (usedPct !== null) {
    return clampPercentage(100 - usedPct)
  }

  return null
}

/**
 * Extracts balanced top-level JSON objects from CLI stdout even if diagnostic lines
 * precede or follow the JSON payload.
 */
export function extractJsonCandidates(stdout: string): unknown[] {
  const trimmed = stdout.trim()
  if (!trimmed) return []

  // Fast path: whole stdout is a single JSON object
  try {
    return [JSON.parse(trimmed) as unknown]
  } catch {
    // Fall through to balanced-brace scan
  }

  const candidates: unknown[] = []
  let start = -1
  let depth = 0
  let inString = false
  let escaped = false

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }

    if (ch === '"') {
      inString = true
      continue
    }

    if (ch === '{') {
      if (depth === 0) start = i
      depth += 1
    } else if (ch === '}' && depth > 0) {
      depth -= 1
      if (depth === 0 && start !== -1) {
        const slice = trimmed.slice(start, i + 1)
        try {
          candidates.push(JSON.parse(slice) as unknown)
        } catch {
          // Ignore non-JSON braced fragments
        }
        start = -1
      }
    }
  }

  return candidates
}

function extractPlanNameFromObject(root: Record<string, unknown>): string | null {
  const command = isRecord(root['command']) ? root['command'] : null
  const commandData = command && isRecord(command['data']) ? command['data'] : null
  const data = isRecord(root['data']) ? root['data'] : null
  const account = isRecord(root['account']) ? root['account'] : null
  const containers = [commandData, command, data, account, root].filter(isRecord)

  const keys = [
    'paid_tier',
    'paidTier',
    'subscription_tier',
    'subscriptionTier',
    'plan_tier',
    'planTier',
    'plan_name',
    'planName',
    'plan',
    'tier'
  ]

  for (const container of containers) {
    for (const key of keys) {
      const value = container[key]
      if (typeof value === 'string') {
        const formatted = formatAntigravityPlanName(value)
        if (formatted) return formatted
      } else if (isRecord(value)) {
        const nested = asString(value['name']) ?? asString(value['id']) ?? asString(value['tier'])
        const formatted = formatAntigravityPlanName(nested)
        if (formatted) return formatted
      }
    }
  }

  return null
}

function collectBucketsFromJson(root: Record<string, unknown>, now: number): NormalizedBucket[] {
  const buckets: NormalizedBucket[] = []

  const command = isRecord(root['command']) ? root['command'] : null
  const commandData = command && isRecord(command['data']) ? command['data'] : null
  const data = isRecord(root['data']) ? root['data'] : null
  const containers = [commandData, command, data, root].filter(isRecord)

  const pushBucketObj = (obj: Record<string, unknown>, fallbackGroupName: string, fallbackId = ''): void => {
    const remainingPct = extractRemainingPct(obj)
    if (remainingPct === null) return

    const id = asString(obj['id']) ?? asString(obj['bucket_id']) ?? fallbackId
    const name = asString(obj['name']) ?? asString(obj['label']) ?? ''
    const groupName =
      asString(obj['group']) ?? asString(obj['group_name']) ?? fallbackGroupName
    const windowField = asString(obj['window']) ?? asString(obj['window_type']) ?? ''

    const { poolId, poolLabel } = classifyPool(id, groupName)
    const windowKind = classifyWindow(id, windowField, name)
    const resetAt = normalizeAntigravityResetAt(
      obj['reset_time'] ?? obj['resetTime'] ?? obj['resets_at'] ?? obj['resetsAt'],
      obj['reset_in_seconds'] ?? obj['resetInSeconds'] ?? obj['seconds_to_reset'],
      now
    )

    buckets.push({
      poolId,
      poolLabel,
      windowKind,
      remainingPct,
      resetAt
    })
  }

  // 1. Primary official schema: groups[].buckets[]
  for (const container of containers) {
    const groups = container['groups']
    if (Array.isArray(groups) && groups.length > 0) {
      for (const group of groups) {
        if (!isRecord(group)) continue
        const groupName = asString(group['name']) ?? asString(group['id']) ?? ''
        const groupBuckets = group['buckets']
        if (Array.isArray(groupBuckets)) {
          for (const bucket of groupBuckets) {
            if (isRecord(bucket)) {
              pushBucketObj(bucket, groupName)
            }
          }
        }
      }
      if (buckets.length > 0) return buckets
    }
  }

  // 2. Flat buckets[] schema
  for (const container of containers) {
    const flatBuckets = container['buckets']
    if (Array.isArray(flatBuckets) && flatBuckets.length > 0) {
      for (const bucket of flatBuckets) {
        if (isRecord(bucket)) {
          pushBucketObj(bucket, '')
        }
      }
      if (buckets.length > 0) return buckets
    }
  }

  // 3. Keyed quota map schema (e.g. quota: { "gemini-5h": { remaining_fraction, reset_time } })
  for (const container of containers) {
    const quotaMap = container['quota']
    if (isRecord(quotaMap)) {
      for (const [key, value] of Object.entries(quotaMap)) {
        if (isRecord(value)) {
          pushBucketObj(value, '', key)
        }
      }
      if (buckets.length > 0) return buckets
    }
  }

  return buckets
}

function collectBucketsFromPlainText(text: string, now: number): NormalizedBucket[] {
  const buckets: NormalizedBucket[] = []
  let currentGroup = 'Gemini Models'

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue

    // Group header lines without percentage values
    if (!line.includes('%')) {
      if (/claude|gpt|third[\s-]?party/i.test(line)) {
        currentGroup = 'Claude and GPT models'
        continue
      }
      if (/argon/i.test(line)) {
        currentGroup = 'Gemini 4 Argon'
        continue
      }
      if (/gemini/i.test(line)) {
        currentGroup = 'Gemini Models'
        continue
      }
    }

    const pctMatch = line.match(/(\d+(?:\.\d+)?)\s*%/)
    if (!pctMatch) continue

    const isWindowLine = /(5\s*h|five\s*hour|weekly|week|7\s*d|limit|remaining|used|남음|사용)/i.test(
      line
    )
    if (!isWindowLine) continue

    const rawNum = Number(pctMatch[1])
    if (!Number.isFinite(rawNum)) continue
    const isUsed = /\bused\b|사용량|소진/i.test(line) && !/remaining|left|남음/i.test(line)
    const remainingPct = clampPercentage(isUsed ? 100 - rawNum : rawNum)

    const inlineGroup = /claude|gpt|3p/i.test(line)
      ? 'Claude and GPT models'
      : /argon/i.test(line)
        ? 'Gemini 4 Argon'
        : /gemini/i.test(line)
          ? 'Gemini Models'
          : currentGroup

    const { poolId, poolLabel } = classifyPool('', inlineGroup)
    const windowKind = classifyWindow('', line, line)

    const resetSegment = line.match(/resets?\s+(?:in\s+)?([^)]+)/i)?.[1]?.trim() ?? null
    const resetAt = resetSegment ? normalizeAntigravityResetAt(resetSegment, null, now) : null

    buckets.push({
      poolId,
      poolLabel,
      windowKind,
      remainingPct,
      resetAt
    })
  }

  return buckets
}

const POOL_SORT_RANK: Record<string, number> = {
  gemini: 0,
  third_party: 1,
  argon: 2
}

function finalizeParsedUsage(
  buckets: NormalizedBucket[],
  planName: string | null
): ParsedAntigravityUsage {
  const poolMap = new Map<string, ProviderQuotaPool>()

  for (const b of buckets) {
    let pool = poolMap.get(b.poolId)
    if (!pool) {
      pool = {
        id: b.poolId,
        label: b.poolLabel,
        sessionRemainingPct: null,
        sessionResetAt: null,
        weeklyRemainingPct: null,
        weeklyResetAt: null
      }
      poolMap.set(b.poolId, pool)
    }

    if (b.windowKind === '5h') {
      if (pool.sessionRemainingPct === null || b.remainingPct < pool.sessionRemainingPct) {
        pool.sessionRemainingPct = b.remainingPct
        pool.sessionResetAt = b.resetAt
      }
    } else {
      if (pool.weeklyRemainingPct === null || b.remainingPct < pool.weeklyRemainingPct) {
        pool.weeklyRemainingPct = b.remainingPct
        pool.weeklyResetAt = b.resetAt
      }
    }
  }

  const pools = [...poolMap.values()].sort((a, b) => {
    const rankA = POOL_SORT_RANK[a.id] ?? 10
    const rankB = POOL_SORT_RANK[b.id] ?? 10
    if (rankA !== rankB) return rankA - rankB
    return a.label.localeCompare(b.label)
  })

  interface Candidate {
    pct: number
    resetAt: string | null
    windowRank: number // 0 = 5h, 1 = weekly
    poolRank: number
    label: string
  }

  const candidates: Candidate[] = []
  let lowestWeeklyPct: number | null = null
  let lowestWeeklyResetAt: string | null = null

  for (const pool of pools) {
    const poolRank = POOL_SORT_RANK[pool.id] ?? 10

    if (pool.sessionRemainingPct !== null) {
      candidates.push({
        pct: pool.sessionRemainingPct,
        resetAt: pool.sessionResetAt,
        windowRank: 0,
        poolRank,
        label: `${pool.label} 5시간`
      })
    }

    if (pool.weeklyRemainingPct !== null) {
      candidates.push({
        pct: pool.weeklyRemainingPct,
        resetAt: pool.weeklyResetAt,
        windowRank: 1,
        poolRank,
        label: `${pool.label} 주간`
      })

      if (lowestWeeklyPct === null || pool.weeklyRemainingPct < lowestWeeklyPct) {
        lowestWeeklyPct = pool.weeklyRemainingPct
        lowestWeeklyResetAt = pool.weeklyResetAt
      }
    }
  }

  candidates.sort((a, b) => {
    if (a.pct !== b.pct) return a.pct - b.pct
    if (a.windowRank !== b.windowRank) return a.windowRank - b.windowRank
    const aHasReset = a.resetAt !== null ? 0 : 1
    const bHasReset = b.resetAt !== null ? 0 : 1
    if (aHasReset !== bHasReset) return aHasReset - bHasReset
    if (a.resetAt && b.resetAt && a.resetAt !== b.resetAt) {
      return a.resetAt.localeCompare(b.resetAt)
    }
    return a.poolRank - b.poolRank
  })

  const tightest = candidates[0]

  return {
    pools,
    sessionRemainingPct: tightest.pct,
    sessionResetAt: tightest.resetAt,
    weeklyRemainingPct: lowestWeeklyPct,
    weeklyResetAt: lowestWeeklyResetAt,
    activePoolLabel: tightest.label,
    planName,
    bucketCount: buckets.length
  }
}

/**
 * Pure parser for `agy --output-format json -p /usage` stdout/stderr output.
 */
export function parseAntigravityUsageOutput(
  stdout: string,
  stderr: string = '',
  now: number = Date.now()
): AntigravityParseOutcome {
  const combinedText = `${stdout}\n${stderr}`.trim()

  if (UNSUPPORTED_FLAG_PATTERNS.some((pattern) => pattern.test(combinedText))) {
    return {
      kind: 'unsupported_version',
      message:
        '설치된 Antigravity CLI(agy) 버전이 낮아 JSON 사용량 조회를 지원하지 않습니다. 터미널에서 agy update로 1.1.11 이상으로 업데이트해 주세요.',
      diagnostic: 'agy CLI --output-format json 미지원 (구버전)'
    }
  }

  const jsonCandidates = extractJsonCandidates(stdout)
  let jsonErrorText: string | null = null
  let detectedPlan: string | null = null

  for (const candidate of jsonCandidates) {
    if (!isRecord(candidate)) continue

    if (!detectedPlan) {
      detectedPlan = extractPlanNameFromObject(candidate)
    }

    const status = asString(candidate['status'])?.toUpperCase()
    const errorField =
      asString(candidate['error']) ??
      (isRecord(candidate['error']) ? asString(candidate['error']['message']) : null) ??
      asString(candidate['message'])

    if (status === 'ERROR' || status === 'FAILED' || status === 'AUTH_REQUIRED') {
      jsonErrorText = errorField ?? `status=${status}`
    }

    const buckets = collectBucketsFromJson(candidate, now)
    if (buckets.length > 0) {
      return {
        kind: 'ok',
        data: finalizeParsedUsage(buckets, detectedPlan)
      }
    }

    // Some versions may place formatted /usage text inside `response`
    const responseText = asString(candidate['response'])
    if (responseText) {
      const textBuckets = collectBucketsFromPlainText(responseText, now)
      if (textBuckets.length > 0) {
        return {
          kind: 'ok',
          data: finalizeParsedUsage(textBuckets, detectedPlan)
        }
      }
      if (AUTH_ERROR_PATTERNS.some((pattern) => pattern.test(responseText))) {
        return {
          kind: 'auth_required',
          message:
            'Antigravity CLI 로그인이 필요합니다. 터미널에서 agy를 실행해 Google 계정으로 로그인해 주세요.',
          diagnostic: 'agy CLI 응답에서 미인증 상태 감지'
        }
      }
    }
  }

  // Plain-text stdout fallback (when JSON envelope isn't emitted)
  const plainBuckets = collectBucketsFromPlainText(stdout, now)
  if (plainBuckets.length > 0) {
    return {
      kind: 'ok',
      data: finalizeParsedUsage(plainBuckets, detectedPlan)
    }
  }

  const authCheckText = `${jsonErrorText ?? ''}\n${combinedText}`
  if (AUTH_ERROR_PATTERNS.some((pattern) => pattern.test(authCheckText))) {
    return {
      kind: 'auth_required',
      message:
        'Antigravity CLI 로그인이 필요합니다. 터미널에서 agy를 실행해 Google 계정으로 로그인해 주세요.',
      diagnostic: 'agy CLI 미인증 오류'
    }
  }

  if (jsonErrorText) {
    return {
      kind: 'error',
      message: `Antigravity 사용량 조회 실패: ${jsonErrorText.slice(0, 140)}`,
      diagnostic: `agy CLI ERROR: ${jsonErrorText.slice(0, 140)}`
    }
  }

  return {
    kind: 'error',
    message: 'Antigravity CLI(/usage) 응답에서 사용량 정보를 찾지 못했습니다.',
    diagnostic: combinedText
      ? `파싱 실패 (${combinedText.slice(0, 120).replace(/\s+/g, ' ')})`
      : 'agy CLI 빈 출력'
  }
}

export function buildAntigravityProviderUsage(
  parsed: ParsedAntigravityUsage,
  now: number = Date.now()
): ProviderUsage {
  return {
    id: 'antigravity',
    status: 'ok',
    sessionRemainingPct: parsed.sessionRemainingPct,
    sessionResetAt: parsed.sessionResetAt,
    weeklyRemainingPct: parsed.weeklyRemainingPct,
    weeklyResetAt: parsed.weeklyResetAt,
    planName: parsed.planName,
    pools: parsed.pools,
    activePoolLabel: parsed.activePoolLabel,
    updatedAt: now
  }
}
