import { test, type Page } from '@playwright/test'

/** 只观测合成 PDF 的手势，不拦截事件、不写选区，也不记录正文。 */
export async function traceSelection(page: Page, label: string) {
  const handle = await page.evaluateHandle(() => {
    const start = performance.now()
    const events: object[] = []
    const controller = new AbortController()
    const snapshot = (event?: Event): void => {
      const selection = window.getSelection()
      const target = event?.target instanceof Element ? event.target : null
      events.push({
        ms: Math.round(performance.now() - start),
        type: event?.type ?? 'sample',
        target: target?.className?.toString().slice(0, 60),
        layer: Boolean(target?.closest('.textLayer')),
        focused: document.hasFocus(),
        active: document.activeElement?.className.toString().slice(0, 60),
        span: selection?.toString().length,
        anchor: selection?.anchorOffset,
        focus: selection?.focusOffset,
        ...(event instanceof MouseEvent ? {
          buttons: event.buttons, x: event.clientX, y: event.clientY, detail: event.detail
        } : {})
      })
    }
    for (const name of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown', 'mouseup',
      'selectionchange', 'focusin', 'blur', 'click']) {
      window.addEventListener(name, snapshot, { capture: true, passive: true, signal: controller.signal })
    }
    snapshot()
    return () => {
      controller.abort()
      snapshot()
      return events
    }
  })
  return async (): Promise<void> => {
    try {
      const events = await handle.evaluate(finish => finish())
      await test.info().attach(label, { body: JSON.stringify(events), contentType: 'application/json' })
    } finally {
      await handle.dispose()
    }
  }
}
