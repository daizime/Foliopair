import type { ApplicationUpdateStatus } from '../../../../shared/contracts'

export const DISMISSED_UPDATE_VERSION_KEY = 'foliopair.dismissedUpdateVersion.v1'

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis ? globalThis.localStorage : null
  } catch {
    return null
  }
}

/** 读取已忽略提示的版本号，隔离存储不可用时安全回退为未忽略。 */
export function readDismissedUpdateVersion(storage?: Pick<Storage, 'getItem'> | null): string | null {
  try {
    const target = storage === undefined ? defaultStorage() : storage
    if (!target) return null
    const raw = target.getItem(DISMISSED_UPDATE_VERSION_KEY)?.trim()
    return raw ? raw : null
  } catch {
    return null
  }
}

/** 记录用户点击关闭忽略的版本号，确保同版本不再重复弹窗，新版发布后重新提示。 */
export function writeDismissedUpdateVersion(version: string, storage?: Pick<Storage, 'setItem'> | null): void {
  const normalized = version.trim()
  if (!normalized) return
  try {
    const target = storage === undefined ? defaultStorage() : storage
    target?.setItem(DISMISSED_UPDATE_VERSION_KEY, normalized)
  } catch {
    // 忽略本地存储写入失败，不影响当次关闭行为
  }
}

/** 仅当最新可用版本与已忽略版本一致时隐藏启动悬浮提示。 */
export function isUpdateNoticeDismissed(
  status: ApplicationUpdateStatus | undefined,
  dismissedVersion: string | null
): boolean {
  return status?.status === 'available' && dismissedVersion === status.latestVersion
}
