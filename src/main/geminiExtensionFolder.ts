import { app } from 'electron'
import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

/** Bundled extension source (dev: repo folder, packaged: electron-builder extraResources). */
function getBundledExtensionDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'gemini-bridge-extension')
    : join(app.getAppPath(), 'extensions', 'gemini-bridge')
}

/**
 * Copies the Chrome extension to a stable per-user folder and returns its path.
 * A stable location matters: the Windows portable build unpacks its resources to a new temp
 * folder on every launch, and Chrome keeps loading an unpacked extension from the original path.
 * Re-copying on every request also upgrades the installed extension files after an app update
 * (the user clicks "reload" on chrome://extensions).
 */
export function prepareGeminiExtensionFolder(): string {
  const source = getBundledExtensionDir()
  if (!existsSync(join(source, 'manifest.json'))) {
    throw new Error(`확장 프로그램 파일을 찾을 수 없습니다 (${source})`)
  }
  const target = join(app.getPath('userData'), 'gemini-bridge-extension')
  // Overwrite in place (no delete): Chrome may be using the folder while it is refreshed
  mkdirSync(target, { recursive: true })
  cpSync(source, target, { recursive: true, force: true })
  return target
}
