import { useEffect, useId, useRef, type ReactNode } from 'react'
import './tool-dialog.css'

/** 原生模态框将键盘焦点留在当前工具中，关闭后恢复触发按钮。 */
export function ToolDialog({ title, children, onClose, wide = false, unsaved = false }: {
  title: string
  children: ReactNode
  onClose(): void
  wide?: boolean
  unsaved?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useEffect(() => {
    if (!unsaved) return
    // Electron 交由主进程的 will-prevent-unload 处理关闭整个窗口的情况。
    const block = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = false
    }
    window.addEventListener('beforeunload', block)
    return () => window.removeEventListener('beforeunload', block)
  }, [unsaved])
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} className={'pf-tool' + (wide ? ' pf-tool--wide' : '')} aria-labelledby={heading}
      onCancel={e => { e.preventDefault(); onClose() }}
      onKeyDown={e => e.stopPropagation()}>
      <header className="pf-tool__head">
        <h2 id={heading}>{title}</h2>
        <button type="button" aria-label={'关闭' + title} onClick={onClose}>×</button>
      </header>
      <div className="pf-tool__body">{children}</div>
    </dialog>
  )
}
