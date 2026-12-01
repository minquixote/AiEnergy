export type ProviderId = 'chatgpt' | 'gemini' | 'claude' | 'antigravity'

export type ProviderStatus = 'ok' | 'auth_required' | 'error'

export interface ProviderQuotaPool {
  id: string // 예: 'gemini' | 'third_party' | 'argon'
  label: string // 예: 'Gemini' | 'Claude·GPT'
  sessionRemainingPct: number | null // 5시간 잔여 % (0 ~ 100)
  sessionResetAt: string | null // ISO 시각 또는 원문
  weeklyRemainingPct: number | null // 주간 잔여 % (0 ~ 100)
  weeklyResetAt: string | null
}

export interface ProviderUsage {
  id: ProviderId
  status: ProviderStatus
  sessionRemainingPct: number | null // 0 ~ 100
  sessionResetAt: string | null // 원문 또는 ISO 시각
  weeklyRemainingPct: number | null // 0 ~ 100
  weeklyResetAt: string | null
  updatedAt: number // timestamp
  planName?: string | null // 현재 계정의 실제 구독제 (예: Pro 100, Pro 200, Go, Pro, Ultra, Max)
  pools?: ProviderQuotaPool[] // 다중 모델 풀 상세 (예: Antigravity Gemini / Claude·GPT)
  activePoolLabel?: string | null // 메인 게이지 기준 풀/윈도우 (예: 'Claude·GPT 5시간')
  errorMessage?: string
}

export type EnergyLevel = 'high' | 'medium' | 'low' | 'unknown'

export type RefreshIntervalMinutes = 1 | 5 | 10 | 15

export type ThemePreference = 'dark' | 'light' | 'system'

export type DataSourceMode = 'mock' | 'live'

export type MockScenarioId = 'balanced' | 'healthy' | 'warning' | 'auth_issue'

export interface ProviderMeta {
  id: ProviderId
  name: string
  planLabel: string
  partition: `persist:${ProviderId}`
  loginUrl: string
  usageUrl: string
}

export interface FloatingBarPosition {
  x: number
  y: number
}

export interface AppSettings {
  refreshIntervalMinutes: RefreshIntervalMinutes
  theme: ThemePreference
  notificationsEnabled: boolean
  showTrayPercentage: boolean
  showFloatingBar: boolean
  launchAtLogin: boolean
  dataSourceMode: DataSourceMode
  mockScenario: MockScenarioId
  enabledProviders: Record<ProviderId, boolean>
  antigravityCliPath?: string
}

export type TrayBadgeKind = 'percentage' | 'unavailable' | 'alert'

export interface TrayItemSummary {
  id: ProviderId
  status: ProviderStatus
  remainingPct: number | null
  level: EnergyLevel
  badgeKind?: TrayBadgeKind
}

export interface TraySummary {
  items: TrayItemSummary[]
  lowestRemainingPct: number | null
  lowestProviderId: ProviderId | null
  level: EnergyLevel
  connectedCount: number
  enabledCount: number
}

export type HostPlatform = 'darwin' | 'win32' | 'linux' | 'other'

export type ProviderAuthSource =
  | 'codex_cli'
  | 'antigravity_cli'
  | 'imported_session'
  | 'imported_cookie'
  | 'browser_partition'
  | 'none'

export interface ProviderAlertState {
  lastPct: number | null
  lowAlertSent: boolean
  resetAlertSent: boolean
}

export type DebugLogLevel = 'info' | 'warn' | 'error'

export interface DebugLogEntry {
  id: string
  timestamp: number
  providerId: ProviderId | 'system'
  level: DebugLogLevel
  strategy?: string
  httpStatus?: number
  message: string
  snippet?: string
}

export interface AppSnapshot {
  usages: Record<ProviderId, ProviderUsage>
  settings: AppSettings
  traySummary: TraySummary
  lastUpdatedAt: number | null
  cooldownUntil: number
  platform: HostPlatform
  systemTheme: 'dark' | 'light'
  isRefreshing: boolean
  authSources: Record<ProviderId, ProviderAuthSource>
  appVersion: string
  isPackaged: boolean
  debugLogCount: number
}

export interface RefreshResult {
  refreshed: boolean
  cooldownRemainingMs: number
  snapshot: AppSnapshot
}

export interface LoginWindowResult {
  opened: boolean
  providerId: ProviderId
  note?: string
}

export interface ImportSessionResult {
  ok: boolean
  error?: string
  snapshot: AppSnapshot
}
