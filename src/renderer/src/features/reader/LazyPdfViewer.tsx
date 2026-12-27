import { lazy, Suspense, type ComponentProps } from 'react'

// 空文献库不必解析 PDF.js、文字层和阅读器样式。所有分栏共用同一个模块加载结果。
const Viewer = lazy<typeof import('./PdfViewer').PdfViewer>(() =>
  import('./PdfViewer')
    .then(module => ({ default: module.PdfViewer }))
    .catch(() => ({
      default: () => (
        <div className="reader-error error-banner" role="alert">
          无法加载阅读器组件。请重新启动 Foliopair，若仍无法打开，请检查安装文件是否完整。
        </div>
      )
    }))
)

export function LazyPdfViewer(props: ComponentProps<typeof Viewer>) {
  return (
    <Suspense fallback={<div className="reader-loading" role="status">正在加载 PDF…</div>}>
      <Viewer {...props} />
    </Suspense>
  )
}
