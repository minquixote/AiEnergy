# AI Energy Bar

macOS 메뉴바와 Windows 시스템 트레이·미니 바에서 개인이 구독 중인 **ChatGPT**, **Google Gemini**, **Claude**, **Google Antigravity**의 남은 사용량을 실시간 에너지바와 `%`로 한눈에 확인하는 로컬 전용 경량 데스크톱 위젯입니다.

[![Latest Release](https://img.shields.io/github/v/release/minquixote/AiEnergy?label=Release&color=22c55e)](https://github.com/minquixote/AiEnergy/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-blue)](#다운로드-및-설치)

---

## 지원 플랫폼

| 플랫폼 | 표시 항목 | 연동 방식 |
| :--- | :--- | :--- |
| **ChatGPT** | 5시간 세션 · 주간 잔여량, 구독 티어(`Plus`, `Pro 100`, `Pro 200`, `Go` 등) | Codex CLI(`~/.codex/auth.json`) 자동 감지 또는 브라우저 세션 JSON 붙여넣기 |
| **Google Gemini** | 세션 · 주간 잔여량, 구독 티어(`Pro`, `Ultra` 등) | 브라우저 `Copy as cURL` / Cookie 연동 (자동 쿠키 갱신 지원) |
| **Claude** | 세션 · 주간 잔여량, 구독 티어(`Pro`, `Max`, `Max 5x`, `Max 20x` 등) | `sessionKey` / `Copy as cURL` 붙여넣기 또는 앱 내 로그인 창 |
| **Google Antigravity** | 최저 잔여 풀 메인 게이지 + **Gemini** / **Claude·GPT** 5시간·주간 상세 | 공식 `agy` CLI 읽기 전용 `/usage` 자동 감지 (토큰·쿼터 소모 없음) |

---

## 주요 기능

### 1. 직관적인 에너지바 & 실시간 카운트다운
- 잔여 사용량에 따라 3단계 색상으로 상태를 즉시 구분합니다.
  - **여유 (`51% ~ 100%`)**: 초록색
  - **주의 (`21% ~ 50%`)**: 주황색
  - **경고 (`0% ~ 20%`)**: 빨간색
- 각 플랫폼의 **다음 초기화 시각**과 **남은 시간 카운트다운**을 실시간으로 표시합니다.
- **Google Antigravity**는 여러 모델 풀 중 가장 여유가 적은 윈도우를 메인 게이지와 트레이 기준으로 보여주고, 카드 하단에 **Gemini**와 **Claude·GPT**의 5시간·주간 잔여량을 함께 요약합니다.

### 2. OS별 최적화된 상시 위젯 UI
- **macOS**: 상단 메뉴바에 Retina(`@1x`/`@2x`) 해상도로 각 플랫폼 아이콘과 배터리 게이지(`%` 표시 온/오프 가능)를 표시합니다.
- **Windows 10/11**:
  - 시스템 트레이에 최대 4개 플랫폼 상태를 한눈에 보여주는 16×16 정사각 멀티바 아이콘을 표시합니다.
  - 화면 구석이나 작업 표시줄 위에 자유롭게 드래그·도킹할 수 있는 **항상 위 미니 바**를 제공합니다. (위치 자동 저장 및 우클릭 메뉴·위치 초기화 지원)

### 3. 스마트 자동 갱신 & OS 데스크톱 알림
- **자동 갱신 주기**: `1분 / 5분 / 10분 / 15분` 중 선택할 수 있으며, 절전 모드 복귀 시 캐시가 만료되었으면 자동으로 갱신합니다.
- **안정성 보호**: 수동 새로고침 30초 쿨다운, HTTP 429 요청 제한 시 지수 백오프, 일시적 네트워크 오류 시 기존 측정값 유예, Antigravity CLI 5분 인메모리 캐시(수동 새로고침 시 즉시 갱신)를 적용했습니다.
- **데스크톱 알림**: 활성화된 플랫폼의 세션 잔여량이 **20% 이하로 최초 진입**하거나 **100%로 초기화 회복**되면 OS 알림을 1회 발송합니다.

### 4. 편의 기능 & 진단 도구
- **플랫폼 개별 표시/숨김**: 사용하지 않는 플랫폼은 설정에서 끌 수 있으며, 미연결 플랫폼은 경고(`!`) 대신 차분한 `N/A`로 표시됩니다.
- **테마 & 시작 옵션**: `다크 / 라이트 / 시스템` 테마 전환과 **OS 로그인 시 자동 실행**을 지원합니다.
- **진단 및 디버그 로그**: 설정에서 최근 60건의 수집 전략·HTTP 상태·오류 내역을 확인하고, 민감 정보가 자동 마스킹된 진단 리포트를 원클릭으로 복사할 수 있습니다.
- **Mock 테스트 모드**: 계정 연동 전에도 4가지 시나리오(`혼합 / 여유 / 주의 / 세션 만료`)로 UI와 알림을 미리 테스트할 수 있습니다.

---

## 보안 및 개인정보 보호

- **로컬 전용 동작**: 별도의 외부 중계 서버나 텔레메트리 없이 사용자 PC에서 각 플랫폼으로만 직접 조회합니다.
- **OS 암호화 저장**: 저장된 세션·쿠키는 Electron `safeStorage`(macOS 키체인 / Windows DPAPI)로 암호화하여 로컬에만 보관합니다.
- **Antigravity 공식 CLI 준수**: OAuth 토큰을 추출하거나 내부 포트를 조회하지 않고, 설치된 공식 `agy` CLI의 읽기 전용 `/usage` 명령만 호출합니다.
- **로그 자동 마스킹**: 디버그 로그 저장 및 복사 시 쿠키, 토큰, 이메일 등 민감 정보는 자동으로 마스킹됩니다.

---

## 다운로드 및 설치

최신 설치 파일은 [GitHub Releases](https://github.com/minquixote/AiEnergy/releases/latest)에서 다운로드할 수 있습니다.

| 운영체제 | 권장 파일 | 설명 |
| :--- | :--- | :--- |
| **macOS (Apple Silicon — M1/M2/M3/M4)** | `ai-energy-bar-*-mac-arm64.dmg` | 일반 설치용 디스크 이미지 (`.zip`도 제공) |
| **macOS (Intel Mac)** | `ai-energy-bar-*-mac-x64.dmg` | Intel Mac용 디스크 이미지 (`.zip`도 제공) |
| **Windows 10/11 (일반 설치)** | `ai-energy-bar-*-win-x64-setup.exe` | NSIS 설치 마법사 (권장) |
| **Windows 10/11 (무설치 포터블)** | `ai-energy-bar-*-win-x64-portable.exe` | 설치 없이 바로 실행하는 단일 실행 파일 |

> **최초 실행 시 보안 경고 해제 안내 (개인 배포판)**
> - **macOS Gatekeeper**: `AI Energy Bar.app`을 `응용 프로그램(Applications)` 폴더로 복사한 뒤, 보안 경고가 뜨면 **앱 우클릭 → 열기**를 누르거나 터미널에서 아래 명령을 1회 실행해 주세요.
>   ```bash
>   xattr -cr "/Applications/AI Energy Bar.app"
>   ```
> - **Windows SmartScreen**: *"Windows의 PC 보호"* 창이 뜨면 **추가 정보 → 실행**을 클릭해 실행할 수 있습니다.

---

## 플랫폼별 실연동 (`LIVE`) 설정 방법

### 1. ChatGPT (`Plus / Pro`)
- **자동 연동**: 터미널에서 `codex login`을 완료해 둔 경우 `~/.codex/auth.json`(Windows: `%USERPROFILE%\.codex\auth.json`)을 자동 인식합니다.
- **브라우저 세션 연결 (Google 로그인 계정 권장)**:
  1. 앱에서 **ChatGPT 카드 클릭 → `[1. 기본 브라우저에서 세션 열기]`**
  2. 열린 페이지 전체 선택 및 복사 (`Cmd+A`, `Cmd+C` / Windows: `Ctrl+A`, `Ctrl+C`)
  3. 앱 입력창에 붙여넣기 후 **`[세션 연결]`** 클릭

### 2. Google Gemini (`AI Pro / Ultra`)
1. 앱에서 **Gemini 카드 클릭 → `[1. Gemini 사용량 페이지 열기]`**
2. 브라우저 개발자 도구(`⌥⌘I` / Windows: `F12`) → **Network** 탭 → **Doc** 필터 선택 후 새로고침(`⌘R` / `F5`)
3. `usage`(또는 `executeQuery`) 요청 우클릭 → **Copy → Copy as cURL** (Windows Chrome/Edge의 `Copy as cURL (cmd / bash)` 및 `Copy as PowerShell` 모두 지원)
4. 앱 입력창에 붙여넣기 후 **`[Gemini 연결]`** 클릭
- Chromium 네트워크 스택(`net.request`)과 자동 쿠키 갱신(`RotateCookies`)으로 프록시·VPN 환경에서도 연결을 안정적으로 유지합니다.

### 3. Claude (`Pro / Max`)
- 앱에서 **Claude 카드 클릭** 후 다음 중 하나로 연결할 수 있습니다.
  - 브라우저에서 복사한 `sessionKey`(`sk-ant-sid...`) 또는 `Copy as cURL` 붙여넣기
  - 앱 내 **이메일 로그인 창** 직접 로그인

### 4. Google Antigravity (`agy` CLI)
1. 공식 Antigravity CLI(`agy` 1.1.11 이상)를 설치하고 터미널에서 `agy`를 실행해 Google 로그인합니다.
   - **macOS**:
     ```bash
     curl -fsSL https://antigravity.google/cli/install.sh | bash
     ```
   - **Windows (PowerShell)**:
     ```powershell
     irm https://antigravity.google/cli/install.ps1 | iex
     ```
2. AI Energy Bar를 실행하면 기본 설치 경로(`~/.local/bin/agy`, `%LOCALAPPDATA%\agy\bin\agy.exe` 등)를 자동으로 감지해 연동됩니다.
3. 다른 경로에 설치한 경우 **설정 → Antigravity → 연결**에서 실행 파일 경로를 직접 지정할 수 있습니다.

---

## 기술 스택 및 구조

- **Framework**: Electron 45, electron-vite 6, React 19, TypeScript, Tailwind CSS v4
- **Storage & Packaging**: `electron-store`, Electron `safeStorage`, `electron-builder`
- **Testing**: Vitest (`src/**/*.test.ts`)

```text
src/
├── main/        # Electron 메인 프로세스, 트레이/미니바/팝오버, 스케줄러, 플랫폼별 어댑터
├── preload/     # 안전한 contextBridge IPC API
├── renderer/    # React 팝오버 UI 및 Windows 항상 위 미니 바 UI
└── shared/      # 공용 타입, 상수, 아이콘 경로, 플랜명/잔여량 계산 유틸리티
```

자세한 초기 기획 문서는 [prd.md](./prd.md)에서 확인할 수 있습니다.

---

## 개발 실행 및 빌드

Node.js 22 이상과 npm이 필요합니다.

```bash
# 의존성 설치 및 개발 모드 실행
npm install
npm run dev

# 타입 검사 · 단위 테스트 · 프로덕션 번들 빌드
npm run typecheck
npm test
npm run build
```

### 배포 패키지 로컬 빌드

```bash
# macOS Apple Silicon (arm64) .dmg + .zip 생성 (release/ 출력)
npm run dist:mac:arm64

# macOS arm64 + x64 .dmg + .zip 생성
npm run dist:mac

# Windows NSIS 설치 프로그램 + Portable .exe 생성 (Windows 환경)
npm run dist:win
```

### GitHub Actions 자동 빌드 및 릴리스
- 저장소 상단 **Actions → Build Installers (Windows & macOS) → Run workflow**를 실행하면 `windows-latest` 및 `macos-latest` 러너에서 설치 파일을 자동 빌드합니다.
- `v*` 태그를 푸시하면 테스트 통과 후 macOS·Windows 패키지가 자동으로 빌드되어 GitHub Release에 첨부됩니다.

---

## 제작자

- **김영민** ([kimym@me.com](mailto:kimym@me.com))