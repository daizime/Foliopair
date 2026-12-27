import { useEffect, useRef } from 'react'
import './immersive.css'

/** 沿用系统标题栏的安全区域。底部热区只观察鼠标，不遮挡正文选区。 */
export function ImmersiveBar({ title, onExit }: { title: string; onExit(): void }) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const bar = ref.current
    if (!bar) return
    // 入口快捷键可能从缩放工具触发，进入时将键盘焦点交给新视图的退出按钮。
    bar.querySelector('button')?.focus({ preventScroll: true })
    const hide = (): void => bar.removeAttribute('data-show-controls')
    const reveal = (event: PointerEvent): void => {
      // 拖选正文不能唤起工具栏，按住工具按钮时的小幅移动也不能吞掉点击。
      if (event.buttons !== 0) return
      bar.toggleAttribute('data-show-controls', event.clientY >= window.innerHeight - 90)
    }
    window.addEventListener('pointermove', reveal, { passive: true })
    window.addEventListener('pointerup', reveal, { passive: true })
    window.addEventListener('blur', hide)
    document.documentElement.addEventListener('pointerleave', hide)
    return () => {
      window.removeEventListener('pointermove', reveal)
      window.removeEventListener('pointerup', reveal)
      window.removeEventListener('blur', hide)
      document.documentElement.removeEventListener('pointerleave', hide)
    }
  }, [])
  return (
    <header className="immersive-bar" ref={ref}>
      <button type="button" aria-label="退出沉浸阅读" onClick={onExit} title="退出沉浸阅读 (Esc)">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M7 3 2 8l5 5M2 8h12" />
        </svg>
        退出沉浸阅读 <kbd>Esc</kbd>
      </button>
      <span>{title}</span>
    </header>
  )
}
