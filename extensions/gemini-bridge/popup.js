const statusEl = document.getElementById('status')
const authUserEl = document.getElementById('authUser')
const syncBtn = document.getElementById('syncNow')

function describe(status) {
  if (!status) return { text: '아직 동기화 기록이 없습니다.', cls: 'muted' }
  const time = new Date(status.at).toLocaleTimeString()
  if (!status.appOk) {
    return { text: `${time}\n${status.appError || '앱에 전달하지 못했습니다.'}`, cls: 'bad' }
  }
  if (status.fetchError || status.httpStatus === 0) {
    return { text: `${time}\nGemini 조회 실패: ${status.fetchError || '네트워크 오류'}`, cls: 'bad' }
  }
  if (status.httpStatus === 302 || status.httpStatus === 401 || status.httpStatus === 403) {
    return {
      text: `${time}\nChrome에서 Gemini에 로그인되어 있지 않습니다. gemini.google.com에서 로그인해 주세요.`,
      cls: 'bad'
    }
  }
  if (status.httpStatus >= 200 && status.httpStatus < 300) {
    return { text: `${time}\n정상 — 앱으로 전달했습니다. (계정 ${status.authUser})`, cls: 'ok' }
  }
  return { text: `${time}\nGemini 응답 HTTP ${status.httpStatus} — 앱으로 전달했습니다.`, cls: 'bad' }
}

function render(status) {
  const { text, cls } = describe(status)
  statusEl.textContent = text
  statusEl.className = cls
}

async function init() {
  const { lastSync, authUser } = await chrome.storage.local.get(['lastSync', 'authUser'])
  authUserEl.value = String(Number.isInteger(authUser) ? authUser : 0)
  render(lastSync)
}

authUserEl.addEventListener('change', async () => {
  await chrome.storage.local.set({ authUser: Number(authUserEl.value) })
  syncBtn.click()
})

syncBtn.addEventListener('click', async () => {
  syncBtn.disabled = true
  syncBtn.textContent = '동기화 중…'
  try {
    const status = await chrome.runtime.sendMessage({ type: 'sync-now' })
    render(status)
  } finally {
    syncBtn.disabled = false
    syncBtn.textContent = '지금 동기화'
  }
})

void init()
