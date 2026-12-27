import type { TranslatePageInput } from '../../../../shared/contracts'
import { TranslationPageError, unwrapTranslation } from '../../../../shared/translation-failure'

export async function requestPageTranslation(input: TranslatePageInput) {
  return unwrapTranslation(await window.paperflow.translatePage(input, 'outcome'))
}

export function isCancelledTranslation(error: unknown): boolean {
  return error instanceof TranslationPageError && error.code === 'CANCELLED'
}

/** 剥离 Electron IPC invoke 固定前缀，保留真实可读的翻译错误信息。 */
export function formatTranslationErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '').trim()
  return cleaned || '翻译请求失败，请检查翻译引擎配置。'
}

/** 只对用户提示做分类，不改变主进程错误码、自动重试或暂停规则。 */
export function recoveryHint(message: string): string {
  if (/加密|密钥服务|keyring/i.test(message)) return '解锁系统密钥服务，在引擎设置中重新检测，再保存密钥。'
  if (/401|403|鉴权|未授权|API[ _-]?key/i.test(message)) return '检查当前服务地址、密钥和访问权限，测试连接后再继续。'
  if (/余额|额度|402|quota/i.test(message)) return '核对账户余额或配额，避免连续重试。'
  if (/429|限流|频率|rate limit/i.test(message)) return '稍后重试。可降低任务并发数，或增大页间隔。'
  if (/404|模型不存在|model not found/i.test(message)) return '检查服务地址与模型名，在引擎设置中测试连接。'
  if (/超时|网络|timeout|fetch failed|ECONN/i.test(message)) return '检查网络和服务状态，恢复后重试未完成的页面。'
  if (/解析|公式|标记|格式/.test(message)) return '可单独重试失败页。若反复失败，请更换模型后核对公式。'
  return '检查引擎设置后继续任务，已缓存的有效译文会保留。'
}
