import { useEffect, useState } from 'react'
import {
  Check,
  ChevronRight,
  ExternalLink,
  FileText,
  KeyRound,
  LogIn,
  LogOut,
  Monitor,
  Moon,
  RefreshCw,
  Sun,
  Terminal
} from 'lucide-react'
import {
  APP_AUTHOR,
  APP_NAME,
  MOCK_SCENARIOS,
  PROVIDER_META,
  PROVIDER_ORDER,
  REFRESH_INTERVAL_OPTIONS
} from '@shared/constants'
import type {
  AppSettings,
  DataSourceMode,
  HostPlatform,
  ImportSessionResult,
  MockScenarioId,
  ProviderAuthSource,
  ProviderId,
  ProviderUsage,
  ThemePreference
} from '@shared/types'
import { ProviderIcon } from './ProviderIcon'

interface SettingsViewProps {
  settings: AppSettings
  usages: Record<ProviderId, ProviderUsage>
  platform: HostPlatform
  authSources: Record<ProviderId, ProviderAuthSource>
  appVersion: string
  isPackaged: boolean
  debugLogCount: number
  initialExpandedProvider: ProviderId | null
  onUpdateSettings: (patch: Partial<AppSettings>) => void
  onSelectMockScenario: (scenario: MockScenarioId) => void
  onOpenLogin: (providerId: ProviderId) => void
  onImportProviderSession: (providerId: ProviderId, rawInput: string) => Promise<ImportSessionResult>
  onOpenExternalProviderPage: (providerId: ProviderId) => void
  onDetectCodexCli: () => void
  onDisconnect: (providerId: ProviderId) => void
  onOpenDebugLogs: () => void
  onResetFloatingBarPosition: () => void
  onConnectSuccess: () => void
}

function ToggleSwitch({
  id,
  checked,
  onChange,
  label
}: {
  id: string
  checked: boolean
  onChange: (next: boolean) => void
  label: string
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer"
      style={{
        backgroundColor: checked ? 'var(--energy-high)' : 'var(--surface-subtle)'
      }}
    >
      <span
        className="inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform"
        style={{
          transform: checked ? 'translateX(19px)' : 'translateX(3px)'
        }}
      />
    </button>
  )
}

function getAuthSourceLabel(source: ProviderAuthSource, platform: HostPlatform): string {
  const encLabel = platform === 'darwin' ? '키체인 암호화' : '로컬 OS 암호화'
  switch (source) {
    case 'codex_cli':
      return platform === 'win32'
        ? 'Codex CLI 자동 연동 (%USERPROFILE%\\.codex\\auth.json)'
        : 'Codex CLI 자동 연동 (~/.codex/auth.json)'
    case 'antigravity_cli':
      return 'Antigravity CLI 자동 연동 (agy)'
    case 'imported_session':
      return `브라우저 세션 연동됨 (${encLabel})`
    case 'imported_cookie':
      return `브라우저 쿠키 연동됨 (${encLabel})`
    case 'browser_partition':
      return '앱 내 로그인 세션'
    default:
      return '미연결'
  }
}

function getCompactSubLabel(
  enabled: boolean,
  dataSourceMode: DataSourceMode,
  isConnected: boolean,
  source: ProviderAuthSource
): string {
  if (!enabled) return '숨김'
  if (dataSourceMode === 'mock') return isConnected ? 'Mock 연동' : '로그인 필요'
  if (!isConnected) return '연결 필요'
  if (source === 'codex_cli') return 'Codex CLI'
  if (source === 'antigravity_cli') return 'agy CLI'
  if (source === 'imported_session') return '세션 연동됨'
  if (source === 'imported_cookie') return '쿠키 연동됨'
  return '연동됨'
}

