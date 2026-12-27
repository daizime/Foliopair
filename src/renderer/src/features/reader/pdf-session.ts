import { loadPdf as createSession } from './pdf-engine'

// 工作台按需加载此入口。pdf-engine 只作静态共享模块，避免校验窗口通过
// 动态导出辅助函数反向执行工作台入口（其中没有 React 挂载点）。
export function loadPdf(bytes: Uint8Array): ReturnType<typeof createSession> {
  return createSession(bytes)
}
