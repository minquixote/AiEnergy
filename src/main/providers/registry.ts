import type { ProviderId } from '../../shared/types'
import type { AppStore } from '../store'
import { createAntigravityAdapter } from './antigravity'
import type { ProviderAdapter } from './base'
import { createChatGptAdapter } from './chatgpt'
import { createClaudeAdapter } from './claude'
import { createGeminiAdapter } from './gemini'

export interface ProviderRegistry {
  get(id: ProviderId): ProviderAdapter | null
  isSupported(id: ProviderId): boolean
}

export function createProviderRegistry(store: AppStore): ProviderRegistry {
  const adapters: Record<ProviderId, ProviderAdapter> = {
    chatgpt: createChatGptAdapter(() => store.getImportedChatGptSession()),
    gemini: createGeminiAdapter(
      () => store.getImportedGeminiCookie(),
      (cred) => store.saveImportedGeminiCookie(cred)
    ),
    claude: createClaudeAdapter(() => store.getImportedClaudeCookie()),
    antigravity: createAntigravityAdapter({
      getCustomBinaryPath: () => store.getSettings().antigravityCliPath
    })
  }

  return {
    get: (id) => adapters[id] ?? null,
    isSupported: (id) => Boolean(adapters[id])
  }
}