export function SettingsView({
  settings,
  usages,
  platform,
  authSources,
  appVersion,
  isPackaged,
  debugLogCount,
  initialExpandedProvider,
  onUpdateSettings,
  onSelectMockScenario,
  onOpenLogin,
  onImportProviderSession,
  onOpenExternalProviderPage,
  onDetectCodexCli,
  onDisconnect,
  onOpenDebugLogs,
  onResetFloatingBarPosition,
  onConnectSuccess
}: SettingsViewProps) {
  const [expandedProvider, setExpandedProvider] = useState<ProviderId | null>(
    initialExpandedProvider
  )
  const [inputs, setInputs] = useState<Record<ProviderId, string>>({
    chatgpt: '',
    gemini: '',
    claude: '',
    antigravity: settings.antigravityCliPath ?? ''
  })
  const [errors, setErrors] = useState<Partial<Record<ProviderId, string | null>>>({})
  const [submittingId, setSubmittingId] = useState<ProviderId | null>(null)

  useEffect(() => {
    if (initialExpandedProvider) {
      setExpandedProvider(initialExpandedProvider)
    }
  }, [initialExpandedProvider])

  useEffect(() => {
    setInputs((prev) => ({
      ...prev,
      antigravity: settings.antigravityCliPath ?? ''
    }))
  }, [settings.antigravityCliPath])

  const themeOptions: ReadonlyArray<{
    id: ThemePreference
    label: string
    Icon: typeof Moon
  }> = [
    { id: 'dark', label: '다크', Icon: Moon },
    { id: 'light', label: '라이트', Icon: Sun },
    { id: 'system', label: '시스템', Icon: Monitor }
  ]

  const sourceOptions: ReadonlyArray<{ id: DataSourceMode; label: string }> = [
    { id: 'live', label: '실연동 (LIVE)' },
    { id: 'mock', label: 'Mock 테스트' }
  ]

  const handleImportSubmit = async (providerId: ProviderId): Promise<void> => {
    setErrors((prev) => ({ ...prev, [providerId]: null }))
    setSubmittingId(providerId)
    try {
      const result = await onImportProviderSession(providerId, inputs[providerId])
      if (!result.ok) {
        setErrors((prev) => ({
          ...prev,
          [providerId]: result.error ?? '연결에 실패했습니다.'
        }))
        return
      }
      if (providerId !== 'antigravity') {
        setInputs((prev) => ({ ...prev, [providerId]: '' }))
      }
      setExpandedProvider(null)
      onConnectSuccess()
    } finally {
      setSubmittingId(null)
    }
  }

  return (
    <div className="settings-scroll flex flex-col gap-3 p-3">
      {/* Section 0: Data source mode */}
      <section className="surface-card p-3">
        <div className="mb-1.5 flex items-center justify-between">
          <h2 className="text-[11.5px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
            데이터 소스
          </h2>
          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            4종 플랫폼 실연동 지원
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {sourceOptions.map((opt) => {
            const active = settings.dataSourceMode === opt.id
            return (
              <button
                key={opt.id}
                id={`btn-source-${opt.id}`}
                type="button"
                onClick={() => onUpdateSettings({ dataSourceMode: opt.id })}
                className="rounded-lg py-1.5 text-[11.5px] font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--text-primary)' : 'var(--surface-subtle)',
                  color: active ? 'var(--surface-shell)' : 'var(--text-secondary)'
                }}
              >
                {opt.label}
              </button>
            )
          })}
        </div>
      </section>

      {/* Section 1: Provider login & visibility */}
      <section className="surface-card p-3">
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="text-[11.5px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
            플랫폼 연결 및 표시
          </h2>
          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            미구독 플랫폼 숨김 가능
          </span>
        </div>

        <div className="flex flex-col gap-2">
          {PROVIDER_ORDER.map((id) => {
            const meta = PROVIDER_META[id]
            const enabled = settings.enabledProviders[id]
            const usage = usages[id]
            const isConnected = usage.status === 'ok'
            const authSource = authSources[id]
            const isLiveMode = settings.dataSourceMode === 'live'
            const isExpanded = isLiveMode && enabled && expandedProvider === id
            const isSubmitting = submittingId === id
            const inputValue = inputs[id]
            const errorMsg = errors[id]

            const subLabel = getCompactSubLabel(
              enabled,
              settings.dataSourceMode,
              isConnected,
              authSource
            )

            return (
              <div key={id} className="flex flex-col gap-1.5">
                <div
                  className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-2"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    opacity: enabled ? 1 : 0.62
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <ProviderIcon id={id} className="h-3.5 w-3.5 shrink-0" />
                    <div className="min-w-0">
                      <div className="truncate text-[12px] font-medium leading-tight">
                        {meta.name}
                      </div>
                      <div className="truncate text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {subLabel}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {enabled && (
                      <>
                        {isLiveMode ? (
                          <button
                            id={`btn-toggle-connect-${id}`}
                            type="button"
                            onClick={() =>
                              setExpandedProvider((prev) => (prev === id ? null : id))
                            }
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium transition-colors cursor-pointer"
                            style={{
                              backgroundColor: isExpanded
                                ? 'var(--text-primary)'
                                : 'var(--surface-card)',
                              color: isExpanded
                                ? 'var(--surface-shell)'
                                : 'var(--text-primary)',
                              border: '1px solid var(--border-hairline)'
                            }}
                          >
                            <KeyRound className="h-3 w-3" />
                            {isConnected ? '세션 관리' : '연결'}
                          </button>
                        ) : (
                          <button
                            id={`btn-login-${id}`}
                            type="button"
                            onClick={() => onOpenLogin(id)}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium transition-colors cursor-pointer"
                            style={{
                              backgroundColor: 'var(--surface-card)',
                              color: 'var(--text-primary)',
                              border: '1px solid var(--border-hairline)'
                            }}
                          >
                            <LogIn className="h-3 w-3" />
                            {isConnected ? '재로그인' : '로그인'}
                          </button>
                        )}

                        {(isConnected || (isLiveMode && authSource !== 'none')) && (
                          <button
                            id={`btn-disconnect-${id}`}
                            type="button"
                            onClick={() => onDisconnect(id)}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer"
                            style={{
                              backgroundColor: 'var(--surface-card)',
                              color: 'var(--text-secondary)',
                              border: '1px solid var(--border-hairline)'
                            }}
                            title={`${meta.name} 로컬 세션 초기화`}
                            aria-label={`${meta.name} 연결 해제`}
                          >
                            <LogOut className="h-3 w-3" />
                          </button>
                        )}
                      </>
                    )}

                    <ToggleSwitch
                      id={`toggle-provider-${id}`}
                      checked={enabled}
                      label={`${meta.name} 표시 토글`}
                      onChange={(next) => {
                        if (!next && expandedProvider === id) {
                          setExpandedProvider(null)
                        }
                        onUpdateSettings({
                          enabledProviders: {
                            ...settings.enabledProviders,
                            [id]: next
                          }
                        })
                      }}
                    />
                  </div>
                </div>

                {/* Tailored inline connection panel per provider */}
                {isExpanded && (
                  <div
                    id={`panel-connect-${id}`}
                    className="flex flex-col gap-2 rounded-lg p-2.5"
                    style={{
                      backgroundColor: 'var(--surface-shell)',
                      border: '1px solid var(--border-hairline)'
                    }}
                  >
                    <div className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span style={{ color: 'var(--text-secondary)' }}>현재 연결 방식</span>
                      <span
                        className="truncate font-medium"
                        style={{
                          color:
                            authSource !== 'none'
                              ? 'var(--energy-high-text)'
                              : 'var(--text-muted)'
                        }}
                      >
                        {getAuthSourceLabel(authSource, platform)}
                      </span>
                    </div>

                    {id === 'chatgpt' && (
                      <>
                        <div
                          className="flex flex-col gap-1.5 pt-2"
                          style={{ borderTop: '1px solid var(--border-hairline)' }}
                        >
                          <div className="text-[11px] font-semibold">
                            방법 1. 브라우저 세션 붙여넣기 (Google 로그인 계정 권장)
                          </div>
                          <button
                            id="btn-open-external-chatgpt"
                            type="button"
                            onClick={() => onOpenExternalProviderPage('chatgpt')}
                            className="flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: 'var(--surface-subtle)',
                              color: 'var(--text-primary)',
                              border: '1px solid var(--border-hairline)'
                            }}
                          >
                            <ExternalLink className="h-3 w-3" />
                            1. 기본 브라우저에서 세션 열기
                          </button>

                          <textarea
                            id="input-session-chatgpt"
                            rows={3}
                            value={inputValue}
                            onChange={(e) => {
                              setInputs((prev) => ({ ...prev, chatgpt: e.target.value }))
                              if (errorMsg) setErrors((prev) => ({ ...prev, chatgpt: null }))
                            }}
                            placeholder={
                              platform === 'darwin'
                                ? '2. 열린 페이지 전체 복사(Cmd+A, Cmd+C) 후 여기에 붙여넣기(Cmd+V)'
                                : '2. 열린 페이지 전체 복사(Ctrl+A, Ctrl+C) 후 여기에 붙여넣기(Ctrl+V)'
                            }
                            className="w-full resize-none rounded-md p-2 text-[10.5px] leading-relaxed outline-none"
                            style={{
                              backgroundColor: 'var(--surface-card)',
                              color: 'var(--text-primary)',
                              border: '1px solid var(--border-strong)'
                            }}
                          />

                          {errorMsg && (
                            <p
                              className="text-[10.5px] leading-snug"
                              style={{ color: 'var(--energy-low-text)' }}
                            >
                              {errorMsg}
                            </p>
                          )}

                          <button
                            id="btn-submit-session-chatgpt"
                            type="button"
                            disabled={isSubmitting || !inputValue.trim()}
                            onClick={() => void handleImportSubmit('chatgpt')}
                            className="flex items-center justify-center gap-1.5 rounded-md py-1.5 text-[11px] font-semibold transition-opacity disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                            style={{
                              backgroundColor: 'var(--text-primary)',
                              color: 'var(--surface-shell)'
                            }}
                          >
                            {isSubmitting ? (
                              <RefreshCw className="h-3 w-3 animate-spin" />
                            ) : (
                              <Check className="h-3 w-3" />
                            )}
                            {isSubmitting ? '연결 확인 중...' : '세션 연결 (로컬 암호화 저장)'}
                          </button>
                        </div>

                        <div
                          className="flex flex-col gap-1.5 pt-2"
                          style={{ borderTop: '1px solid var(--border-hairline)' }}
                        >
                          <div className="text-[11px] font-semibold">
                            방법 2. Codex CLI 자동 연동 / 이메일 직접 로그인
                          </div>
                          <p
                            className="text-[10px] leading-snug"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            터미널에서 <code className="font-mono">codex login</code>을 실행해 두면{' '}
                            <code className="font-mono">~/.codex/auth.json</code>을 자동 인식합니다.
                          </p>
                          <div className="grid grid-cols-2 gap-1.5">
                            <button
                              id="btn-detect-codex-cli"
                              type="button"
                              onClick={onDetectCodexCli}
                              className="flex items-center justify-center gap-1 rounded-md py-1.5 text-[10.5px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: 'var(--surface-subtle)',
                                color: 'var(--text-primary)'
                              }}
                            >
                              <Terminal className="h-3 w-3" />
                              Codex 세션 감지
                            </button>
                            <button
                              id="btn-login-chatgpt"
                              type="button"
                              onClick={() => onOpenLogin('chatgpt')}
                              className="flex items-center justify-center gap-1 rounded-md py-1.5 text-[10.5px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: 'var(--surface-subtle)',
                                color: 'var(--text-primary)'
                              }}
                            >
                              <LogIn className="h-3 w-3" />
                              이메일 로그인 창
                            </button>
                          </div>
                        </div>
                      </>
                    )}

                    {id === 'gemini' && (
                      <div
                        className="flex flex-col gap-1.5 pt-2"
                        style={{ borderTop: '1px solid var(--border-hairline)' }}
                      >
                        <div className="text-[11px] font-semibold">
                          Gemini AI Pro / Ultra 웹 사용량 연결
                        </div>
                        <button
                          id="btn-open-external-gemini"
                          type="button"
                          onClick={() => onOpenExternalProviderPage('gemini')}
                          className="flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-medium cursor-pointer"
                          style={{
                            backgroundColor: 'var(--surface-subtle)',
                            color: 'var(--text-primary)',
                            border: '1px solid var(--border-hairline)'
                          }}
                        >
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          1. Gemini 사용량 페이지 열기
                        </button>

                        <p
                          className="text-[10px] leading-relaxed"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          2. 브라우저 개발자 도구(
                          <code className="font-mono">
                            {platform === 'darwin' ? '⌥⌘I' : 'F12'}
                          </code>
                          ) → <strong>Network</strong> 탭 → <strong>Doc</strong> 필터 → 새로고침(
                          <code className="font-mono">
                            {platform === 'darwin' ? '⌘R' : 'F5'}
                          </code>
                          ) 후 <code className="font-mono">usage</code>(또는{' '}
                          <code className="font-mono">executeQuery</code>) 우클릭 →{' '}
                          <strong>
                            {platform === 'darwin'
                              ? 'Copy → Copy as cURL'
                              : 'Copy → Copy as cURL (cmd / bash)'}
                          </strong>
                        </p>

                        <textarea
                          id="input-session-gemini"
                          rows={3}
                          value={inputValue}
                          onChange={(e) => {
                            setInputs((prev) => ({ ...prev, gemini: e.target.value }))
                            if (errorMsg) setErrors((prev) => ({ ...prev, gemini: null }))
                          }}
                          placeholder={
                            platform === 'darwin'
                              ? '3. 복사한 Copy as cURL 전체 또는 Cookie 값을 붙여넣기(Cmd+V)'
                              : '3. 복사한 Copy as cURL(cmd/bash) 또는 Cookie 값을 붙여넣기(Ctrl+V)'
                          }
                          className="w-full resize-none rounded-md p-2 text-[10.5px] leading-relaxed outline-none"
                          style={{
                            backgroundColor: 'var(--surface-card)',
                            color: 'var(--text-primary)',
                            border: '1px solid var(--border-strong)'
                          }}
                        />

                        {errorMsg && (
                          <p
                            className="text-[10.5px] leading-snug"
                            style={{ color: 'var(--energy-low-text)' }}
                          >
                            {errorMsg}
                          </p>
                        )}

                        <button
                          id="btn-submit-session-gemini"
                          type="button"
                          disabled={isSubmitting || !inputValue.trim()}
                          onClick={() => void handleImportSubmit('gemini')}
                          className="flex items-center justify-center gap-1.5 rounded-md py-1.5 text-[11px] font-semibold transition-opacity disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                          style={{
                            backgroundColor: 'var(--text-primary)',
                            color: 'var(--surface-shell)'
                          }}
                        >
                          {isSubmitting ? (
                            <RefreshCw className="h-3 w-3 animate-spin" />
                          ) : (
                            <Check className="h-3 w-3" />
                          )}
                          {isSubmitting ? '연결 확인 중...' : 'Gemini 연결 (로컬 암호화 저장)'}
                        </button>
                      </div>
                    )}

                    {id === 'claude' && (
                      <div
                        className="flex flex-col gap-1.5 pt-2"
                        style={{ borderTop: '1px solid var(--border-hairline)' }}
                      >
                        <div className="text-[11px] font-semibold">
                          Claude Pro / Max 세션 연결
                        </div>
                        <button
                          id="btn-open-external-claude"
                          type="button"
                          onClick={() => onOpenExternalProviderPage('claude')}
                          className="flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-medium cursor-pointer"
                          style={{
                            backgroundColor: 'var(--surface-subtle)',
                            color: 'var(--text-primary)',
                            border: '1px solid var(--border-hairline)'
                          }}
                        >
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          1. Claude 사용량 페이지 열기
                        </button>

                        <textarea
                          id="input-session-claude"
                          rows={2}
                          value={inputValue}
                          onChange={(e) => {
                            setInputs((prev) => ({ ...prev, claude: e.target.value }))
                            if (errorMsg) setErrors((prev) => ({ ...prev, claude: null }))
                          }}
                          placeholder="sessionKey (sk-ant-sid...) 또는 Copy as cURL 붙여넣기"
                          className="w-full resize-none rounded-md p-2 text-[10.5px] leading-relaxed outline-none"
                          style={{
                            backgroundColor: 'var(--surface-card)',
                            color: 'var(--text-primary)',
                            border: '1px solid var(--border-strong)'
                          }}
                        />

                        {errorMsg && (
                          <p
                            className="text-[10.5px] leading-snug"
                            style={{ color: 'var(--energy-low-text)' }}
                          >
                            {errorMsg}
                          </p>
                        )}

                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            id="btn-submit-session-claude"
                            type="button"
                            disabled={isSubmitting || !inputValue.trim()}
                            onClick={() => void handleImportSubmit('claude')}
                            className="flex items-center justify-center gap-1 rounded-md py-1.5 text-[10.5px] font-semibold transition-opacity disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                            style={{
                              backgroundColor: 'var(--text-primary)',
                              color: 'var(--surface-shell)'
                            }}
                          >
                            {isSubmitting ? (
                              <RefreshCw className="h-3 w-3 animate-spin" />
                            ) : (
                              <Check className="h-3 w-3" />
                            )}
                            세션 연결
                          </button>

                          <button
                            id="btn-login-claude"
                            type="button"
                            onClick={() => onOpenLogin('claude')}
                            className="flex items-center justify-center gap-1 rounded-md py-1.5 text-[10.5px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: 'var(--surface-subtle)',
                              color: 'var(--text-primary)'
                            }}
                          >
                            <LogIn className="h-3 w-3" />
                            이메일 로그인 창
                          </button>
                        </div>
                      </div>
                    )}

                    {id === 'antigravity' && (
                      <div
                        className="flex flex-col gap-1.5 pt-2"
                        style={{ borderTop: '1px solid var(--border-hairline)' }}
                      >
                        <div className="text-[11px] font-semibold">
                          Antigravity 공식 CLI (agy) 자동 연동
                        </div>
                        <p
                          className="text-[10px] leading-relaxed"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          설치된 공식 <code className="font-mono">agy</code> CLI의{' '}
                          <code className="font-mono">/usage</code> 명령만 읽기 전용으로 호출하여
                          토큰 소모나 OAuth 추출 없이 <strong>Gemini</strong> 및{' '}
                          <strong>Claude·GPT</strong> 잔여량을 안전하게 조회합니다.
                        </p>
                        <p
                          className="text-[10px] leading-relaxed"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {platform === 'win32' ? (
                            <>
                              미설치 시 PowerShell에서{' '}
                              <code className="font-mono">
                                irm https://antigravity.google/cli/install.ps1 | iex
                              </code>{' '}
                              설치 후 <code className="font-mono">agy</code>로 Google 로그인해
                              주세요.
                            </>
                          ) : (
                            <>
                              미설치 시 터미널에서{' '}
                              <code className="font-mono">
                                curl -fsSL https://antigravity.google/cli/install.sh | bash
                              </code>{' '}
                              설치 후 <code className="font-mono">agy</code>로 Google 로그인해
                              주세요.
                            </>
                          )}
                        </p>

                        <button
                          id="btn-open-external-antigravity"
                          type="button"
                          onClick={() => onOpenExternalProviderPage('antigravity')}
                          className="flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-medium cursor-pointer"
                          style={{
                            backgroundColor: 'var(--surface-subtle)',
                            color: 'var(--text-primary)',
                            border: '1px solid var(--border-hairline)'
                          }}
                        >
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          Antigravity CLI 설치 안내 열기
                        </button>

                        <div className="flex flex-col gap-1 pt-1">
                          <label
                            htmlFor="input-session-antigravity"
                            className="text-[10px] font-medium"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            선택 사항: agy 실행 파일 경로 직접 지정 (비우면 자동 감지)
                          </label>
                          <input
                            id="input-session-antigravity"
                            type="text"
                            value={inputValue}
                            onChange={(e) => {
                              setInputs((prev) => ({ ...prev, antigravity: e.target.value }))
                              if (errorMsg) setErrors((prev) => ({ ...prev, antigravity: null }))
                            }}
                            placeholder={
                              platform === 'win32'
                                ? '예: C:\\Users\\name\\AppData\\Local\\agy\\bin\\agy.exe'
                                : '예: ~/.local/bin/agy 또는 /opt/homebrew/bin/agy'
                            }
                            className="w-full rounded-md px-2 py-1.5 font-mono text-[10px] outline-none"
                            style={{
                              backgroundColor: 'var(--surface-card)',
                              color: 'var(--text-primary)',
                              border: '1px solid var(--border-strong)'
                            }}
                          />
                        </div>

                        {errorMsg && (
                          <p
                            className="text-[10.5px] leading-snug"
                            style={{ color: 'var(--energy-low-text)' }}
                          >
                            {errorMsg}
                          </p>
                        )}

                        <button
                          id="btn-submit-session-antigravity"
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => void handleImportSubmit('antigravity')}
                          className="flex items-center justify-center gap-1.5 rounded-md py-1.5 text-[11px] font-semibold transition-opacity disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                          style={{
                            backgroundColor: 'var(--text-primary)',
                            color: 'var(--surface-shell)'
                          }}
                        >
                          {isSubmitting ? (
                            <RefreshCw className="h-3 w-3 animate-spin" />
                          ) : (
                            <Terminal className="h-3 w-3" />
                          )}
                          {isSubmitting ? 'Antigravity CLI 조회 중...' : 'Antigravity CLI 감지 및 연결'}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>

      {/* Section 2: Refresh interval, theme, tray options, notifications */}
      <section className="surface-card flex flex-col gap-3 p-3">
        <div>
          <span
            className="mb-1.5 block text-[11.5px] font-semibold"
            style={{ color: 'var(--text-secondary)' }}
          >
            자동 갱신 주기
          </span>
          <div className="grid grid-cols-4 gap-1.5">
            {REFRESH_INTERVAL_OPTIONS.map((minutes) => {
              const active = settings.refreshIntervalMinutes === minutes
              return (
                <button
                  key={minutes}
                  id={`btn-interval-${minutes}`}
                  type="button"
                  onClick={() => onUpdateSettings({ refreshIntervalMinutes: minutes })}
                  className="rounded-lg py-1.5 text-[11.5px] font-medium tabular-nums transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--text-primary)' : 'var(--surface-subtle)',
                    color: active ? 'var(--surface-shell)' : 'var(--text-secondary)'
                  }}
                >
                  {minutes}분
                </button>
              )
            })}
          </div>
        </div>

        <div>
          <span
            className="mb-1.5 block text-[11.5px] font-semibold"
            style={{ color: 'var(--text-secondary)' }}
          >
            테마
          </span>
          <div className="grid grid-cols-3 gap-1.5">
            {themeOptions.map(({ id, label, Icon }) => {
              const active = settings.theme === id
              return (
                <button
                  key={id}
                  id={`btn-theme-${id}`}
                  type="button"
                  onClick={() => onUpdateSettings({ theme: id })}
                  className="flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11.5px] font-medium transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--text-primary)' : 'var(--surface-subtle)',
                    color: active ? 'var(--surface-shell)' : 'var(--text-secondary)'
                  }}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              )
            })}
          </div>
        </div>

        <div
          className="flex flex-col gap-2.5 pt-2.5"
          style={{ borderTop: '1px solid var(--border-hairline)' }}
        >
          {platform !== 'darwin' && (
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[12px] font-medium">항상 위 미니 바 표시</div>
                <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  화면 구석에 드래그 가능한 [아이콘][배터리%] 상시 표시
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {settings.showFloatingBar && (
                  <button
                    id="btn-reset-floating-bar"
                    type="button"
                    onClick={onResetFloatingBarPosition}
                    className="rounded-md px-2 py-1 text-[10px] font-medium transition-colors cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      color: 'var(--text-secondary)',
                      border: '1px solid var(--border-hairline)'
                    }}
                    title="미니 바를 현재 모니터 오른쪽 아래로 재배치하고 맨 앞으로 가져옵니다"
                  >
                    위치 초기화
                  </button>
                )}
                <ToggleSwitch
                  id="toggle-floating-bar"
                  checked={settings.showFloatingBar}
                  label="항상 위 미니 바 표시"
                  onChange={(next) => onUpdateSettings({ showFloatingBar: next })}
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[12px] font-medium">
                {platform === 'darwin' ? '메뉴바 그래픽 안에 % 표시' : '미니 바 그래픽 안에 % 표시'}
              </div>
              <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                활성화된 플랫폼별 배터리 내부에 잔여 % 숫자 표시
              </div>
            </div>
            <ToggleSwitch
              id="toggle-tray-percentage"
              checked={settings.showTrayPercentage}
              label="배터리 그래픽 내부 퍼센트 표시"
              onChange={(next) => onUpdateSettings({ showTrayPercentage: next })}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[12px] font-medium">데스크톱 알림</div>
              <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                20% 이하 진입 또는 100% 초기화 시 1회 알림
              </div>
            </div>
            <ToggleSwitch
              id="toggle-notifications"
              checked={settings.notificationsEnabled}
              label="OS 데스크톱 알림"
              onChange={(next) => onUpdateSettings({ notificationsEnabled: next })}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[12px] font-medium">로그인 시 자동 실행</div>
              <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                {isPackaged
                  ? platform === 'darwin'
                    ? 'OS 로그인 시 메뉴바에서 자동으로 시작'
                    : 'Windows 로그인 시 트레이에서 자동으로 시작'
                  : '설정 저장됨 · 설치 앱(.dmg/.exe)에서 OS 자동 실행 적용'}
              </div>
            </div>
            <ToggleSwitch
              id="toggle-launch-at-login"
              checked={settings.launchAtLogin}
              label="로그인 시 자동 실행"
              onChange={(next) => onUpdateSettings({ launchAtLogin: next })}
            />
          </div>
        </div>
      </section>

      {/* Section 3: Mock scenario switcher */}
      {settings.dataSourceMode === 'mock' && (
        <section className="surface-card p-3">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[11.5px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
              Mock 테스트 시나리오
            </h2>
            <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              UI 및 알림 검증
            </span>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {MOCK_SCENARIOS.map((item) => {
              const active = settings.mockScenario === item.id
              return (
                <button
                  key={item.id}
                  id={`btn-mock-${item.id}`}
                  type="button"
                  onClick={() => onSelectMockScenario(item.id)}
                  className="rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--text-primary)' : 'var(--surface-subtle)',
                    color: active ? 'var(--surface-shell)' : 'var(--text-primary)'
                  }}
                >
                  <div className="text-[11px] font-semibold leading-tight">{item.label}</div>
                  <div
                    className="mt-0.5 text-[9.5px] leading-snug"
                    style={{
                      opacity: active ? 0.78 : 0.65
                    }}
                  >
                    {item.description}
                  </div>
                </button>
              )
            })}
          </div>
        </section>
      )}

      {/* Section 4: Diagnostics & Debug Log Viewer */}
      <section className="surface-card p-2">
        <button
          id="btn-open-debug-logs"
          type="button"
          onClick={onOpenDebugLogs}
          className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            color: 'var(--text-primary)'
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
            <div className="min-w-0">
              <div className="text-[11.5px] font-medium leading-tight">진단 및 디버그 로그</div>
              <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                v{appVersion} · 수집 전략·오류 확인 및 복사
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <span
              className="rounded px-1.5 py-[1px] text-[10px] font-medium tabular-nums"
              style={{
                backgroundColor: 'var(--surface-card)',
                color: 'var(--text-secondary)'
              }}
            >
              {debugLogCount}건
            </span>
            <ChevronRight className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />
          </div>
        </button>
      </section>

      {/* Creator & version attribution */}
      <div
        className="flex items-center justify-between gap-2 px-1.5 pb-0.5 text-[10px]"
        style={{ color: 'var(--text-muted)' }}
      >
        <span className="truncate">
          {APP_NAME} v{appVersion}
        </span>
        <span className="shrink-0">
          제작 {APP_AUTHOR.name} ·{' '}
          <a
            href={`mailto:${APP_AUTHOR.email}`}
            className="underline-offset-2 hover:underline"
            style={{ color: 'var(--text-secondary)' }}
          >
            {APP_AUTHOR.email}
          </a>
        </span>
      </div>
    </div>
  )
}
