// AI Energy Bar — Gemini usage bridge (Manifest V3 service worker)
//
// Chrome on Windows binds Google sign-in cookies to this device (DBSC), so cookies copied out of
// Chrome cannot be renewed by other apps. This extension fetches the Gemini usage response inside
// Chrome (Chrome keeps its own session alive) and posts ONLY that response to the AI Energy Bar app
// listening on 127.0.0.1. Cookies never leave Chrome.

const APP_ENDPOINT = 'http://127.0.0.1:47615/v1/gemini/usage'
const ALARM_NAME = 'ai-energy-gemini-sync'
const DEFAULT_POLL_MINUTES = 1

// Public UsagePageQuery persisted query used by https://gemini.google.com/usage (same as the app)
const QUERY_SIGNATURE = '2/dWbCvkVB0X16r9NPnxifeOAAqdCqMf0xeWvau9yPy7g='
const QUERY_VARIABLES = JSON.stringify({
  g1Request: { entrypoints: ['GEMINI_USAGE_SETTINGS_UPGRADE_BANNER'] },
  workspaceRequest: { recommendationsForSurfaceRequests: [] }
})

function buildUsageUrl(authUser) {
  const prefix = Number.isInteger(authUser) && authUser > 0 ? `/u/${authUser}` : ''
  return (
    `https://gemini.google.com${prefix}/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery` +
    `?query_signature=${encodeURIComponent(QUERY_SIGNATURE)}` +
    `&variables=${encodeURIComponent(QUERY_VARIABLES)}`
  )
}

async function getAuthUser() {
  const { authUser } = await chrome.storage.local.get('authUser')
  return Number.isInteger(authUser) && authUser >= 0 && authUser <= 9 ? authUser : 0
}

async function fetchUsage(authUser) {
  try {
    const res = await fetch(buildUsageUrl(authUser), {
      method: 'GET',
      credentials: 'include',
      redirect: 'manual',
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    })
    // A redirect (to accounts.google.com) means Chrome is not signed in to Gemini
    if (res.type === 'opaqueredirect') {
      return { httpStatus: 302, body: '' }
    }
    const body = res.status >= 200 && res.status < 300 ? await res.text() : ''
    return { httpStatus: res.status, body }
  } catch (err) {
    return { httpStatus: 0, body: '', error: String((err && err.message) || err) }
  }
}

async function postToApp(payload) {
  const res = await fetch(APP_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    cache: 'no-store'
  })
  let data = null
  try {
    data = await res.json()
  } catch {
    // ignore
  }
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(`앱 응답 오류 (HTTP ${res.status}${data && data.error ? `, ${data.error}` : ''})`)
  }
  return data
}

async function ensureAlarm(minutes) {
  const period = Number.isFinite(minutes) && minutes >= 1 && minutes <= 60 ? minutes : DEFAULT_POLL_MINUTES
  const existing = await chrome.alarms.get(ALARM_NAME)
  if (!existing || existing.periodInMinutes !== period) {
    await chrome.alarms.create(ALARM_NAME, { periodInMinutes: period, delayInMinutes: period })
  }
}

let syncInFlight = null

async function syncOnce() {
  const authUser = await getAuthUser()
  const usage = await fetchUsage(authUser)
  const payload = {
    version: 1,
    authUser,
    fetchedAt: Date.now(),
    extensionVersion: chrome.runtime.getManifest().version,
    ...usage
  }

  const status = {
    at: Date.now(),
    authUser,
    httpStatus: usage.httpStatus,
    fetchError: usage.error || null,
    appOk: false,
    appError: null
  }

  try {
    const reply = await postToApp(payload)
    status.appOk = true
    await ensureAlarm(Number(reply.pollMinutes))
  } catch (err) {
    status.appError =
      'AI Energy Bar 앱에 연결할 수 없습니다. 앱이 실행 중인지 확인해 주세요. ' +
      `(${String((err && err.message) || err)})`
    await ensureAlarm(DEFAULT_POLL_MINUTES)
  }

  await chrome.storage.local.set({ lastSync: status })
  return status
}

function sync() {
  if (!syncInFlight) {
    syncInFlight = syncOnce().finally(() => {
      syncInFlight = null
    })
  }
  return syncInFlight
}

chrome.runtime.onInstalled.addListener(() => {
  void ensureAlarm(DEFAULT_POLL_MINUTES).then(sync)
})

chrome.runtime.onStartup.addListener(() => {
  void ensureAlarm(DEFAULT_POLL_MINUTES).then(sync)
})

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) void sync()
})

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.type === 'sync-now') {
    sync().then(sendResponse, (err) => sendResponse({ appOk: false, appError: String(err) }))
    return true
  }
  return false
})
