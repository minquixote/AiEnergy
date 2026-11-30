import { session } from 'electron'
import { PROVIDER_META } from '../../shared/constants'
import type { GeminiPartitionAccess } from './gemini'
import { netHttpRequest } from './netHttp'

function getGeminiSession(): Electron.Session {
  return session.fromPartition(PROVIDER_META.gemini.partition)
}

/**
 * Returns the `__Secure-1PSID` Google sign-in cookie stored by the in-app login window
 * (`persist:gemini`), or null when the user has not signed in there.
 */
export async function getGeminiPartitionSessionId(): Promise<string | null> {
  const cookies = await getGeminiSession().cookies.get({
    url: 'https://gemini.google.com',
    name: '__Secure-1PSID'
  })
  const value = cookies.find((cookie) => cookie.value)?.value
  return value ?? null
}

export function createGeminiPartitionAccess(): GeminiPartitionAccess {
  return {
    getSessionId: getGeminiPartitionSessionId,
    transport: (options) => netHttpRequest({ ...options, session: getGeminiSession() })
  }
}
